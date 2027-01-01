// Регрессия этапа 9.4: длительность, очередь событий, расписания, задачи, согласование с памятью и сохранением.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createState, normalizeState } from "../public/js/game-state.js";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { npcState, recall } from "../public/js/pipeline/world.js";
import { scheduleEvent, cancelEvent, assignTask, stopTask, activeTask, advanceWorld, parseSchedule, formatSchedule, slotAt, pendingList } from "../public/js/pipeline/clock.js";
import { runTurn } from "../public/js/tool-handler.js";
import { roleOf, defaults } from "./fake-roles.mjs";

const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));
const AGATA = "agata_krum", ZIZI = "zizi_shmyg";
const reload = (state) => normalizeState(JSON.parse(JSON.stringify(state)));
const fresh = (cfg = {}) => {
  const state = createState();
  Object.assign(state.pipeline, { chronicler: false, background: false, master: false }, cfg);
  return state;
};
async function play(state, over = {}) {
  const turn = startTurn(state), n = state.messages.length;
  const user = { id: `u${n}`, role: "user", content: "Ну.", blocks: [] };
  const item = { id: `a${n}`, role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user);
  attachMessage(turn, item); state.messages.push(item);
  let calls = 0, error;
  try {
    await runPipeline({ state, item, turn, canon, request: async (call) => {
      calls++;
      const role = roleOf(call.schema);
      return { content: JSON.stringify((over[role] ?? defaults[role])(call)) };
    } });
  } catch (e) { error = e; }
  return { item, turn, calls, error };
}
const claim = (extra) => () => ({ ...defaults.interpreter(), ...extra });
const master = (extra) => () => ({ ...defaults.master(), ...extra });
const text = (run) => run.item.blocks.map((b) => b.content).join("\n");

test("9.4.1: разная длительность; вопрос и ошибка времени не двигают", async () => {
  const state = fresh();
  const passed = async (over) => { const t = state.game.timeMinutes; await play(state, over); return state.game.timeMinutes - t; };
  assert.equal(await passed({ interpreter: claim({ duration: "instant" }) }), 1);
  assert.equal(await passed({ interpreter: claim({ duration: "night" }) }), 480);
  assert.equal(await passed({ interpreter: claim({ kind: "speech", duration: "night" }) }), 30);
  assert.equal(await passed({ interpreter: claim({ kind: "question", duration: "night" }) }), 0);
  assert.equal(await passed({ interpreter: claim({ duration: "long" }), narrator: () => { throw new Error("500"); } }), 0);
});

test("9.4.2: события по порядку, отмена, перезагрузка, без повторного запуска", () => {
  const state = createState();
  const at = state.game.timeMinutes;
  scheduleEvent(state, { at: at + 20, text: "Второе" });
  scheduleEvent(state, { at: at + 10, text: "Первое" });
  scheduleEvent(state, { at: at + 10, text: "Тоже первое" });
  const dropped = scheduleEvent(state, { at: at + 15, text: "Отменённое" });
  assert.ok(cancelEvent(state, dropped.id));
  const later = reload(state);
  later.game.timeMinutes += 5000;
  assert.deepEqual(advanceWorld(later).map((e) => e.text), ["Первое", "Тоже первое", "Второе"]);
  assert.deepEqual(advanceWorld(reload(later)), []);
});

test("9.4.2/9.4.6: событие из мастера наступает позже и попадает в память только присутствующим", async () => {
  const state = fresh({ master: true });
  npcState(state, ZIZI).present = false;
  await play(state, { master: master({ later: [{ in_minutes: 30, what: "Привезли бочку." }] }) });
  assert.equal(pendingList(state).length, 1);
  state.pipeline.master = false;
  const run = await play(state, { interpreter: claim({ duration: "task" }) });
  assert.match(text(run), /Привезли бочку/);
  assert.match(recall(state, AGATA).join(), /Привезли бочку/);
  assert.doesNotMatch(recall(state, ZIZI).join(), /бочку/);
});

