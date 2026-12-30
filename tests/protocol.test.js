import test from "node:test";
import assert from "node:assert/strict";
import { createSseParser, splitThink } from "../public/js/chat.js";
import { createState, normalizeState } from "../public/js/game-state.js";
import { loadState, saveState } from "../public/js/storage.js";
import { extractToolCalls, executeTool, visibleWhileStreaming, buildApiMessages } from "../public/js/tool-handler.js";

const events = (chunks) => {
  const out = [];
  const parser = createSseParser((e) => out.push(e.data));
  chunks.forEach((c) => parser.push(c));
  parser.end();
  return out;
};
const cmd = '{"type":"tool_call","tool":"roll_dice","args":{"formula":"1d20+3"}}';

test("SSE: \\n, \\r\\n, разрыв между \\r и \\n, хвост без перевода строки", () => {
  assert.deepEqual(events(["data: a\n\ndata: b\r\n\r", "\ndata: c"]), ["a", "b", "c"]);
  assert.deepEqual(events(['data: {"a":1}\r', '\ndata: {"b":2}\r\n']), ['{"a":1}', '{"b":2}']);
});

test("SSE: литеральные \\n внутри JSON не делят событие", () => {
  assert.deepEqual(events(['data: {"t":"x\\ny"}\n\n']), ['{"t":"x\\ny"}']);
});

test("<think> отделяется от ответа", () => {
  assert.deepEqual(splitThink("<think>мысли</think>\n\nОтвет"), { content: "Ответ", reasoning: "мысли" });
  assert.deepEqual(splitThink("мысли</think>Ответ"), { content: "Ответ", reasoning: "мысли" });
  assert.equal(splitThink("<think>ещё дум").content, "");
});

test("команды распознаются, прочий JSON остаётся текстом", () => {
  assert.equal(extractToolCalls('Вот лут: {"gold": 5, "type":"item"}').calls.length, 0);
  assert.equal(extractToolCalls(`Пример: \`${cmd}\` — так.`).calls.length, 0);
  const found = extractToolCalls(`Бросаем.\n${cmd}\nВыпало 20!`);
  assert.deepEqual([found.calls[0].tool, found.before, found.discarded], ["roll_dice", "Бросаем.", "Выпало 20!"]);
  const qwen = extractToolCalls('<tool_call>\n{"name":"get_time","arguments":{}}\n</tool_call>');
  assert.equal(qwen.calls[0].tool, "get_time");
  assert.ok(extractToolCalls('{"type":"tool_call","tool":"roll_dice","args":{').calls[0].error);
});

test("печатающаяся команда не видна в чате", () => {
  assert.equal(visibleWhileStreaming('Бросаем.\n{"type":"tool_ca'), "Бросаем.");
  assert.equal(visibleWhileStreaming("Скобка {так} остаётся"), "Скобка {так} остаётся");
});

test("неизвестные команды и аргументы отклоняются без изменения состояния", () => {
  const state = createState();
  const before = JSON.stringify(state.game);
  for (const [tool, args] of [
    ["eval", { code: "1" }], ["__proto__", {}], ["constructor", {}], ["toString", {}],
    ["apply_damage", { target: "Гильдан", amount: 5, extra: 1 }],
    ["apply_damage", { target: "Дракон", amount: 5 }],
    ["apply_damage", { target: "Гильдан", amount: "много" }],
    ["roll_dice", {}], ["roll_dice", null]
  ]) assert.equal(executeTool(state, { tool, args }).ok, false, tool);
  assert.equal(JSON.stringify(state.game), before);
  assert.equal(state.journal.length, 9);
});

test("сохранение, загрузка и перенос сессии 0.1", () => {
  const map = new Map();
  const store = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  map.set("tavern-engine-state-v1", JSON.stringify({ title: "Старая", temperature: 0.5, messages: [{ role: "user", content: "привет" }, { role: "assistant", content: "" }] }));
  const state = loadState(store);
  assert.deepEqual([state.title, state.temperature, state.messages.length, state.game.timeMinutes], ["Старая", 0.5, 1, 480]);
  executeTool(state, { tool: "advance_time", args: { hours: 2 } });
  executeTool(state, { tool: "apply_damage", args: { target: "gildan", amount: 3 } });
  state.toolSettings.maxCalls = 3;
  assert.equal(saveState(state, store), true);
  const again = loadState(store);
  assert.deepEqual([again.game.timeMinutes, again.game.entities[0].hp, again.journal.length, again.toolSettings.maxCalls], [600, 17, 2, 3]);
  map.set("tavern-engine-state-v3", "{битое");
  assert.equal(loadState(store).title, "Новая сессия");
  assert.equal(map.get("tavern-engine-state-broken"), "{битое");
  assert.equal(saveState(state, { setItem() { throw new Error("quota"); } }), false);
  assert.equal(normalizeState({ messages: "x", game: null }).messages.length, 0);
});

test("история для API: роли чередуются", () => {
  const state = createState();
  state.messages = [{ role: "user", content: "а" }, { role: "user", content: "б" }];
  assert.deepEqual(buildApiMessages(state).map((m) => m.role), ["system", "user"]);
});

test("повтор после ошибки не удваивает реплику", () => {
  const state = createState();
  state.messages = [{ role: "user", content: "а" }, { role: "user", content: "а" }];
  assert.equal(buildApiMessages(state)[1].content, "[PLAYER: Гильдан]\n\nа");
});
