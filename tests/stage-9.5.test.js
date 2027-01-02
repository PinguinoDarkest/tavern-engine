import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { runTurn } from "../public/js/tool-handler.js";
import { roleOf, defaults } from "./fake-roles.mjs";
import { createState, normalizeState } from "../public/js/game-state.js";
import { resolveAction } from "../public/js/pipeline/resolve.js";
import { npcState } from "../public/js/pipeline/world.js";
import { advanceWorld, parseSchedule } from "../public/js/pipeline/clock.js";
import { takeSnapshot, restoreWorld } from "../public/js/undo.js";
import { executeTool } from "../public/js/tool-handler.js";
import { addItem, moveItem, splitStack, mergeStacks, equipItem, itemsOf } from "../public/js/world/items.js";
import { itemAction, travel, reachable } from "../public/js/world/actions.js";
import { addPlace, route, rollTravelEvent, nodeById } from "../public/js/world/map.js";
import { addEffect, effectsOf, tickEffects, checkContext, reduceDamage } from "../public/js/world/rules.js";

const calm = (sides) => sides; // максимум на кубике: событий в пути нет
const total = (state, type) => state.inv.items.filter((i) => i.type === type).reduce((s, i) => s + i.qty, 0);

test("проверки: без вещей и эффектов всё как раньше, с ними — модификаторы, помеха и защита", () => {
  const state = createState();
  assert.deepEqual(checkContext(state, "player", "Сила").parts.filter(([n]) => n !== "Сила"), []);
  const run = () => resolveAction(structuredClone(state), { actor: "Гильдан", who: "player", needsCheck: true, characteristic: "Сила", difficulty: "средне", harm: "none" }, { rng: () => 10 });
  assert.equal(run().outcome, run().outcome); // один ввод — один результат
  addEffect(state, "player", "отравлен");
  addEffect(state, "player", "напуган");
  const context = checkContext(state, "player", "Сила");
  assert.equal(context.mode, "disadvantage");
  assert.ok(context.parts.some(([name, v]) => name === "отравлен" && v === -2));
  assert.equal(reduceDamage(2, 10), 1);
  assert.equal(addEffect(state, "player", "неведомый"), null);
});

test("эффекты: урон по часам, один раз; постоянные не истекают", () => {
  const state = createState();
  const hp = () => state.game.entities[0].hp;
  addEffect(state, "player", "отравлен", 180);
  addEffect(state, "player", "вдохновлён", null);
  state.game.timeMinutes += 120;
  tickEffects(state);
  assert.equal(hp(), 18);
  tickEffects(state);
  assert.equal(hp(), 18);
  state.game.timeMinutes += 10000;
  tickEffects(state);
  assert.equal(hp(), 17);
  assert.deepEqual(effectsOf(state, "player").map((e) => e.name), ["вдохновлён"]);
});

test("инвентарь: передача не теряет и не дублирует предметы, ошибки ничего не меняют", () => {
  const state = createState();
  const beer = addItem(state, "beer", "player", 4);
  const part = splitStack(state, beer.uid, 1);
  assert.equal(total(state, "beer"), 4);
  mergeStacks(state, part.uid, beer.uid);
  assert.equal(itemsOf(state, "c:player").length, 1);
  const before = structuredClone(state.inv);
  assert.throws(() => moveItem(state, beer.uid, "player", 9));
  assert.throws(() => itemAction(state, { action: "give", item: beer.uid, target: "nobody" }));
  assert.throws(() => addItem(state, "sword", "player", 500));
  assert.throws(() => equipItem(state, beer.uid));
  assert.deepEqual(state.inv, before);
  itemAction(state, { action: "give", item: beer.uid, target: "agata_krum", qty: 1 });
  assert.equal(itemsOf(state, "c:agata_krum")[0].qty, 1);
  assert.equal(total(state, "beer"), 4);
});

test("хранилища: положить и забрать можно только рядом; сохранение не меняет баланс", () => {
  const state = createState();
  const coin = addItem(state, "coin", "player", 5);
  assert.throws(() => itemAction(state, { action: "put", item: coin.uid }), /хранилища/);
  travel(state, "kitchen", { rng: calm });
  itemAction(state, { action: "put", item: coin.uid });
  assert.equal(itemsOf(state, "b:pantry")[0].qty, 5);
  const loaded = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(total(loaded, "coin"), 5);
  assert.equal(loaded.map.here, "kitchen");
  assert.ok(reachable(loaded).length);
});

test("маршрут: несколько переходов, закрытый путь, закрытие по дороге", () => {
  const state = createState();
  assert.deepEqual(route(state.map, "zal", "road").map((s) => s.to), ["yard", "village", "road"]);
  assert.equal(travel(state, "village", { rng: calm }).minutes, 11);
  const edge = state.map.edges.find((e) => e.a === "yard" && e.b === "village");
  edge.closed = true;
  assert.throws(() => travel(state, "zal", { rng: calm }), /нельзя/);
  assert.equal(state.map.here, "village");
  edge.closed = false;
  const trip = travel(state, "cellar", { rng: calm, onStep: (s) => { if (s.to === "yard") state.map.edges.find((e) => e.a === "zal" && e.b === "yard").closed = true; } });
  assert.equal(trip.arrived, "yard");
  assert.ok(trip.facts.at(-1).includes("не удалось"));
});

