// Регрессия этапа 9.3: память, владение знаниями, слухи, бюджет контекста, правила мира, старые сохранения.
import test from "node:test";
import assert from "node:assert/strict";
import { createState, normalizeState } from "../public/js/game-state.js";
import { npcState, remember, recall, commitMemories, sceneKnowledge, MEMORY_LIMIT, LONG_LIMIT } from "../public/js/pipeline/world.js";
import { applyNoteOps, addNote, noteLine } from "../public/js/pipeline/notes.js";
import { addNpc, findCharacter } from "../public/js/character-registry.js";
import { rename } from "../public/js/names.js";
import { fitPrompt } from "../public/js/context-fit.js";
import { distributeTokens, budgetWarnings, estimateTokens } from "../public/js/budget.js";
import { buildSystemPrompt } from "../public/js/prompt.js";
import { executeTool } from "../public/js/tool-handler.js";

const AGATA = "agata_krum", ZIZI = "zizi_shmyg";
const reload = (state) => normalizeState(JSON.parse(JSON.stringify(state)));

test("9.3.2/9.3.3: требование и отказ не вытесняются мелочами и переживают сохранение", () => {
  const state = createState();
  commitMemories(state, [{ text: "Агата: «Марш на кухню!»", ids: [AGATA], about: [AGATA] }], { turnId: "turn_0001" });
  commitMemories(state, [{ text: "Гильдан говорит: «Я авантюрист, суп готовить не буду».", ids: [AGATA], about: [AGATA] }], { turnId: "turn_0002" });
  for (let i = 0; i < 30; i++) commitMemories(state, [{ text: `На фоне: мелочь ${i}`, ids: [AGATA], background: true }]);
  const known = recall(reload(state), AGATA).join("\n");
  assert.match(known, /Марш на кухню[\s\S]*суп готовить не буду/);
  assert.equal(npcState(state, AGATA).memories.length, MEMORY_LIMIT);
});

test("9.3.3: в долгой памяти сначала уходит менее важное", () => {
  const state = createState();
  remember(state, [AGATA], "УДАР", { weight: 5 });
  for (let i = 0; i < LONG_LIMIT + 5; i++) remember(state, [AGATA], `разговор ${i}`, { weight: 3 });
  const long = npcState(state, AGATA).longTerm;
  assert.equal(long.length, LONG_LIMIT);
  assert.ok(long.some((m) => m.text === "УДАР"));
});

test("9.3.4: одинаковое первое имя не смешивает знания, переименование их не обрывает", () => {
  const state = createState();
  addNpc(state.characters, { id: "agata_bor", name: "Агата Бор" });
  const cast = state.characters.filter((c) => c.type === "npc");
  const [agata, other] = [AGATA, "agata_bor"].map((id) => findCharacter(state.characters, id));
  const scene = "Зал.\nКто что знает:\n- Агата Крум знает про погреб.\n- Агата Бор знает про колодец.\n- Агата знает неизвестно что.";
  assert.deepEqual(sceneKnowledge(scene, agata, cast), ["Агата Крум знает про погреб."]);
  assert.deepEqual(sceneKnowledge(scene, other, cast), ["Агата Бор знает про колодец."]);
  addNote(state, { text: "Погреб открыт.", priority: 5, owners: [AGATA] });
  rename(agata, "Матушка Крум");
  assert.deepEqual(sceneKnowledge(scene, agata, cast), ["Агата Крум знает про погреб."]);
  assert.deepEqual(state.notes[0].owners, [AGATA]);
  assert.equal(findCharacter(reload(state).characters, AGATA).metadata.aliases[0], "Агата Крум");
  assert.equal(executeTool(state, { tool: "npc_leave", args: { npc: "Агата" } }, {}).ok, false); // неоднозначно
  assert.equal(executeTool(state, { tool: "npc_leave", args: { npc: "Агата Крум" } }, {}).ok, true); // прежнее имя узнаётся
  assert.equal(executeTool(state, { tool: "npc_leave", args: { npc: "Матушка Крум" } }, {}).ok, true);
});

test("9.3.5: слух остаётся слухом, версии не склеиваются, виден исходный ход", () => {
  const state = createState();
  const turns = [{ present: [ZIZI], turnId: "turn_0007" }, { present: [AGATA], turnId: "turn_0008" }];
  const op = (extra) => ({ id: "new", turn: 1, kind: "rumor", remove: false, owners: [ZIZI], text: "Окорок украл Бомбур.", priority: 6, ...extra });
  applyNoteOps(state, [op(), op({ turn: 2, kind: "fact", owners: [AGATA] })], { shown: new Set(), turns });
  const back = reload(state).notes;
  assert.deepEqual(back.map((n) => [n.kind, n.turnId, n.owners]), [["rumor", "turn_0007", [ZIZI]], ["fact", "turn_0008", [AGATA]]]);
  assert.match(noteLine(back[0]), /слух: Окорок/);
});

test("9.3.6: запрос ужимается до лимита, обязательное остаётся", () => {
  const many = (title, n) => `## ${title}\n${Array.from({ length: n }, (_, i) => `- строка ${i} ${"слово ".repeat(10)}`).join("\n")}`;
  const user = ["## Место\nЗал таверны", many("Что ты помнишь и знаешь", 60), many("Твои заметки (важность 1–10)", 40), many("Недавно при тебе", 30), "## Только что произошло\nХОД_ИГРОКА"].join("\n\n");
  const out = fitPrompt(user, 600);
  assert.ok(estimateTokens(out.text) <= 600 && !out.over);
  assert.match(out.text, /Зал таверны[\s\S]*ХОД_ИГРОКА/);
  assert.match(out.cut.join(), /Недавно при тебе/);
  assert.equal(fitPrompt(user, 100000).text, user);
  assert.ok(fitPrompt(user, 5).over);
});

test("9.3.7: ручной лимит переживает авторасчёт и сохранение, превышение видно", () => {
  const state = createState();
  Object.assign(state.pipeline.roles.narrator, { maxTokens: 9000, manual: true });
  distributeTokens(state, 8192);
  assert.equal(state.pipeline.roles.narrator.maxTokens, 9000);
  assert.ok(state.pipeline.roles.actor.maxTokens < 2048);
  assert.deepEqual(budgetWarnings(state), ["narrator"]);
  assert.equal(reload(state).pipeline.roles.narrator.manual, true);
});

test("9.3.9 и старые сохранения: правила мира в промпте, старые поля читаются", () => {
  const state = createState();
  state.worldRules = "Магии не существует.";
  assert.match(buildSystemPrompt(state), /World rules[\s\S]*Магии не существует/);
  const old = JSON.parse(JSON.stringify(state));
  delete old.worldRules;
  old.npcs = { [AGATA]: { present: true, memories: ["давнее"] } };
  old.notes = [{ id: "n1", text: "Факт.", priority: 5, owners: [AGATA], seq: 1, time: 0 }];
  const loaded = normalizeState(old);
  assert.deepEqual([loaded.worldRules, loaded.npcs[AGATA].memories, loaded.npcs[AGATA].longTerm, loaded.notes[0].kind], ["", ["давнее"], [], "fact"]);
});
