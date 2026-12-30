import test from "node:test";
import assert from "node:assert/strict";
import { createState, normalizeState } from "../public/js/game-state.js";
import { loadState, saveState } from "../public/js/storage.js";
import { startTurn, attachMessage, setTurnStatus } from "../public/js/turns.js";
import { extractToolCalls, visibleWhileStreaming, runTurn, buildApiMessages, executeTool } from "../public/js/tool-handler.js";
import { parseDialogue } from "../public/js/dialogue-parser.js";

const dmg = '{"type":"tool_call","tool":"apply_damage","args":{"target":"Гильдан","amount":5}}';
const time = '{"type":"tool_call","tool":"advance_time","args":{"hours":1}}';
const npc = (id, text) => `:::npc id="${id}"\n${text}\n:::`;
const reply = (content) => ({ content, reasoning: "", toolCalls: [] });
let counter = 0;

/** Ход так, как его ведёт интерфейс. replies: строки или ошибки. */
async function play(state, text, ...replies) {
  const turn = startTurn(state);
  const user = { id: `u${++counter}`, role: "user", content: text };
  const item = { id: `a${++counter}`, role: "assistant", content: "" };
  for (const m of [user, item]) { attachMessage(turn, m); state.messages.push(m); }
  let error;
  try {
    await runTurn({ state, item, turn, request: async () => {
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return reply(next);
    } });
  } catch (e) { error = e; }
  return { turn, item, error };
}
const abort = () => Object.assign(new Error("stop"), { name: "AbortError" });
const store = () => { const map = new Map(); return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) }; };

test("ход: блоки, NPC и инструменты в одном ходе; номер растёт после завершения", async () => {
  const state = createState();
  const first = await play(state, "раз", `Шум.\n${dmg}`, `${npc("agata_krum", "Ой!")}\n\n${npc("zizi_shmyg", "Ай!")}\n${time}`, "Тишина.");
  assert.deepEqual([first.turn.id, first.turn.number, first.turn.status, first.turn.messageIds.length], ["turn_0001", 1, "completed", 2]);
  assert.ok(first.turn.startedAt && first.turn.completedAt);
  assert.deepEqual(first.item.blocks.map((b) => b.type), ["narration", "tool_result", "npc_dialogue", "npc_dialogue", "tool_result", "narration"]);
  assert.deepEqual(state.journal.map((e) => e.turnId), ["turn_0001", "turn_0001"]);
  assert.equal(state.currentTurn, 2);
  assert.equal((await play(state, "два", "Дальше.")).turn.number, 2);
  setTurnStatus(state, first.turn, "completed"); // повторное завершение ничего не меняет
  assert.equal(state.currentTurn, 3);
});

test("ошибка и остановка не увеличивают номер", async () => {
  const state = createState();
  const bad = await play(state, "раз", new Error("LM Studio упала"));
  assert.deepEqual([bad.turn.status, state.currentTurn], ["error", 1]);
  const stopped = await play(state, "раз", abort());
  assert.deepEqual([stopped.turn.status, stopped.turn.number, stopped.turn.completedAt], ["interrupted", 1, null]);
  const good = await play(state, "раз", "Готово.");
  assert.deepEqual([good.turn.number, good.turn.id, state.currentTurn], [1, "turn_0003", 2]);
});

test("прерванный ход с инструментами: восстановление без повторного выполнения", async () => {
  const state = createState();
  const { turn, item } = await play(state, "раз", `${dmg}`, abort());
  assert.equal(turn.status, "interrupted");
  assert.match(item.notices.join(), /Выполнено инструментов до сбоя: 1/);
  const memory = store();
  saveState(state, memory);
  const again = loadState(memory);
  assert.deepEqual([again.game.entities[0].hp, again.journal.length, again.turns[0].status, again.currentTurn], [15, 1, "interrupted", 1]);
  assert.deepEqual(loadState(memory).turns, again.turns);
  const api = buildApiMessages(again);
  assert.equal(api.slice(1).filter((m) => m.content.includes('"tool_result"')).length, 1);
  assert.match(api.at(-1).content, /не повторяй/);
  assert.equal(again.game.entities[0].hp, 15);
});

test("перезапуск во время генерации не завершает ход", () => {
  const state = createState();
  const turn = startTurn(state);
  const item = { id: "a", role: "assistant", content: "Начало", blocks: [], pending: true };
  attachMessage(turn, item);
  state.messages.push(item);
  setTurnStatus(state, turn, "generating");
  const again = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual([again.turns[0].status, again.currentTurn], ["interrupted", 1]);
});