test("9.4.3: расписание разбирается, переходит через полночь, уводит и возвращает без запросов к модели", async () => {
  const slots = parseSchedule("23:00-07:00 | комната | спит\n08:00-22:00 | зал | хозяйничает\nмусор\n25:00-26:00 | зал");
  assert.equal(slots.length, 2);
  assert.equal(parseSchedule(formatSchedule(slots)).length, 2);
  assert.equal(slotAt(slots, 30).activity, "спит");
  assert.equal(slotAt(slots, 7 * 60 + 30), null);
  const state = fresh();
  state.game.timeMinutes = 22 * 60 + 58;
  npcState(state, AGATA).schedule = slots;
  const night = await play(state, { interpreter: claim({ duration: "talk" }) });
  const plain = await play(fresh(), { interpreter: claim({ duration: "talk" }) });
  assert.equal(night.calls, plain.calls);
  assert.equal(npcState(state, AGATA).present, false);
  assert.equal(npcState(state, AGATA).busy, "спит");
  assert.match(text(night), /Агата Крум уходит: комната/);
  state.game.timeMinutes = 8 * 60 + 1440;
  await play(state);
  assert.equal(npcState(reload(state), AGATA).present, true);
  assert.equal(state.journal.filter((j) => j.tool.startsWith("npc_")).length, 2);
});

test("9.4.4: задача занимает NPC, завершается в срок, отменённая не завершается, двойной не бывает", () => {
  const state = createState();
  npcState(state, AGATA).schedule = parseSchedule("00:00-23:59 | двор | рубит дрова");
  const task = assignTask(state, { npc: AGATA, what: "варит суп", minutes: 60 });
  assert.equal(npcState(state, AGATA).busy, "варит суп");
  assert.equal(assignTask(state, { npc: AGATA, what: "моет пол", minutes: 5 }), null);
  advanceWorld(state, { move: () => true });
  assert.equal(npcState(state, AGATA).busy, "варит суп"); // расписание не перебивает дело
  state.game.timeMinutes += 61;
  assert.match(advanceWorld(state)[0].text, /закончено дело «варит суп»/);
  assert.equal(activeTask(state, AGATA), null);
  const other = assignTask(reload(state), { npc: ZIZI, what: "спит", minutes: 10 });
  const again = reload(state);
  const second = assignTask(again, { npc: ZIZI, what: "спит", minutes: 10 });
  assert.ok(other && stopTask(again, second.id));
  again.game.timeMinutes += 20;
  assert.deepEqual(advanceWorld(again), []);
  assert.ok(task);
});

test("9.4.6: сбой хода откатывает очередь и задачи", async () => {
  const state = fresh({ master: true });
  const run = await play(state, { master: master({ tasks: [{ npc_id: AGATA, what: "варит суп", minutes: 60 }], later: [{ in_minutes: 5, what: "Гром." }] }), narrator: () => { throw new Error("500"); } });
  assert.ok(run.error);
  assert.deepEqual([state.world.events, state.world.tasks], [[], []]);
});

test("9.4: моно-режим — после advance_time мир тоже продвигается", async () => {
  const state = createState();
  state.pipeline.enabled = false;
  scheduleEvent(state, { at: state.game.timeMinutes + 60, text: "Пробил колокол." });
  const turn = startTurn(state);
  const user = { id: "u", role: "user", content: "Жду.", blocks: [] }, item = { id: "a", role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user); attachMessage(turn, item); state.messages.push(item);
  const queue = ['{"type":"tool_call","tool":"advance_time","args":{"hours":2}}', "Вы дождались."];
  await runTurn({ state, item, turn, request: async () => ({ content: queue.shift(), reasoning: "" }) });
  assert.ok(item.blocks.some((b) => b.content === "Пробил колокол."));
  assert.match(recall(state, AGATA).join(), /Пробил колокол/);
});
