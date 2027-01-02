// Этап 9.7, шаг 0: жёсткий лимит запросов и учёт нагрузки.
import test from "node:test";
import assert from "node:assert/strict";
import { createState, normalizeState } from "../public/js/game-state.js";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { requestCompletion } from "../public/js/chat.js";
import { roleOf, defaults } from "./fake-roles.mjs";
import { readFile } from "node:fs/promises";

const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));

function begin(state, text) {
  const turn = startTurn(state), n = state.messages.length;
  const user = { id: `u${n}`, role: "user", content: text, blocks: [] };
  const item = { id: `a${n}`, role: "assistant", content: "", blocks: [] };
  for (const message of [user, item]) { attachMessage(turn, message); state.messages.push(message); }
  return { turn, item };
}

async function play(state, respond = {}, { text = "Привет всем." } = {}) {
  const { turn, item } = begin(state, text);
  const sent = [];
  const request = async (call) => {
    const role = roleOf(call.schema ?? { properties: {} });
    sent.push({ role, call });
    const custom = respond[role] ?? defaults[role];
    const value = await custom(call);
    return value?.raw ?? { content: JSON.stringify(value) };
  };
  await runPipeline({ state, item, turn, canon, request });
  return { item, sent };
}

test("по умолчанию 12; старая десятка по умолчанию становится 12, выбранное значение сохраняется, минимум 5", () => {
  const limit = (limits) => normalizeState({ pipeline: { limits } }).pipeline.limits.llmCalls;
  assert.equal(createState().pipeline.limits.llmCalls, 12);
  assert.equal(limit({ llmCalls: 10 }), 12);
  assert.equal(limit({ llmCalls: 10, rev: 2 }), 10);
  assert.equal(limit({ llmCalls: 7 }), 7);
  assert.equal(limit({ llmCalls: 3 }), 5);
});

test("счётчики совпадают с числом запросов; повторы формата входят в лимит", async () => {
  const state = createState();
  state.pipeline.limits.llmCalls = 5;
  const bad = () => ({ raw: { content: "не JSON" } });
  const { item, sent } = await play(state, { master: bad, actor: bad, director: bad, background: bad });
  assert.ok(sent.length <= 5);
  assert.equal(item.usage.used, sent.length);
  assert.equal(item.usage.limit, 5);
  assert.equal(Object.values(item.usage.byRole).reduce((a, b) => a + b), sent.length);
  assert.equal(sent.at(-1).role, "narrator");
  assert.ok(item.usage.refused.length);
  assert.ok(item.blocks.length);
});

test("Летописец считается отдельно и не входит в 12", async () => {
  const state = createState();
  state.pipeline.notesEvery = 1;
  let last;
  for (let i = 0; i < 6; i++) last = await play(state);
  const noted = last.sent.filter((s) => s.role === "chronicler").length;
  assert.equal(noted, 1);
  assert.equal(last.item.usage.outside, 1);
  assert.equal(last.item.usage.used, last.sent.length - 1);
});

test("повтор без схемы расходует лимит и не повторяется в том же ходу", async () => {
  const state = createState();
  let rejected = 0;
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(Boolean(body.response_format));
    if (body.response_format) { rejected++; return new Response("response_format is not supported", { status: 400 }); }
    return new Response(JSON.stringify({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }] }), { headers: { "content-type": "application/json" } });
  };
  const { turn, item } = begin(state, "Привет.");
  await assert.rejects(runPipeline({ state, item, turn, canon, request: (call) => requestCompletion({ ...call, stream: false, fetchImpl }) }));
  assert.equal(rejected, 1);
  assert.equal(item.usage.used, calls.length);
  assert.equal(item.stages[0].requests, 2);
});

test("при запрете повтора запрос без схемы не отправляется", async () => {
  let n = 0;
  const fetchImpl = async () => { n++; return new Response("json_schema unsupported", { status: 400 }); };
  await assert.rejects(requestCompletion({ messages: [], schema: {}, fetchImpl, mayRetry: () => false }));
  assert.equal(n, 1);
});
