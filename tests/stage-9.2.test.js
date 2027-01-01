// Регрессия этапа 9.2: свидетели, реакции, последовательность, состав сцены, сбои, диагностика, формат.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createState, normalizeState } from "../public/js/game-state.js";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { npcState, presentNpcs } from "../public/js/pipeline/world.js";
import { applyNoteOps } from "../public/js/pipeline/notes.js";
import { runTurn } from "../public/js/tool-handler.js";
import { takeSnapshot } from "../public/js/undo.js";
import { roleOf, defaults } from "./fake-roles.mjs";

const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));
const AGATA = "agata_krum", ZIZI = "zizi_shmyg";

function open(state, text) {
  const turn = startTurn(state), n = state.messages.length;
  const user = { id: `u${n}`, role: "user", content: text, blocks: [] };
  const item = { id: `a${n}`, role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user);
  attachMessage(turn, item); state.messages.push(item);
  return { turn, item };
}
async function play(state, text, over = {}, rng) {
  const { turn, item } = open(state, text);
  const calls = [];
  let error;
  try {
    await runPipeline({ state, item, turn, canon, toolOptions: rng ? { rng } : {}, request: async (call) => {
      const role = roleOf(call.schema);
      calls.push({ role, user: call.messages[1].content });
      return { content: JSON.stringify((over[role] ?? defaults[role])(call)) };
    } });
  } catch (e) { error = e; }
  return { item, turn, calls, error, roles: calls.map((c) => c.role) };
}
const fresh = (cfg = {}) => {
  const state = createState();
  Object.assign(state.pipeline, { chronicler: false, background: false, master: false }, cfg);
  return state;
};
const who = (call) => (call.messages[1].content.match(/Имя: Агата/) ? AGATA : call.messages[1].content.match(/Имя: Зизи/) ? ZIZI : "other");
const actor = (map) => (call) => ({ ...defaults.actor(), ...(map[who(call)] ?? {}) });
const claim = (extra) => () => ({ ...defaults.interpreter(), ...extra });
const speech = (target = "none", extra = {}) => claim({ kind: "speech", target_id: target, ...extra });
const master = (extra) => () => ({ ...defaults.master(), ...extra });
const both = () => ({ reactions: [{ npc_id: AGATA, order: 1, task: "" }, { npc_id: ZIZI, order: 2, task: "" }] });
const memory = (state, id) => npcState(state, id).memories.join(" | ");
const actorCalls = (run) => run.calls.filter((c) => c.role === "actor");
const boom = () => { throw new Error("провайдер 500"); };

test("9.2.2: ушедший не помнит сказанное после ухода — сам или по решению мастера", async () => {
  const self = fresh();
  await play(self, "Всем привет.", { interpreter: speech(), director: both, actor: actor({ [AGATA]: { action: "Уходит на кухню.", leaves_room: true }, [ZIZI]: { speech: "КЛАД" } }) });
  assert.doesNotMatch(memory(self, AGATA), /КЛАД/);
  assert.match(memory(self, AGATA), /Уходит на кухню[\s\S]*ушёл из зала/);
  const gm = fresh({ master: true });
  await play(gm, "Всем привет.", { interpreter: speech(), master: master({ leave: [{ npc_id: AGATA, how: "Агата уходит." }] }), actor: actor({ [ZIZI]: { speech: "КЛАД" } }) });
  assert.match(memory(gm, AGATA), /Всем привет[\s\S]*Агата уходит/);
  assert.doesNotMatch(memory(gm, AGATA), /КЛАД/);
  const next = await play(gm, "Зизи, ещё.", { interpreter: speech(ZIZI) });
  assert.match(actorCalls(next)[0].user, /КЛАД/); // свидетель помнит
});

test("9.2.2: вошедший помнит только то, что было после прихода", async () => {
  const state = fresh({ master: true });
  await play(state, "СЕКРЕТ_ДО_ПРИХОДА", { interpreter: speech(), master: master({ enter: [{ npc_id: "leya", how: "Входит Лея." }] }), actor: actor({ other: { speech: "Я тут" } }) });
  assert.match(memory(state, "leya"), /Входит Лея[\s\S]*Я тут/);
  assert.doesNotMatch(memory(state, "leya"), /СЕКРЕТ_ДО_ПРИХОДА/);
});

test("9.2.2: шёпот слышит только собеседник, скрытое действие — никто", async () => {
  const state = fresh();
  const run = await play(state, "Встретимся ночью.", { interpreter: speech(AGATA, { hidden: true }) });
  assert.equal(actorCalls(run).length, 1);
  assert.match(memory(state, AGATA), /ночью[\s\S]*шёпотом/);
  assert.equal(memory(state, ZIZI), "");
  assert.ok(run.item.record.parts.every((p) => p.private && p.present.join() === AGATA));
  const sneak = fresh();
  await play(sneak, "Краду ложку.", { interpreter: claim({ summary: "Гильдан крадёт ложку.", hidden: true }) });
  assert.equal(memory(sneak, AGATA) + memory(sneak, ZIZI), "");
});