test("миграция 0.1 и 0.2 в ходы без изменения текста", () => {
  const u = (content) => ({ role: "user", content });
  const a = (content, extra = {}) => ({ role: "assistant", content, ...extra });
  const v1 = normalizeState({ messages: [a("Приветствие"), u("1"), a("x"), a("y"), u("2"), a("z\n\n[Генерация остановлена]"), u("3"), u("4"), a("w"), u("5")] });
  assert.deepEqual(v1.turns.map((t) => [t.number, t.status, t.messageIds.length]),
    [[1, "completed", 3], [2, "interrupted", 2], [2, "completed", 3], [3, "interrupted", 1]]);
  assert.equal(v1.messages[0].turnId, undefined);
  assert.deepEqual(v1.messages.map((m) => m.content).slice(0, 3), ["Приветствие", "1", "x"]);
  assert.ok(v1.turns.every((t) => t.startedAt === null));
  const v2 = normalizeState({ version: 2, messages: [u("1"), a("Бросок", { parts: [{ type: "tool", text: "🎲 7", ok: true }], notices: ["Ошибка: обрыв"] })] });
  assert.deepEqual([v2.turns[0].status, v2.messages[1].blocks[0].content, v2.currentTurn], ["error", "🎲 7", 1]);
  assert.deepEqual(normalizeState(JSON.parse(JSON.stringify(v1))).turns, v1.turns);
});

test("повреждённые новые поля не ломают загрузку, исходник сохраняется", () => {
  const memory = store();
  const raw = JSON.stringify({ title: 5, systemPrompt: null, temperature: "x", turns: [null, { id: 1 }], characters: [null, { id: "?" }], journal: [null, 4],
    game: { entities: [null, "x"] }, toolSettings: { maxCalls: "много" },
    messages: [null, { role: "user", content: "цело", blocks: [null, { type: "?" }], turnId: 7 },
      { role: "assistant", content: "тоже", apiTurns: "x", notices: 3, reasoning: {} }] });
  memory.map.set("tavern-engine-state-v3", raw);
  const state = loadState(memory);
  assert.deepEqual(state.messages.map((m) => m.content), ["цело", "тоже"]);
  assert.deepEqual([state.messages[0].blocks[0].content, state.turns.length, state.game.entities.length, state.toolSettings.maxCalls], ["цело", 1, 2, 5]);
  buildApiMessages(state);
  assert.equal(memory.map.get("tavern-engine-state-backup"), raw);
});

test("команды из кода, цитат, реплик и обычного текста не выполняются", () => {
  for (const text of [
    `\`\`\`json\n${dmg}\n\`\`\``, `~~~\n${dmg}\n~~~`, `\`\`\`\n${dmg}`, `\`${dmg}\``, `> ${dmg}`, `> Пример:\n${dmg}`,
    `    ${dmg}`, `Напиши так: ${dmg}`, `${dmg} — вот так`, `«${dmg}»`, npc("agata_krum", dmg), `\`\`\`\n<tool_call>\n{"name":"get_time","arguments":{}}\n</tool_call>\n\`\`\``
  ]) {
    const found = extractToolCalls(text);
    assert.equal(found.calls.length, 0, text);
    assert.equal(found.ignored, true, text);
  }
  for (const text of [dmg, `Текст.\n\n  ${dmg}`, JSON.stringify(JSON.parse(dmg), null, 2), `<tool_call>${dmg}</tool_call>`,
    `${npc("agata_krum", "Бей!")}\n${dmg}`, `:::npc id="agata_krum"\nБей!\n${dmg}`, `\`\`\`\nкод\n\`\`\`\n${dmg}`]) {
    assert.equal(extractToolCalls(text).calls.length, 1, text);
  }
  const example = `\`\`\`\n{"type":"tool_c`;
  assert.equal(visibleWhileStreaming(example), example);
});

test("некорректная или неразрешённая команда не меняет состояние", async () => {
  const state = createState();
  const before = JSON.stringify(state.game);
  await play(state, "раз", `{"type":"tool_call","tool":"apply_damage","args":{"target":"Гильдан",`, "Ладно.");
  await play(state, "два", `\`\`\`\n${dmg}\n\`\`\``);
  assert.equal(JSON.stringify(state.game), before);
  assert.equal(state.journal.filter((e) => e.ok).length, 0);
  assert.equal(executeTool(state, { tool: "x", args: {} }).ok, false);
});

test("сериализация: роли, порядок, без номеров ходов и дублей", async () => {
  const state = createState();
  await play(state, "первое", `Повествование.\n\n${npc("agata_krum", "Раз")}\n${npc("zizi_shmyg", "Два")}`);
  await play(state, "второе", ":::master\nЧто делаешь?\n:::");
  const api = buildApiMessages(state);
  assert.deepEqual(api.map((m) => m.role), ["system", "user", "assistant", "user", "assistant"]);
  assert.equal(api[1].content, "[PLAYER: Гильдан]\n\nпервое");
  assert.equal(api[2].content, `Повествование.\n\n:::npc name="Агата Крум" id="agata_krum"\nРаз\n:::\n\n:::npc name="Зизи Шмыг" id="zizi_shmyg"\nДва\n:::`);
  assert.equal(api[4].content, ":::master\nЧто делаешь?\n:::");
  assert.doesNotMatch(JSON.stringify(api), /turn_|ХОД \d/i);
  assert.match(api[0].content, /You are the game master/);
  assert.deepEqual(parseDialogue('Дым.\n:::npc id="master"\nА?\n:::').map((b) => b.type), ["narration", "master_text"]);
});
