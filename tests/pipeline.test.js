import { namedNpc } from "../public/js/pipeline/pipeline.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createState, normalizeState } from "../public/js/game-state.js";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { outcomeOf } from "../public/js/pipeline/resolve.js";
import { npcState, resetNpcs, sceneKnowledge } from "../public/js/pipeline/world.js";
import { addNote, selectNotes, applyNoteOps } from "../public/js/pipeline/notes.js";
import { checkNarration } from "../public/js/pipeline/verify.js";
import { parseDialogue } from "../public/js/dialogue-parser.js";
import { saveState, loadState } from "../public/js/storage.js";
import { requestCompletion } from "../public/js/chat.js";
import { roleOf, defaults } from "./fake-roles.mjs";

const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));

/** Один ход конвейера с подменой ответов ролей. */
async function play(text, overrides = {}, { state = createState(), die = 10, chronicler = false, gm = false, background = false } = {}) {
  state.pipeline.chronicler = chronicler;
  state.pipeline.master = gm;
  state.pipeline.background = background;
  if (chronicler && !state.messages.length) { // летописец не вызывается раньше пятого сообщения
    state.pipeline.notesEvery = 1;
    for (let i = 0; i < 4; i++) state.messages.push({ id: `old${i}`, role: "assistant", content: "", blocks: [], record: { present: [], facts: "" }, noted: true });
  }
  const calls = [];
  const turn = startTurn(state);
  const user = { id: `u${state.messages.length}`, role: "user", content: text, blocks: [] };
  const item = { id: `a${state.messages.length}`, role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user);
  attachMessage(turn, item); state.messages.push(item);
  const stages = [];
  const request = async (call) => {
    const role = roleOf(call.schema);
    calls.push({ role, ...call, system: call.messages[0].content, user: call.messages[1].content });
    const reply = (overrides[role] ?? defaults[role])(call, calls.filter((c) => c.role === role).length);
    return { content: typeof reply === "string" ? reply : JSON.stringify(reply), usage: { total_tokens: 100 } };
  };
  let error = null;
  try {
    await runPipeline({ state, item, turn, canon, request, onStage: (s) => stages.push(s), toolOptions: { rng: () => die } });
  } catch (e) { error = e; }
  return { state, item, turn, calls, stages, error, roles: calls.map((c) => c.role) };
}
const claim = (extra) => ({ interpreter: () => ({ ...defaults.interpreter(), ...extra }) });
const speeches = (item) => item.blocks.filter((b) => b.type === "npc_dialogue");
const rolls = (item) => item.blocks.filter((b) => b.type === "tool_result");

test("1. действие без броска: кубики не трогаются, время идёт на 5 минут", async () => {
  const { state, item, turn, error } = await play("Подхожу к очагу.");
  assert.equal(error, null);
  assert.equal(rolls(item).length, 0);
  assert.equal(state.game.timeMinutes, 8 * 60 + 5);
  assert.equal(turn.status, "completed");
  assert.equal(item.blocks[0].type, "narration");
});

test("2–4. проверка, критический успех и провал, частичный успех", async () => {
  const hit = claim({ summary: "Гильдан бьёт манекен.", target_id: "dummy", needs_check: true, harm: "medium" });
  const normal = await play("Бью манекен.", hit, { die: 12 });
  assert.match(rolls(normal.item)[0].content, /УСПЕХ/);
  assert.ok(normal.state.game.entities.find((e) => e.id === "dummy").hp < 10);

  const crit = await play("Бью манекен.", hit, { die: 20 });
  assert.match(rolls(crit.item)[0].content, /КРИТИЧЕСКИЙ УСПЕХ/);
  assert.match(rolls(crit.item)[1].content, /2d6/);

  const fail = await play("Бью манекен.", hit, { die: 1 });
  assert.match(rolls(fail.item)[0].content, /КРИТИЧЕСКИЙ ПРОВАЛ/);
  assert.equal(fail.state.game.entities.find((e) => e.id === "dummy").hp, 10);
  assert.match(fail.calls.find((c) => c.role === "narrator").user, /критический провал/);

  assert.equal(outcomeOf({ die: 10, total: 10, dc: 12 }), "partial");
  assert.equal(outcomeOf({ die: 9, total: 9, dc: 12 }), "failure");
});