test("9.2.2: заметку о шёпоте нельзя сделать общеизвестной или отдать постороннему", () => {
  const state = fresh();
  applyNoteOps(state, [{ id: "new", turn: 1, kind: "fact", remove: false, owners: ["general", ZIZI, AGATA], text: "Встреча ночью.", priority: 5 }], { shown: new Set(), turns: [{ present: [AGATA], private: true }] });
  assert.deepEqual(state.notes[0].owners, [AGATA]);
});

test("9.2.2: ответ мастера вне игры не доходит до NPC", async () => {
  const state = fresh();
  await play(state, "Мастер, что скрывает Агата?", { interpreter: claim({ kind: "question" }), answer: () => ({ answer: "ТАЙНА" }) });
  const run = await play(state, "Зизи, налей.", { interpreter: speech(ZIZI) });
  assert.doesNotMatch(actorCalls(run)[0].user, /ТАЙНА/);
});

test("9.2.3 и 9.2.8: отвечает адресат; неадресованный NPC вправе промолчать без фиктивной реплики", async () => {
  const state = fresh();
  const one = await play(state, "Агата, привет.", { interpreter: speech(AGATA) });
  assert.equal(actorCalls(one).length, 1);
  assert.doesNotMatch(actorCalls(one)[0].user, /Реагировать не обязательно/);
  npcState(state, ZIZI).present = false;
  const quiet = await play(state, "Смотрю в окно.", { actor: () => ({ ...defaults.actor(), action: "", speech: "" }) });
  assert.match(actorCalls(quiet)[0].user, /Реагировать не обязательно/);
  assert.ok(!quiet.item.blocks.some((b) => b.type === "npc_dialogue"));
  assert.doesNotMatch(memory(state, AGATA), /Агата Крум: *$/);
});

test("9.2.8: действие без речи и речь с действием — без лишних кавычек", async () => {
  const state = fresh();
  const run = await play(state, "Всем привет.", { interpreter: speech(), director: both, actor: actor({ [AGATA]: { action: "Кивает.", speech: "" }, [ZIZI]: { action: "Машет.", speech: "«Здрасьте»" } }) });
  assert.deepEqual(run.item.blocks.filter((b) => b.type === "npc_dialogue").map((b) => b.content), ["Кивает.", "Машет. «Здрасьте»"]);
});

test("9.2.4: следующий NPC слышит предыдущего, но не его настроение и отношения", async () => {
  const state = fresh();
  const run = await play(state, "Всем привет.", { interpreter: speech(), director: both, actor: actor({ [AGATA]: { speech: "ПЕРВАЯ", mood: "ТАЙНАЯ_ЗЛОБА" } }) });
  const second = actorCalls(run)[1].user;
  assert.match(second, /ПЕРВАЯ/);
  assert.doesNotMatch(second, /ТАЙНАЯ_ЗЛОБА/);
});

test("9.2.5: состав сцены меняется с записью в журнал; повторы и чужие id отклоняются", async () => {
  const state = fresh({ master: true });
  await play(state, "Ну?", { master: master({ leave: [{ npc_id: AGATA, how: "" }, { npc_id: AGATA, how: "" }], enter: [{ npc_id: "leya", how: "" }, { npc_id: "leya", how: "" }] }) });
  const moves = () => state.journal.map((j) => j.tool).filter((t) => t.startsWith("npc_"));
  assert.deepEqual(moves(), ["npc_leave", "npc_enter"]);
  assert.deepEqual(presentNpcs(state).map((c) => c.id).sort(), ["leya", ZIZI]);
  const bad = await play(state, "Ну?", { master: master({ enter: [{ npc_id: "нет_такого", how: "" }] }) });
  assert.equal(bad.error, undefined);
  assert.equal(moves().length, 2);
});

for (const stage of ["interpreter", "actor", "narrator"]) {
  test(`9.2.6: сбой на этапе ${stage} не меняет мир, повтор не дублирует эффекты`, async () => {
    const state = fresh({ master: true });
    const over = { interpreter: claim({ needs_check: true, target_id: "dummy", harm: "light" }), master: master({ plot: "НОВЫЙ", leave: [{ npc_id: AGATA, how: "" }] }) };
    const world = () => JSON.stringify([state.game, state.npcs, state.notes, state.plot, state.current, state.journal, state.characters]);
    npcState(state, AGATA); npcState(state, ZIZI);
    const before = world();
    const failed = await play(state, "Бью манекен.", { ...over, [stage]: boom }, () => 3 + 12);
    assert.equal(failed.turn.status, "error");
    assert.equal(world(), before);
    assert.ok(failed.item.discarded);
    const ok = await play(state, "Бью манекен.", over, () => 3 + 12);
    assert.equal(ok.error, undefined);
    assert.equal(state.journal.filter((j) => j.tool === "apply_damage").length, 1);
  });
}

