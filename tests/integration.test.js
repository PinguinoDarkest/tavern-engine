// Настоящий server.mjs + имитация LM Studio + модули chat.js и tool-handler.js.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createMock } from "./mock-lmstudio.mjs";
import { requestCompletion } from "../public/js/chat.js";
import { runTurn } from "../public/js/tool-handler.js";
import { createState } from "../public/js/game-state.js";

const PORT = 3917;
const base = `http://127.0.0.1:${PORT}`;
const mock = createMock();
let app;

before(async () => {
  await new Promise((r) => mock.server.listen(0, "127.0.0.1", r));
  app = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
    env: { ...process.env, PORT, LM_URL: `http://127.0.0.1:${mock.server.address().port}` }
  });
  await new Promise((r) => app.stdout.once("data", r));
});
after(() => { app.kill(); mock.server.closeAllConnections(); mock.server.close(); });

const fetchImpl = (url, options) => fetch(base + url, options);
async function turn(text, { state = createState(), stream = true, signal, onUpdate, dice } = {}) {
  state.messages.push({ role: "user", content: text });
  const item = { role: "assistant", content: "" };
  state.messages.push(item);
  let error;
  try {
    await runTurn({
      state, item, toolOptions: dice ? { rng: () => dice } : undefined,
      request: (messages, update) => requestCompletion({
        messages, model: "mock-model", stream, signal, fetchImpl,
        onUpdate: (v) => { update(v); onUpdate?.(v); }
      })
    });
  } catch (e) { error = e; }
  return { state, item, error };
}

test("список моделей", async () => {
  const data = await (await fetch(`${base}/api/health`)).json();
  assert.deepEqual([data.ok, data.models[0].id], [true, "mock-model"]);
});

test("потоковый ответ: CRLF, последний фрагмент, JSON в тексте", async () => {
  const { item, error } = await turn("привет");
  assert.equal(error, undefined);
  assert.equal(item.content, 'Обычный ответ: {"a": 1}');
});

test("ответ без потока", async () => {
  assert.equal((await turn("привет", { stream: false })).item.content, "Ответ без потока.");
});

test("reasoning и reasoning_content", async () => {
  const { item } = await turn("сценарий:reasoning");
  assert.deepEqual([item.content, item.reasoning], ["Готовый ответ.", "Думаю. Ещё думаю."]);
});

for (const [name, pattern] of [["пустой", /пустой ответ/], ["формат", /неожиданном формате/], ["ошибка", /400: model not loaded/], ["обрыв", /оборвал/]]) {
  test(`сбой: ${name}`, async () => {
    const { item, error } = await turn(`сценарий:${name}`);
    assert.match(error.message, pattern);
    if (name === "формат") assert.match(error.diagnostic, /странный/);
    if (name === "обрыв") assert.equal(item.content, "Начало фра");
  });
}

test("цикл: проверка силы, результат возвращается модели", async () => {
  const seen = [];
  const { state, item, error } = await turn("сценарий:дверь", { dice: 12, onUpdate: (v) => seen.push(v) });
  assert.equal(error, undefined);
  assert.equal(item.content, "Гильдан пытается выбить дверь. Сделаем проверку силы.\n\nДверь поддаётся с треском.");
  assert.deepEqual([state.journal[0].result.total, state.journal[0].result.success], [15, true]);
  assert.equal(item.notices.length, 1); // выдуманное «Успех!» отброшено
  const sent = mock.log.requests.at(-1).messages;
  assert.match(sent.at(-1).content, /"tool_result"/);
  assert.deepEqual(sent.map((m) => m.role), ["system", "user", "assistant", "user"]);
});

test("цикл: урон меняет здоровье, следующий ход помнит результат", async () => {
  const first = await turn("сценарий:урон");
  assert.equal(first.state.game.entities[0].hp, 15);
  await turn("привет", { state: first.state });
  const sent = mock.log.requests.at(-1).messages;
  assert.ok(sent.some((m) => m.content.includes('"hp":15')));
  assert.match(sent[0].content, /Гильдан: 15\/20 HP/);
});

test("лимит: бесконечные вызовы останавливаются на пяти", async () => {
  const count = mock.log.requests.length;
  const { state, item, error } = await turn("сценарий:вечный");
  assert.equal(item.blocks.filter((b) => b.type === "tool_result").length, 5);
  assert.equal(state.journal.length, 0); // неудачный ход не применяется
  assert.equal(mock.log.requests.length - count, 6);
  assert.match(item.notices.join(), /исчерпания лимита/);
  assert.match(error.message, /Лимит/);
});

test("инструменты выключены: команда не выполняется", async () => {
  const state = createState();
  state.toolSettings.enabled = false;
  await turn("сценарий:урон", { state });
  assert.equal(state.game.entities[0].hp, 20);
});

test("остановка генерации доходит до LM Studio", async () => {
  const controller = new AbortController();
  const { item, error } = await turn("сценарий:долгий", { signal: controller.signal, onUpdate: () => controller.abort() });
  assert.equal(error.name, "AbortError");
  assert.equal(item.content, "Долгий рассказ начинается");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(mock.log.aborted, 1);
});

test("сервер: заглушка картинки, выход из папки, кривой URL", async () => {
  assert.equal((await fetch(`${base}/assets/locations/nope.jpg`)).status, 204);
  assert.equal((await fetch(`${base}/..%2fserver.mjs`)).status, 403);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  assert.equal((await fetch(`${base}/`)).status, 200);
});

test("аватар: только PNG 512x512, сохранение и удаление", async () => {
  const { readFile, access, rm } = await import("node:fs/promises");
  const dir = new URL("../public/assets/avatars/", import.meta.url);
  const png = await readFile(new URL("npc-placeholder.png", dir));
  const file = new URL("npcs/test_upload_tmp.png", dir);
  const url = `${base}/api/avatar/npc/test_upload_tmp`;
  const put = (body, headers = { "Content-Type": "image/png" }, target = url) => fetch(target, { method: "PUT", body, headers });
  try {
    assert.equal((await put(png)).status, 200);
    assert.deepEqual(await readFile(file), png);
    const small = Buffer.from(png); small.writeUInt32BE(64, 16);
    assert.equal((await put(small)).status, 400);
    assert.equal((await put(Buffer.from("<html>"))).status, 400);
    assert.equal((await put(png, { "Content-Type": "text/plain" })).status, 405);
    assert.equal((await put(png, { "Content-Type": "image/png", Origin: "http://evil.example" })).status, 403);
    assert.equal((await put(png, undefined, `${base}/api/avatar/npc/..%2f..%2fx`)).status, 404);
    assert.equal((await put(png, undefined, `${base}/api/avatar/master`)).status, 404);
    assert.equal((await fetch(url, { method: "DELETE" })).status, 200);
    await assert.rejects(access(file));
    assert.equal((await fetch(`${base}/assets/avatars/npcs/test_upload_tmp.png`)).status, 204);
  } finally { await rm(file, { force: true }); }
});

test("команда в примере кода не выполняется", async () => {
  const { state, item } = await turn("сценарий:пример");
  assert.equal(state.game.entities[0].hp, 20);
  assert.equal(state.journal.length, 0);
  assert.match(item.notices.join(), /не выполнено/);
});