test("5. один NPC: без режиссёра, реплика дословно и в плашке", async () => {
  const state = createState();
  npcState(state, "zizi_shmyg").present = false;
  const { item, roles } = await play("Агата, что на ужин?", claim({ kind: "speech", target_id: "agata_krum" }), { state });
  assert.deepEqual(roles, ["interpreter", "actor", "narrator"]);
  assert.deepEqual(speeches(item).map((b) => [b.speakerId, b.content]), [["agata_krum", `${defaults.actor().action} «Чего надо?»`]]);
  // формат переживает сохранение и повторный разбор
  assert.equal(parseDialogue(item.content).filter((b) => b.type === "npc_dialogue").length, 1);
});

test("6–7. несколько NPC: каждый слышит высказавшихся до него", async () => {
  const actor = (call, n) => ({ ...defaults.actor(), speech: `Реплика номер ${n}.` });
  const together = await play("Привет всем.", { actor });
  assert.deepEqual(together.roles, ["interpreter", "director", "actor", "actor", "narrator"]);
  assert.ok(together.calls.filter((c) => c.role === "actor")[1].user.includes("Реплика номер 1"));
  assert.equal(speeches(together.item).length, 2);

  const chain = await play("Привет всем.", {
    actor,
    director: () => ({ reactions: [{ npc_id: "zizi_shmyg", order: 2, task: "" }, { npc_id: "agata_krum", order: 1, task: "" }], background: false })
  });
  assert.ok(chain.calls.filter((c) => c.role === "actor")[1].user.includes("Реплика номер 1"));
  assert.equal(speeches(chain.item)[0].speakerId, "agata_krum");
});

test("8. отсутствующий NPC не может реагировать", async () => {
  const state = createState();
  npcState(state, "zizi_shmyg").present = false;
  const { item, calls } = await play("Зизи, ты тут?", claim({ kind: "speech" }), { state });
  assert.ok(calls.every((c) => !JSON.stringify(c.schema).includes("zizi_shmyg")));
  assert.ok(speeches(item).every((b) => b.speakerId !== "zizi_shmyg"));
});

test("9. NPC знает только своё: чужие секреты и пропущенные ходы ему не передаются", async () => {
  const state = createState();
  npcState(state, "zizi_shmyg").present = false;
  await play("Агата, я прячу монету под стойкой.", claim({ summary: "Гильдан прячет монету под стойкой." }), { state });
  npcState(state, "zizi_shmyg").present = true;
  const { calls } = await play("Здравствуйте.", {}, { state });
  const [agata, zizi] = ["Агата Крум", "Зизи Шмыг"].map((name) => calls.find((c) => c.role === "actor" && c.user.includes(`Имя: ${name}`)).user);
  assert.match(agata, /окорок/);
  assert.match(agata, /Гильдан прячет монету/);
  assert.doesNotMatch(zizi, /окорок|монету/);
  assert.match(zizi, /дракона/);
  assert.equal(sceneKnowledge(state.systemPrompt, "Зизи Шмыг").length, 1);
  // полная карточка — только у своего лицедея
  assert.doesNotMatch(zizi, /ГНЕВ ПОВАРИХИ/);
});

test("9а. незаметное удачное действие NPC не видят; замеченное — видят", async () => {
  const sneaky = claim({ needs_check: true, hidden: true, characteristic: "Ловкость" });
  const unseen = await play("Тихо беру ключ.", sneaky, { die: 18 });
  assert.deepEqual(unseen.roles, ["interpreter", "narrator"]);
  assert.deepEqual(npcState(unseen.state, "agata_krum").memories, []);
  const seen = await play("Тихо беру ключ.", sneaky, { die: 3 });
  assert.ok(seen.roles.includes("actor"));
});

test("10. попытка NPC: бросок и урон игроку делает движок, один раз", async () => {
  const state = createState();
  npcState(state, "zizi_shmyg").present = false;
  const { item } = await play("Захожу на кухню.", {
    actor: () => ({ ...defaults.actor(), action: "Замахивается поварёшкой.", attempt: "Ловкость", attempt_harms_player: true })
  }, { state, die: 15 });
  assert.match(rolls(item)[0].content, /Агата Крум, Ловкость/);
  assert.equal(rolls(item).filter((b) => b.tool === "apply_damage").length, 1);
  assert.ok(state.game.entities.find((e) => e.id === "gildan").hp < 20);
});