test("9.2.6: после ошибки повтор получает тот же бросок, после успеха и STOP — новый", async () => {
  const state = fresh();
  const over = { interpreter: claim({ needs_check: true }) };
  const die = (run) => run.item.blocks.find((b) => b.type === "tool_result").content;
  const first = await play(state, "Прыгаю.", { ...over, narrator: boom }, () => 17);
  assert.match(first.item.notices.join(), /Бросок сохранён/);
  const restored = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(restored.replay, state.replay);
  const retry = await play(state, "Прыгаю.", over, () => 2);
  assert.equal(die(retry), die(first));
  assert.equal(state.replay, undefined);
  assert.notEqual(die(await play(state, "Прыгаю.", over, () => 2)), die(first));
  const stop = () => { throw Object.assign(new Error("stop"), { name: "AbortError" }); };
  await play(state, "Лезу.", { ...over, narrator: stop }, () => 17);
  assert.equal(state.replay, undefined);
});

test("9.2.6: сбой режиссёра, фона и верификатора не проваливает ход", async () => {
  const state = fresh({ background: true, verifier: true });
  const run = await play(state, "Всем привет.", { interpreter: speech(), director: boom, background: boom, verifier: boom, narrator: defaults.narrator });
  assert.equal(run.error, undefined);
  assert.equal(run.turn.status, "completed");
  assert.match(run.item.notices.join(), /Фон пропущен/);
});

test("9.2.6: перезагрузка страницы посреди генерации не оставляет половину хода", () => {
  const state = fresh();
  const snapshot = takeSnapshot(state, null);
  const { turn, item } = open(state, "Ну?");
  state.undo = { ...snapshot, turnId: turn.id };
  item.pending = true;
  state.plot = "ПОЛОВИНА";
  const loaded = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(loaded.plot, "");
  assert.ok(loaded.messages.every((m) => m.discarded));
});

test("9.2.7: первичные и повторные вызовы, глубина и инициатор", async () => {
  const state = fresh();
  state.pipeline.limits.replyDepth = 2;
  const run = await play(state, "Агата, привет.", { interpreter: speech(AGATA), actor: (call) => ({ ...defaults.actor(), wants_reply_from: call.schema.properties.wants_reply_from.enum[1] }) });
  assert.deepEqual(run.item.stages.find((s) => s.label === "Вызовы NPC").calls, { primary: 1, total: 3, maxDepth: 2, failed: 0 });
  assert.deepEqual(run.item.stages.filter((s) => s.stage === "actor").map((s) => [s.depth, s.by]), [[0, "обращение игрока"], [1, "Агата Крум"], [2, "Зизи Шмыг"]]);
});

test("старые сохранения: ход без событий по-прежнему виден его свидетелю", async () => {
  const state = fresh();
  state.messages.push({ id: "u0", role: "user", content: "СТАРОЕ", turnId: "turn_0001", blocks: [] },
    { id: "a0", role: "assistant", content: "Ответ", turnId: "turn_0001", blocks: [{ type: "narration", content: "Ответ" }], presentIds: [AGATA] });
  state.turns.push({ id: "turn_0001", number: 1, status: "completed", startedAt: null, completedAt: null, messageIds: ["u0", "a0"] });
  const run = await play(state, "Агата?", { interpreter: speech(AGATA) });
  assert.match(actorCalls(run)[0].user, /СТАРОЕ/);
});

test("моно-режим: память по свидетелям, откат при сбое", async () => {
  const state = createState();
  state.pipeline.enabled = false;
  const ok = open(state, "Агата, я авантюрист.");
  const replies = ['{"type":"tool_call","tool":"npc_leave","args":{"npc":"agata_krum"}}', "Агата уже ушла, Зизи хихикает."];
  await runTurn({ state, item: ok.item, turn: ok.turn, request: async () => ({ content: replies.shift(), reasoning: "" }) });
  assert.match(memory(state, AGATA), /авантюрист/);
  assert.doesNotMatch(memory(state, AGATA), /хихикает/);
  assert.match(memory(state, ZIZI), /хихикает/);
  assert.ok(ok.item.record);
  const before = JSON.stringify([state.npcs, state.game, state.journal]);
  const bad = open(state, "Ещё.");
  const queue = ['{"type":"tool_call","tool":"apply_damage","args":{"target":"dummy","amount":5}}'];
  await assert.rejects(runTurn({ state, item: bad.item, turn: bad.turn, request: async () => (queue.length ? { content: queue.shift(), reasoning: "" } : boom()) }));
  assert.equal(JSON.stringify([state.npcs, state.game, state.journal]), before);
});
