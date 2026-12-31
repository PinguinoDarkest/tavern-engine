import test from "node:test";
import assert from "node:assert/strict";
import { createState } from "../public/js/game-state.js";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { presentNpcs, npcState } from "../public/js/pipeline/world.js";
import { executeTool, buildApiMessages } from "../public/js/tool-handler.js";
import { distributeTokens, fitHistory, estimateTokens } from "../public/js/budget.js";
import { mergeCards } from "../public/js/pipeline/cards.js";
import { readFile } from "node:fs/promises";
import { roleOf, defaults } from "./fake-roles.mjs";

const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));

const here = (state) => presentNpcs(state).map((c) => c.id);

async function play(text, overrides, state = createState()) {
  Object.assign(state.pipeline, { chronicler: false, background: false });
  const turn = startTurn(state);
  const user = { id: "u", role: "user", content: text, blocks: [] };
  const item = { id: "a", role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user);
  attachMessage(turn, item); state.messages.push(item);
  const calls = [];
  await runPipeline({ state, item, turn, canon, request: async (call) => {
    const role = roleOf(call.schema);
    calls.push({ role, user: call.messages[1].content });
    return { content: JSON.stringify((overrides[role] ?? defaults[role])(call)) };
  } });
  return { state, item, calls };
}

test("NPC может сам уйти из зала", async () => {
  const state = createState();
  state.pipeline.master = false;
  await play("Агата, иди отсюда.", {
    interpreter: () => ({ ...defaults.interpreter(), kind: "speech", target_id: "agata_krum" }),
    actor: () => ({ ...defaults.actor(), action: "Уходит на кухню.", leaves_room: true })
  }, state);
  assert.deepEqual(here(state), ["zizi_shmyg"]);
});

test("мастер вводит и уводит, ведёт описание происходящего", async () => {
  const state = createState();
  state.pipeline.master = true;
  const first = await play("Что-то тихо тут.", {
    master: () => ({ ...defaults.master(), scene: "Агата ушла, в зале пусто.", leave: [{ npc_id: "agata_krum", how: "Агата уходит." }], enter: [{ npc_id: "leya", how: "Входит Лея." }] })
  }, state);
  assert.ok(here(state).includes("leya"));
  assert.ok(!here(state).includes("agata_krum"));
  assert.equal(state.current, "Агата ушла, в зале пусто.");
  const second = await play("Осматриваюсь.", {}, state);
  assert.match(second.calls[0].user, /Сейчас происходит: Агата ушла/);
  assert.ok(first.calls.length);
});

test("глубина цепочки ответов ограничена отдельно от первичных реакций", async () => {
  for (const depth of [0, 1, 3]) {
    const state = createState();
    state.pipeline.master = false;
    state.pipeline.limits.replyDepth = depth;
    const { calls } = await play("Агата, привет.", {
      interpreter: () => ({ ...defaults.interpreter(), kind: "speech", target_id: "agata_krum" }),
      actor: (call) => ({ ...defaults.actor(), wants_reply_from: call.schema.properties.wants_reply_from.enum[1] })
    }, state);
    assert.equal(calls.filter((c) => c.role === "actor").length, 1 + depth);
  }
});

test("моно-режим: инструменты вывода и ухода NPC", () => {
  const state = createState();
  const findCard = (key) => (key === "лея" ? { id: "leya", name: "Лея", color: null } : null);
  assert.equal(executeTool(state, { tool: "npc_enter", args: { npc: "Лея" } }, { findCard }).ok, true);
  assert.ok(here(state).includes("leya"));
  assert.equal(executeTool(state, { tool: "npc_leave", args: { npc: "Агата" } }, {}).ok, true);
  assert.equal(npcState(state, "agata_krum").present, false);
  assert.equal(executeTool(state, { tool: "npc_enter", args: { npc: "Никто" } }, { findCard }).ok, false);
});

test("контекст модели: токены распределяются, старая история отбрасывается", () => {
  const state = createState();
  distributeTokens(state, 16384);
  for (const role of Object.values(state.pipeline.roles)) assert.ok(role.maxTokens >= 384 && role.maxTokens <= 4096, String(role.maxTokens));
  assert.equal(state.maxTokens, 2048);
  state.systemPrompt = "";
  for (let i = 0; i < 60; i++) state.messages.push({ role: i % 2 ? "assistant" : "user", content: "слово ".repeat(400), blocks: [] });
  const sent = buildApiMessages(state);
  assert.ok(sent.length < 30);
  assert.equal(sent[0].role, "system");
  assert.equal(sent[1].role, "user");
  assert.ok(sent.reduce((n, m) => n + estimateTokens(m.content), 0) < 16384);
  const short = [{ role: "system", content: "x" }, { role: "user", content: "y" }];
  assert.deepEqual(fitHistory(short, 0, 100), short);
});

test("старая своя карточка получает пол из таблицы", () => {
  const [card] = mergeCards([{ id: "a", name: "А", gender: "женский" }], [{ id: "a", name: "А2" }]);
  assert.deepEqual([card.name, card.gender], ["А2", "женский"]);
});