test("11. обращение к другому NPC даёт одну дополнительную реакцию", async () => {
  const { roles } = await play("Агата?", {
    director: () => ({ reactions: [{ npc_id: "agata_krum", order: 1, task: "" }], background: false }),
    actor: (call) => ({ ...defaults.actor(), wants_reply_from: call.schema.properties.wants_reply_from.enum[1] ?? "none" })
  });
  assert.deepEqual(roles.filter((r) => r === "actor").length, 2);
});

test("12. негодный формат: повтор, а при втором провале — запасной путь без потери хода", async () => {
  const once = await play("Подхожу.", { interpreter: (c, n) => (n === 1 ? "сейчас подумаю" : defaults.interpreter()) });
  assert.equal(once.error, null);
  assert.equal(once.roles.filter((r) => r === "interpreter").length, 2);
  assert.match(once.calls[1].user, /rejected/);

  const hopeless = await play("Бью манекен.", { ...claim({ needs_check: true, target_id: "dummy", harm: "light" }), narrator: () => "не JSON" }, { die: 15 });
  assert.equal(hopeless.error, null);
  assert.equal(rolls(hopeless.item).length, 3);
  assert.ok(hopeless.item.notices.some((n) => n.includes("Нарратор не ответил")));
  assert.ok(hopeless.item.content.includes("Гильдан подходит"));

  const dead = await play("Подхожу.", { interpreter: () => "мусор" });
  assert.match(dead.error.message, /формате/);
  assert.equal(dead.turn.status, "error");
});

test("13. ошибки повествования возвращаются нарратору, реплики с тире не выводятся", async () => {
  const bad = (call) => ({ blocks: call.schema.properties.blocks.items.properties.beat.enum.map((beat) => ({ beat, text: "Ты молчишь.\n— Манекен? — спрашиваешь ты." })) });
  const fixed = await play("Подхожу.", { narrator: (c, n) => (n === 1 ? bad(c) : defaults.narrator(c)) });
  assert.equal(fixed.roles.filter((r) => r === "narrator").length, 2);
  assert.match(fixed.calls.at(-1).user, /прямая речь/);
  assert.ok(fixed.stages.includes("Бьём поэта за ошибки"));

  const stubborn = await play("Подхожу.", { narrator: bad });
  assert.doesNotMatch(stubborn.item.content, /Манекен\? —/);
  assert.ok(stubborn.item.notices.some((n) => n.includes("остались нарушения")));
});

test("13а. проверка моделью включается галочкой и отправляет на доработку", async () => {
  const state = createState();
  state.pipeline.verifier = true;
  const { roles } = await play("Подхожу.", { verifier: (c, n) => ({ problems: n === 1 ? [{ beat: "player", issue: "придумано событие" }] : [] }) }, { state });
  assert.equal(roles.filter((r) => r === "narrator").length, 2);
  assert.equal(roles.filter((r) => r === "verifier").length, 2);
});

test("14. лимит запросов не превышается, нарратору место остаётся", async () => {
  const state = createState();
  state.pipeline.limits.llmCalls = 4;
  const { calls, item, error } = await play("Привет всем.", {}, { state });
  assert.equal(error, null);
  assert.ok(calls.length <= 4);
  assert.equal(calls.at(-1).role, "narrator");
  assert.ok(item.notices.some((n) => n.includes("Лимит запросов")));
});

test("15. отмена: ход прерван, мир откатывается, следующий бросок новый", async () => {
  const abort = () => { throw Object.assign(new Error("stop"), { name: "AbortError" }); };
  const { item, turn, state, error } = await play("Бью манекен.", { ...claim({ needs_check: true, target_id: "dummy", harm: "light" }), director: abort }, { die: 15 });
  assert.equal(error.name, "AbortError");
  assert.equal(turn.status, "interrupted");
  assert.equal(rolls(item).length, 3);
  assert.equal(state.game.entities.find((e) => e.id === "dummy").hp, 10);
  assert.equal(state.journal.length, 0);
  assert.equal(state.replay, undefined);
});

