// GigaChat на локальных имитациях: настоящих запросов к Сберу нет.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile, mkdir, copyFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { accessToken, forgetTokens, adaptGigaChat, send, readText } from "../gigachat.mjs";

const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));
const json = (res, status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };

/** Имитация OAuth и API. state управляет ответами. */
function mock(state) {
  return http.createServer(async (req, res) => {
    const body = await readText(req);
    state.seen.push({ url: req.url, headers: req.headers, body });
    if (req.url === "/oauth") {
      const n = ++state.issued;
      return setTimeout(() => json(res, 200, { access_token: `tok${n}`, expires_at: Math.floor((Date.now() + state.ttl) / (state.ms ? 1 : 1000)) }), 30);
    }
    if (state.reject.includes(req.headers.authorization)) return json(res, 401, { message: "expired" });
    if (req.url === "/v1/models") return json(res, 200, { object: "list", data: [{ id: "model-from-api", type: "chat" }, { id: "emb", type: "embedder" }] });
    const data = JSON.parse(body);
    if (state.noSchema && data.response_format) return json(res, 422, { message: "Invalid params: response_format is not supported" });
    if (data.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      return res.end('data: {"choices":[{"delta":{"content":"При"}}]}\n\ndata: {"choices":[{"delta":{"content":"вет"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }
    json(res, 200, { choices: [{ message: { role: "assistant", content: "{\"ok\":true}" }, finish_reason: "stop" }] });
  });
}
const fresh = (extra) => ({ seen: [], issued: 0, ttl: 30 * 60_000, ms: true, reject: [], noSchema: false, ...extra });

async function oauth(t, extra) {
  const state = fresh(extra);
  const server = mock(state);
  const port = await listen(server);
  process.env.GIGACHAT_OAUTH_URL = `http://127.0.0.1:${port}/oauth`;
  forgetTokens();
  t.after(() => { delete process.env.GIGACHAT_OAUTH_URL; server.close(); });
  return state;
}

test("OAuth: заголовки, тело, один токен на параллельные вызовы и кэш", async (t) => {
  const state = await oauth(t);
  const got = await Promise.all([accessToken("a2V5"), accessToken("a2V5"), accessToken("a2V5")]);
  assert.deepEqual(got, ["tok1", "tok1", "tok1"]);
  assert.equal(await accessToken("a2V5"), "tok1");
  assert.equal(state.issued, 1);
  const [request] = state.seen;
  assert.equal(request.headers.authorization, "Basic a2V5");
  assert.match(request.headers.rquid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(request.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(request.body, "scope=GIGACHAT_API_PERS");
});

test("токен обновляется перед окончанием срока; expires_at и в секундах", async (t) => {
  for (const ms of [true, false]) {
    const state = await oauth(t, { ttl: 30_000, ms }); // меньше запаса в минуту
    await accessToken("k");
    assert.equal(await accessToken("k"), "tok2");
    assert.equal(state.issued, 2);
  }
});

test("формат запроса: своя json_schema, одно системное сообщение, температура больше нуля", () => {
  const data = adaptGigaChat({ temperature: 0, messages: [{ role: "system", content: "A" }, { role: "user", content: "u" }, { role: "system", content: "B" }], response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema: { type: "object" } } } });
  assert.deepEqual(data.response_format, { type: "json_schema", schema: { type: "object" }, strict: true });
  assert.deepEqual(data.messages.map((m) => m.role), ["system", "user"]);
  assert.equal(data.temperature, 0.001);
});

test("сервер: модели, обычный и потоковый ответ, 401 с одним повтором, отказ от схемы, ключ и токен не выходят наружу", async (t) => {
  const state = fresh();
  const upstream = mock(state);
  const port = await listen(upstream);
  const dir = await mkdtemp(path.join(os.tmpdir(), "giga-"));
  const app = 4100 + Math.floor(Math.random() * 500);
  const child = spawn("node", [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
    env: { ...process.env, PORT: String(app), DATA_DIR: dir, GIGACHAT_OAUTH_URL: `http://127.0.0.1:${port}/oauth`, GIGACHAT_API_URL: `http://127.0.0.1:${port}/v1` }
  });
  t.after(async () => { child.kill(); upstream.close(); await rm(dir, { recursive: true, force: true }); });
  await new Promise((r) => child.stdout.once("data", r));
  const url = `http://127.0.0.1:${app}`;
  const post = (body) => fetch(`${url}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const saved = await fetch(`${url}/api/config`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "gigachat", key: "U2VjcmV0S2V5" }) });
  const view = await saved.text();
  assert.ok(!view.includes("U2VjcmV0S2V5"));
  assert.ok(!(await (await fetch(`${url}/api/config`)).text()).includes("U2VjcmV0S2V5"));

  const health = await (await fetch(`${url}/api/health`)).text();
  assert.deepEqual(JSON.parse(health).models, [{ id: "model-from-api" }]);
  assert.ok(!health.includes("tok1"));

  const messages = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
  for (let i = 0; i < 6; i++) assert.equal((await post({ model: "model-from-api", messages })).status, 200);
  const streamed = await post({ model: "model-from-api", messages, stream: true });
  assert.match(streamed.headers.get("content-type"), /event-stream/);
  assert.match(await streamed.text(), /При[\s\S]*вет[\s\S]*\[DONE\]/);
  assert.equal(state.issued, 1, "весь ход — один токен");

  state.reject = ["Bearer tok1"];
  assert.equal((await post({ model: "m", messages })).status, 200);
  assert.equal(state.issued, 2);
  state.reject = ["Bearer tok2", "Bearer tok3"];
  const before = state.seen.length;
  assert.equal((await post({ model: "m", messages })).status, 401);
  assert.equal(state.seen.slice(before).filter((s) => s.url === "/v1/chat/completions").length, 2, "не больше одного повтора");

  state.reject = [];
  state.noSchema = true;
  const reply = await post({ model: "m", messages, response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema: { type: "object", properties: { ok: { type: "boolean" } } } } } });
  assert.equal(reply.status, 200);
  const sent = JSON.parse(state.seen.at(-1).body);
  assert.equal(sent.response_format, undefined);
  assert.match(sent.messages[0].content, /JSON Schema[\s\S]*"ok"/);

  const disk = await readFile(path.join(dir, "api.json"), "utf8");
  assert.ok(disk.includes("U2VjcmV0S2V5"));
  assert.ok(!/tok\d/.test(disk));
});

test("TLS: без сертификата из certs/ соединение отклоняется, с ним проходит", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tls-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.pem"), "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  } catch { await rm(dir, { recursive: true, force: true }); return t.skip("нет openssl"); }
  const server = https.createServer({ key: await readFile(path.join(dir, "k.pem")), cert: await readFile(path.join(dir, "c.pem")) }, (req, res) => res.end("ok"));
  const port = await listen(server);
  t.after(async () => { delete process.env.GIGACHAT_CERTS_DIR; server.close(); await rm(dir, { recursive: true, force: true }); });
  const certs = path.join(dir, "certs");
  await mkdir(certs);
  process.env.GIGACHAT_CERTS_DIR = certs;
  await assert.rejects(send(`https://127.0.0.1:${port}/`), /certs/);
  await copyFile(path.join(dir, "c.pem"), path.join(certs, "root.crt"));
  assert.equal(await readText(await send(`https://127.0.0.1:${port}/`)), "ok");
});
