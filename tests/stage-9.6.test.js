// Этап 9.6: персонаж и кампания раздельно, общий мир, придуманные NPC.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createState, normalizeState } from "../public/js/game-state.js";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { npcState } from "../public/js/pipeline/world.js";
import { exportCharacter, importCharacter, exportCampaign, importCampaign } from "../public/js/campaign/character.js";
import { publish, loadLedger, incoming, accept } from "../public/js/campaign/ledger.js";
import { createNpc, archiveNpc, dropCast, withCast, NPC_LIMITS } from "../public/js/campaign/npcs.js";
import { addItem, itemsOf } from "../public/js/world/items.js";
import { addEffect, effectsOf } from "../public/js/world/rules.js";
import { heroSheet } from "../public/js/hero.js";
import { roleOf, defaults } from "./fake-roles.mjs";

const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));
const copy = (v) => JSON.parse(JSON.stringify(v));
const smith = { name: "Торвальд Искра", race: "дворф", gender: "мужчина", job: "кузнец", appearance: "Широкий, в копоти.", character: "Ворчун.", background: "Пришёл с гор.", reason: "нужен кузнец" };

function hero() {
  const state = createState();
  state.hero.stats["Сила"] = 16;
  state.game.entities[0].hp = 7;
  addItem(state, "sword", "player", 1).equipped = true;
  addItem(state, "coin", "player", 12);
  addEffect(state, "player", "отравлен", 100);
  npcState(state, "agata_krum").relations.player = "должник";
  state.story.push({ text: "Спас мельника.", campaign: state.campaign.id, title: "А" });
  return state;
}

test("персонаж переносится со своими вещами и прошлым; повторный импорт не плодит копий", () => {
  const file = copy(exportCharacter(hero()));
  const other = createState();
  addItem(other, "bread", "kitchen" && "l:kitchen", 2);
  const once = importCharacter(other, file).state;
  const twice = importCharacter(once, file).state;
  assert.deepEqual(itemsOf(twice, "c:player").map((i) => [i.type, i.qty]), [["sword", 1], ["coin", 12]]);
  assert.equal(twice.game.entities[0].hp, 7);
  assert.equal(effectsOf(twice, "player")[0].name, "отравлен");
  assert.equal(twice.heroId, file.id);
  assert.equal(itemsOf(twice, "l:kitchen").length, 1);
  assert.equal(npcState(twice, "agata_krum").relations.player, "должник");
  assert.match(heroSheet(twice, "Гильдан"), /Спас мельника/);
  assert.ok(!npcState(twice, "agata_krum").memories.join().includes("мельника"));
});

test("конфликты импорта предсказуемы, а ошибка не трогает кампанию", () => {
  const file = copy(exportCharacter(hero()));
  file.items.push({ type: "unknown_thing", qty: 1 }, { type: "amulet", qty: 1 });
  file.types.amulet = { name: "Амулет", category: "прочее", weight: 0.1, stack: 1 };
  file.relations.push({ npcId: "nobody", name: "Никто", value: "друг" });
  file.effects.push({ name: "крылатый", minutes: 5 });
  const target = createState();
  target.inv.types.amulet = { name: "Другой амулет", category: "прочее", weight: 0.1, stack: 1 };
  const before = JSON.stringify(target);
  const { state, warnings } = importCharacter(target, file);
  assert.equal(JSON.stringify(target), before);
  assert.equal(warnings.length, 3);
  assert.equal(state.inv.types.amulet_2.name, "Амулет");
  assert.throws(() => importCharacter(target, { format: "x" }));
  assert.throws(() => importCharacter(target, { ...file, version: 99 }), /новой версии/);
  assert.throws(() => importCampaign(target, {}));
  assert.equal(JSON.stringify(target), before);
});