test("16. сохранение и загрузка: настройки ролей, память, состав сцены, этапы; сохранение 0.4 открывается", async () => {
  const state = createState();
  state.pipeline.roles.actor.model = "qwen";
  state.pipeline.roles.actor.think = true;
  npcState(state, "zizi_shmyg").present = false;
  await play("Подхожу.", {}, { state });
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  saveState(state, storage);
  const loaded = loadState(storage);
  assert.equal(loaded.pipeline.roles.actor.model, "qwen");
  assert.equal(loaded.pipeline.roles.actor.think, true);
  assert.equal(loaded.npcs.zizi_shmyg.present, false);
  assert.equal(loaded.npcs.agata_krum.memories.length, 1);
  assert.ok(loaded.messages.at(-1).stages.length >= 3);
  assert.deepEqual(loaded.messages.at(-1).presentIds, ["agata_krum"]);

  const old = normalizeState({ version: 4, messages: [{ role: "user", content: "Привет" }], game: state.game });
  assert.equal(old.pipeline.enabled, true);
  assert.deepEqual(old.npcs, {});
  assert.equal(old.messages.length, 1);
});

test("вопрос и намерение: только ответ мастера, без бросков, NPC и времени", async () => {
  for (const kind of ["question", "intention", "ooc"]) {
    const { roles, state, item } = await play("Свободен ли стол?", claim({ kind, needs_check: true }));
    assert.deepEqual(roles, ["interpreter", "answer"]);
    assert.equal(item.blocks[0].type, "master_text");
    assert.equal(state.game.timeMinutes, 8 * 60);
  }
});

test("метка /think, схема в запросе и повтор без неё, если сервер её не принимает", async () => {
  const state = createState();
  state.pipeline.roles.interpreter.think = true;
  const { calls } = await play("Подхожу.", {}, { state });
  assert.ok(calls[0].system.endsWith("/think"));
  assert.ok(calls.at(-1).system.endsWith("/no_think"));

  const bodies = [];
  const fetchImpl = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return bodies.length === 1
      ? new Response(JSON.stringify({ error: { message: "response_format json_schema is not supported" } }), { status: 400 })
      : new Response(JSON.stringify({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }], usage: { total_tokens: 7 } }), { headers: { "content-type": "application/json" } });
  };
  const reply = await requestCompletion({ messages: [], model: "m", stream: false, schema: { type: "object" }, fetchImpl });
  assert.equal(bodies[0].response_format.type, "json_schema");
  assert.equal(bodies[1].response_format, undefined);
  assert.equal(reply.schemaDropped, true);
  assert.equal(reply.usage.total_tokens, 7);
});

const note = (extra) => ({ id: "new", turn: 1, kind: "fact", remove: false, owners: ["agata_krum"], text: "Бомбур сознался {{user}}, что украл окорок.", priority: 9, ...extra });

test("заметки: летописец добавляет, потом сверяет и меняет по id; чужой NPC их не видит", async () => {
  const state = createState();
  const first = await play("Кто взял окорок?", { chronicler: () => ({ notes: [note(), note({ owners: ["general"], text: "В таверне открыта дверь.", priority: 2 })] }) }, { state, chronicler: true });
  assert.equal(first.roles.at(-1), "chronicler");
  assert.deepEqual(state.notes.map((n) => n.priority), [9, 2]);
  const id = state.notes[0].id;

  const second = await play("Понятно.", { chronicler: (call) => {
    assert.match(call.messages[1].content, new RegExp(`id=${id} \\[9\\]`));
    return { notes: [note({ id, text: "Бомбур сознался и вернул окорок.", priority: 30 })] };
  } }, { state, chronicler: true });
  assert.deepEqual(second.item.notices, []);
  assert.equal(state.notes.length, 2);
  assert.equal(state.notes.find((n) => n.id === id).priority, 10);
  const actors = second.calls.filter((c) => c.role === "actor");
  const zizi = actors.find((c) => c.user.includes("Имя: Зизи")).user;
  assert.match(zizi, /открыта дверь/);
  assert.doesNotMatch(zizi, /Бомбур сознался/);
  assert.match(actors.find((c) => c.user.includes("Имя: Агата")).user, /Бомбур сознался Гильдан/);
});

test("заметки: не больше 5 общих и 10 своих, по убыванию; выбор последних или важных", async () => {
  const state = createState();
  for (let i = 1; i <= 12; i++) addNote(state, { text: `Общий факт ${i}`, priority: i === 1 ? 10 : (i % 5) + 1, owners: ["general"] });
  for (let i = 1; i <= 12; i++) addNote(state, { text: `Факт Агаты ${i}`, priority: (i % 7) + 1, owners: ["agata_krum"] });
  const recent = selectNotes(state, ["general"], 5);
  assert.equal(recent.length, 5);
  assert.ok(!recent.some((n) => n.text === "Общий факт 1"));
  assert.deepEqual(recent.map((n) => n.priority), [...recent.map((n) => n.priority)].sort((a, b) => b - a));
  assert.equal(selectNotes(state, ["general"], 5, "priority")[0].text, "Общий факт 1");
  assert.equal(selectNotes(state, ["agata_krum"], 10).length, 10);
});