test("переход меняет состав сцены, расписание ведёт NPC по карте", () => {
  const state = createState();
  npcState(state, "agata_krum").present = true;
  travel(state, "yard", { rng: calm });
  assert.equal(npcState(state, "agata_krum").present, false);
  assert.equal(npcState(state, "agata_krum").loc, "zal");
  travel(state, "zal", { rng: calm });
  assert.equal(npcState(state, "agata_krum").present, true);
  npcState(state, "agata_krum").schedule = parseSchedule("00:00-23:59 | Кухня | варит");
  const move = (id, present) => executeTool(state, { tool: present ? "npc_enter" : "npc_leave", args: { npc: id } }).ok;
  advanceWorld(state, { move });
  assert.equal(npcState(state, "agata_krum").loc, "kitchen");
  assert.equal(npcState(state, "agata_krum").present, false);
  travel(state, "kitchen", { rng: calm });
  assert.equal(npcState(state, "agata_krum").present, true);
});

test("новое место проверяется; события в пути воспроизводимы", () => {
  const state = createState();
  assert.equal(addPlace(state.map, { name: "  ", from: "zal" }).ok, false);
  assert.equal(addPlace(state.map, { name: "Мельница", from: "nowhere" }).ok, false);
  const mill = addPlace(state.map, { name: "Мельница", type: "чертоги", from: "village", minutes: 100000 });
  assert.equal(mill.node.type, "прочее");
  assert.equal(addPlace(state.map, { name: "МЕЛЬНИЦА", from: "zal" }).ok, false);
  assert.ok(route(state.map, "zal", mill.node.id));
  const steps = route(state.map, "zal", "forest");
  const event = () => rollTravelEvent(state.map, steps, () => 1);
  assert.deepEqual(event(), event());
  assert.equal(rollTravelEvent(state.map, steps, calm), null);
});

test("старое сохранение: место NPC становится узлом, название сохраняется; откат возвращает карту и вещи", () => {
  const old = JSON.parse(JSON.stringify(createState()));
  delete old.map;
  delete old.inv;
  old.npcs = { bombur: { present: false, place: "Старая кузница" }, agata_krum: { present: true, place: "у окна" } };
  const state = normalizeState(old);
  assert.equal(nodeById(state.map, state.npcs.bombur.loc).name, "Старая кузница");
  assert.equal(state.npcs.bombur.place, "Старая кузница");
  assert.equal(state.npcs.agata_krum.loc, "zal");
  assert.ok(!state.map.nodes.some((n) => n.name === "у окна"));
  const snapshot = takeSnapshot(state, "t1");
  addItem(state, "coin", "player", 3);
  travel(state, "yard", { rng: calm });
  restoreWorld(state, snapshot.data);
  assert.equal(state.map.here, "zal");
  assert.equal(total(state, "coin"), 0);
});

const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));
function opened(state) {
  const turn = startTurn(state), n = state.messages.length;
  const user = { id: `u${n}`, role: "user", content: "Иду.", blocks: [] };
  const item = { id: `a${n}`, role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user);
  attachMessage(turn, item); state.messages.push(item);
  return { turn, item };
}
async function play(state, over = {}) {
  const { turn, item } = opened(state);
  let error;
  try {
    await runPipeline({ state, item, turn, canon, request: async (call) => ({ content: JSON.stringify((over[roleOf(call.schema)] ?? defaults[roleOf(call.schema)])(call)) }), toolOptions: { rng: calm } });
  } catch (e) { error = e; }
  return { item, error };
}
const claim = (extra) => () => ({ ...defaults.interpreter(), ...extra });
const quiet = () => {
  const state = createState();
  Object.assign(state.pipeline, { chronicler: false, background: false });
  npcState(state, "agata_krum").present = true;
  return state;
};

test("конвейер: переход и вещи выполняет движок, память следует за присутствием", async () => {
  const state = quiet();
  const coin = addItem(state, "coin", "player", 1);
  await play(state, { interpreter: claim({ item_action: "give", item: coin.uid, target_id: "agata_krum" }) });
  assert.equal(itemsOf(state, "c:agata_krum").length, 1);
  const start = state.game.timeMinutes;
  const run = await play(state, { interpreter: claim({ move_to: "village", summary: "Гильдан идёт на площадь." }) });
  assert.equal(run.error, undefined);
  assert.equal(state.map.here, "village");
  assert.equal(state.game.timeMinutes - start, 11);
  assert.equal(npcState(state, "agata_krum").present, false);
  await play(state, { interpreter: claim({ summary: "Гильдан кричит тайное слово." }) });
  assert.ok(!npcState(state, "agata_krum").memories.join(" ").includes("тайное слово"));
});

test("конвейер: новое место от мастера; при сбое карта и вещи не меняются", async () => {
  const state = quiet();
  const place = { name: "Часовня", type: "поселение", description: "Старые стены.", points: ["алтарь"] };
  await play(state, { master: () => ({ ...defaults.master(), new_place: [place] }) });
  assert.ok(state.map.nodes.some((n) => n.name === "Часовня"));
  const coin = addItem(state, "coin", "player", 1);
  const before = JSON.stringify([state.map, state.inv, state.game.timeMinutes]);
  const run = await play(state, { interpreter: claim({ move_to: "yard", item_action: "drop", item: coin.uid }), narrator: () => { throw new Error("500"); } });
  assert.ok(run.error);
  assert.equal(JSON.stringify([state.map, state.inv, state.game.timeMinutes]), before);
});

test("моно-режим: инструменты travel и item", async () => {
  const state = createState();
  addItem(state, "bread", "player", 2);
  const uid = state.inv.items[0].uid;
  const replies = [`{"type":"tool_call","tool":"item","args":{"action":"use","item":"${uid}"}}`, `{"type":"tool_call","tool":"travel","args":{"place":"Двор"}}`, "Вы во дворе."];
  const { turn, item } = opened(state);
  await runTurn({ state, item, turn, request: async () => ({ content: replies.shift() ?? "Всё." }), toolOptions: { rng: calm } });
  assert.equal(total(state, "bread"), 1);
  assert.equal(state.map.here, "yard");
});