test("кампания сохраняется без героя и подключает текущего", () => {
  const a = hero();
  a.title = "Мир А";
  npcState(a, "bombur").memories.push("помнит");
  const file = copy(exportCampaign(a));
  assert.equal(file.state.inv.items.length, 0);
  assert.equal(file.state.story.length, 0);
  const me = hero();
  const { state } = importCampaign(me, file);
  assert.equal(state.title, "Мир А");
  assert.equal(state.campaign.id, a.campaign.id);
  assert.deepEqual(state.npcs.bombur.memories, ["помнит"]);
  assert.equal(state.heroId, me.heroId);
  assert.equal(itemsOf(state, "c:player").length, 2);
});

test("общий мир: только опубликованное, один раз, слух остаётся слухом", () => {
  const data = new Map();
  const store = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const a = createState(), b = createState();
  npcState(a, "agata_krum").memories.push("личная сцена");
  publish(a, { text: "Мост рухнул." }, store);
  const ledger = loadLedger(store);
  assert.equal(incoming(a, ledger).length, 0);
  assert.equal(incoming(b, ledger).length, 1);
  assert.ok(accept(b, ledger[0]));
  assert.ok(!accept(b, ledger[0]));
  assert.equal(b.notes.length, 1);
  assert.equal(b.notes[0].kind, "rumor");
  assert.ok(!JSON.stringify(b).includes("личная сцена"));
});

test("придуманный NPC: проверка, уникальный ID, повторное использование, лимит, архив", () => {
  const state = createState();
  assert.equal(createNpc(state, canon, { name: " " }).ok, false);
  assert.equal(createNpc(state, canon, { name: "Пустышка" }).ok, false);
  const made = createNpc(state, canon, smith);
  assert.ok(made.ok && !made.reused);
  assert.deepEqual(createNpc(state, canon, { ...smith, job: "другое" }), { ok: true, id: made.id, reused: true });
  assert.equal(createNpc(state, canon, { ...smith, name: "Лира Вторая" }).error, "лимит новых персонажей");
  state.currentTurn += NPC_LIMITS.everyTurns;
  assert.ok(createNpc(state, canon, { ...smith, name: "Лира Вторая" }).ok);
  assert.equal(state.cast.cards[made.id].job, "кузнец");
  const loaded = normalizeState(copy(state));
  assert.ok(withCast(canon, loaded).cards.some((c) => c.id === made.id));
  archiveNpc(loaded, made.id);
  assert.equal(npcState(loaded, made.id).present, false);
  dropCast(loaded);
  assert.ok(!loaded.characters.some((c) => c.id === made.id));
});

async function play(state, over = {}) {
  const turn = startTurn(state), n = state.messages.length;
  const user = { id: `u${n}`, role: "user", content: "Нужен кузнец.", blocks: [] };
  const item = { id: `a${n}`, role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user);
  attachMessage(turn, item); state.messages.push(item);
  let calls = 0, error;
  try {
    await runPipeline({ state, item, turn, canon, request: async (call) => {
      calls++;
      return { content: JSON.stringify((over[roleOf(call.schema)] ?? defaults[roleOf(call.schema)])(call)) };
    } });
  } catch (e) { error = e; }
  return { item, calls, error };
}
const proposing = () => ({ ...defaults.master(), new_npc: [smith] });

test("конвейер: новый NPC приходит в сцену; настройка отключает; сбой не оставляет записи", async () => {
  const fresh = () => { const s = createState(); Object.assign(s.pipeline, { chronicler: false, background: false }); return s; };
  const state = fresh();
  const run = await play(state, { master: proposing });
  assert.equal(run.error, undefined);
  const [id] = Object.keys(state.cast.cards);
  assert.equal(npcState(state, id).present, true);
  assert.equal(state.story.length, 1);
  const off = fresh();
  off.pipeline.dynamicNpcs = false;
  await play(off, { master: proposing });
  assert.deepEqual(off.cast.cards, {});
  const broken = fresh();
  const failed = await play(broken, { master: proposing, narrator: () => { throw new Error("500"); } });
  assert.ok(failed.error);
  assert.deepEqual(broken.cast.cards, {});
  assert.ok(!broken.characters.some((c) => c.name === smith.name));
});