test("заметки: незаметное действие знает только мастер, сбой летописца не портит ход, сохраняются", async () => {
  const sneaky = { ...claim({ needs_check: true, hidden: true }), chronicler: () => ({ notes: [note({ owners: ["general"] })] }) };
  const hidden = await play("Тихо беру ключ.", sneaky, { die: 18, chronicler: true });
  assert.deepEqual(hidden.state.notes[0].owners, ["master"]);
  assert.deepEqual(normalizeState(JSON.parse(JSON.stringify(hidden.state))).notes, hidden.state.notes);

  const broken = await play("Подхожу.", { chronicler: () => "мусор" }, { chronicler: true });
  assert.equal(broken.error, null);
  assert.equal(broken.turn.status, "completed");
  assert.ok(broken.item.notices.some((n) => n.startsWith("Заметки не обновлены")));
});

test("время: +5 минут за ход, роли видят часы", async () => {
  const state = createState();
  state.game.timeMinutes = 16 * 60 + 20;
  const { calls } = await play("Подхожу.", {}, { state });
  assert.match(calls[0].user, /Сейчас: день 1, 16:20 \(день\)/);
  assert.match(calls.at(-1).user, /16:20/);
  assert.equal(state.game.timeMinutes, 16 * 60 + 25);
});

test("отношения и состояние NPC меняются, видны режиссёру и лицедею, «нейтрально» убирает", async () => {
  const state = createState();
  const actor = (extra) => () => ({ ...defaults.actor(), ...extra });
  await play("Привет.", { actor: actor({ place: "у погреба", busy: "чистит котёл", relation_to: "player", relation: "настороженность" }) }, { state });
  assert.equal(npcState(state, "agata_krum").relations.player, "настороженность");

  const next = await play("Ещё раз привет.", { actor: actor({ relation_to: "player", relation: "нейтрально" }) }, { state });
  const director = next.calls.find((c) => c.role === "director").user;
  assert.match(director, /Где находится: у погреба/);
  assert.match(director, /Отношение к «Гильдан» сейчас: настороженность/);
  assert.match(director, /Помнит: /);
  assert.match(next.calls.find((c) => c.role === "actor").user, /Чем занят: чистит котёл/);
  assert.equal(npcState(state, "agata_krum").relations.player, undefined);
  assert.equal(normalizeState(JSON.parse(JSON.stringify(state))).npcs.agata_krum.place, "у погреба");
  resetNpcs(state);
  assert.equal(npcState(state, "agata_krum").place, "");
});

test("таймаут: зависший лицедей пропускается, зависший обработчик завершает ход ошибкой", async () => {
  const hang = async (role) => {
    const state = createState();
    state.pipeline.limits.timeoutSec = 1;
    state.pipeline.chronicler = false;
    state.pipeline.master = state.pipeline.background = false;
    const turn = startTurn(state);
    const user = { id: "u", role: "user", content: "Привет.", blocks: [] };
    const item = { id: "a", role: "assistant", content: "", blocks: [] };
    attachMessage(turn, user); attachMessage(turn, item); state.messages.push(user, item);
    const request = (call) => (roleOf(call.schema) === role
      ? new Promise((_, reject) => call.signal.addEventListener("abort", () => reject(new Error("aborted"))))
      : Promise.resolve({ content: JSON.stringify(defaults[roleOf(call.schema)](call)) }));
    let error = null;
    try { await runPipeline({ state, item, turn, canon, request }); } catch (e) { error = e; }
    return { item, turn, error };
  };
  const actor = await hang("actor");
  assert.equal(actor.error, null);
  assert.equal(actor.turn.status, "completed");
  assert.ok(actor.item.notices.some((n) => n.includes("нет ответа за 1 с")));
  const interpreter = await hang("interpreter");
  assert.match(interpreter.error.message, /нет ответа/);
  assert.equal(interpreter.turn.status, "error");
});

test("летописец: вызывается на 5-м и 10-м сообщении", async () => {
  const state = createState();
  const at = [];
  let current = 0;
  let input = "";
  const chronicler = (call) => { at.push(current); input = call.messages[1].content; return { notes: [] }; };
  for (current = 1; current <= 11; current++) {
    const turn = startTurn(state);
    const user = { id: `u${current}`, role: "user", content: `Сообщение ${current}.`, blocks: [] };
    const item = { id: `a${current}`, role: "assistant", content: "", blocks: [] };
    attachMessage(turn, user); attachMessage(turn, item); state.messages.push(user, item);
    const request = async (call) => {
      const role = roleOf(call.schema);
      const make = role === "chronicler" ? chronicler : role === "interpreter" && current === 3 ? claim({ kind: "question" }).interpreter : defaults[role];
      return { content: JSON.stringify(make(call)) };
    };
    await runPipeline({ state, item, turn, canon, request });
  }
  assert.deepEqual(at, [5, 10]);
  assert.match(input, /### Ход 5\./);
});

test("летописец: скрытое не попадает к знавшим старую заметку, чужую память не удалить и не переписать", () => {
  const state = createState();
  const shared = addNote(state, { text: "Окорок пропал.", priority: 8, owners: ["agata_krum"] });
  const open = addNote(state, { text: "Дверь открыта.", priority: 2, owners: ["general"] });
  const shown = new Set([shared.id, open.id]);
  const hidden = [{ present: [], unnoticed: true }];
  applyNoteOps(state, [
    note({ id: shared.id, text: "Гильдан спрятал окорок.", owners: ["general"] }),
    note({ id: open.id, remove: true })
  ], { shown, turns: hidden });
  assert.deepEqual(selectNotes(state, ["agata_krum"], 10).map((n) => n.text), ["Окорок пропал."]);
  assert.ok(state.notes.some((n) => n.text === "Дверь открыта."));
  assert.deepEqual(state.notes.find((n) => n.text.startsWith("Гильдан спрятал")).owners, ["master"]);

  // Зизи без Агаты не может ни удалить, ни переписать то, что знает только Агата
  const zizi = [{ present: ["zizi_shmyg"], unnoticed: false }];
  applyNoteOps(state, [note({ id: shared.id, remove: true }), note({ id: shared.id, text: "Окорок нашёлся.", owners: ["zizi_shmyg"] })], { shown, turns: zizi });
  assert.equal(state.notes.find((n) => n.id === shared.id).text, "Окорок пропал.");
  assert.deepEqual(state.notes.find((n) => n.text === "Окорок нашёлся.").owners, ["zizi_shmyg"]);
});

test("проверка повествования ловит слова и мысли игрока по-русски и цифры механики", () => {
  const bad = (text) => checkNarration([{ id: "x" }], new Map([["x", text]])).length > 0;
  for (const text of ["Ты говоришь, что всё хорошо.", "Всё хорошо, — говоришь ты.", "Ты думаешь о еде.", "Ты решаешь уйти.", "Урон 5 хп."]) assert.ok(bad(text), text);
  for (const text of ["Ты слышишь, как она говорит о еде.", "Ты подходишь к очагу.", "Ты видишь: Зизи отвечает стражнику."]) assert.ok(!bad(text), text);
});

const plan = (extra) => () => ({ ...defaults.master(), ...extra });

test("мастер: сюжет сохраняется, событие и вход NPC попадают в сцену, задача — режиссёру", async () => {
  const state = createState();
  const free = canon.cards.find((c) => !state.characters.some((x) => x.id === c.id)).id;
  const run = await play("Осматриваюсь.", {
    master: plan({ plot: "Скоро придёт гонец.", event: "С улицы доносится колокол.", enter: [{ npc_id: free, how: "Дверь открывается, входит гость." }], director_task: "Пусть обсудят колокол." })
  }, { state, gm: true });
  assert.equal(run.error, null);
  assert.deepEqual(run.roles.slice(0, 3), ["interpreter", "master", "director"]);
  assert.equal(state.plot, "Скоро придёт гонец.");
  assert.ok(npcState(state, free).present);
  assert.ok(state.characters.some((c) => c.id === free));
  assert.match(run.calls.find((c) => c.role === "director").user, /Пусть обсудят колокол/);
  const narrator = run.calls.find((c) => c.role === "narrator").user;
  assert.match(narrator, /колокол[\s\S]*входит гость/);
  // новенький не получает того, что было до его прихода
  const newcomer = run.calls.filter((c) => c.role === "actor").find((c) => c.user.includes("Ты только что появился"));
  assert.doesNotMatch(newcomer.user, /подходит к очагу/);
  assert.ok(run.item.presentIds.includes(free));
  assert.ok(!run.item.events[0].ids.includes(free)); // действие игрока случилось до его прихода
  assert.equal(normalizeState(JSON.parse(JSON.stringify(state))).plot, "Скоро придёт гонец.");
});

test("мастер: уводит NPC, но не собеседника; без права перемещения никого не трогает", async () => {
  const leave = (id) => plan({ leave: [{ npc_id: id, how: "Уходит на кухню." }] });
  const gone = await play("Агата, привет.", { ...claim({ kind: "speech", target_id: "agata_krum" }), master: leave("zizi_shmyg") }, { gm: true });
  assert.equal(npcState(gone.state, "zizi_shmyg").present, false);
  assert.ok(speeches(gone.item).every((b) => b.speakerId !== "zizi_shmyg"));
  const kept = await play("Агата, привет.", { ...claim({ kind: "speech", target_id: "agata_krum" }), master: leave("agata_krum") }, { gm: true });
  assert.equal(npcState(kept.state, "agata_krum").present, true);
  const state = createState();
  state.pipeline.masterMoves = false;
  const locked = await play("Жду.", {}, { state, gm: true });
  assert.deepEqual(locked.calls.find((c) => c.role === "master").schema.properties.leave.items.properties.npc_id.enum, ["none"]);
});

test("фон: пока говорим с одним, другой поёт; песня дословно в плашке, нарратор её не получает", async () => {
  const song = "Эль в кружке, дым под потолком,\nА окорок ушёл пешком.";
  const run = await play("Зизи, что нового?", {
    ...claim({ kind: "speech", target_id: "zizi_shmyg" }),
    director: () => ({ reactions: [{ npc_id: "zizi_shmyg", order: 1, task: "" }] }),
    background: (call) => {
      assert.deepEqual(call.schema.properties.events.items.properties.who.enum, ["crowd", "agata_krum"]);
      return { events: [
        { who: "agata_krum", action: "Агата поёт над котлом.", song: true, speech: song },
        { who: "crowd", action: "Зал отбивает такт кружками.", song: false, speech: "Ещё давай!" }
      ] };
    }
  }, { background: true });
  assert.equal(run.error, null);
  const sung = speeches(run.item).find((b) => b.speakerId === "agata_krum");
  assert.equal(sung.content, `Агата поёт над котлом.\n♪ ${song} ♪`);
  assert.match(run.item.content, /отбивает такт/);
  assert.doesNotMatch(run.calls.find((c) => c.role === "narrator").user, /окорок ушёл пешком/);
  assert.equal(parseDialogue(run.item.content).filter((b) => b.type === "npc_dialogue").length, 2);
  assert.match(run.item.background, /поёт над котлом/);
});

test("хотфикс: действие без реплики остаётся в блоке NPC и не уходит нарратору", async () => {
  const run = await play("Зизи, плесни эля.", {
    ...claim({ kind: "speech" }),
    actor: () => ({ ...defaults.actor(), action: "Зизи молча наливает кружку.", speech: "" })
  });
  assert.deepEqual(run.roles, ["interpreter", "actor", "narrator"]); // имя в тексте: отвечает только она
  assert.deepEqual(speeches(run.item).map((b) => [b.speakerId, b.content]), [["zizi_shmyg", "Зизи молча наливает кружку."]]);
  assert.doesNotMatch(run.calls.at(-1).user, /наливает кружку/);
});

test("хотфикс: имя в любом падеже — один адресат; два имени или ни одного — решает режиссёр", () => {
  const present = [{ id: "leya", name: "Лея" }, { id: "agata", name: "Агата Крум" }];
  assert.equal(namedNpc("Лея, плесни пивка", present).id, "leya");
  assert.equal(namedNpc("Говорю Агате: не буду", present).id, "agata");
  assert.equal(namedNpc("Агата и Лея, привет", present), null);
  assert.equal(namedNpc("Иду налево", present), null);
});

test("хотфикс: ответ игрока попадает летописцу и в память NPC", async () => {
  const state = createState();
  await play("Я авантюрист и суп готовить не буду.", claim({ kind: "speech", summary: "отказывается готовить суп" }), { state });
  const record = state.messages.findLast((m) => m.record).record;
  assert.match(record.player, /суп готовить не буду/);
  assert.match(npcState(state, "agata_krum").memories.at(-1), /суп готовить не буду/);
});
