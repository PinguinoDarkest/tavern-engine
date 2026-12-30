import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanUrl, adaptBody } from "../api.mjs";

test("адрес API приводится к корню, негодный отбрасывается", () => {
  assert.equal(cleanUrl("127.0.0.1:1234"), "http://127.0.0.1:1234/v1");
  assert.equal(cleanUrl("https://x.ru/api/v1/chat/completions"), "https://x.ru/api/v1");
  assert.equal(cleanUrl("https://user:pass@x.ru"), "");
});

test("Claude: без температуры и меток Qwen; LM Studio: запрос как есть", () => {
  const body = Buffer.from(JSON.stringify({ temperature: 0.8, messages: [{ role: "system", content: "Ты.\n/no_think" }] }));
  assert.deepEqual(JSON.parse(adaptBody({ id: "claude" }, body)), { messages: [{ role: "system", content: "Ты." }] });
  assert.equal(adaptBody({ id: "lmstudio" }, body), body);
});

test("сервер: ключ не отдаётся, уходит провайдеру и сбрасывается при смене адреса; чужой Host отклоняется", async (t) => {
  const seen = [];
  const model = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(req.url.endsWith("/models") ? { data: [{ id: "m1" }] } : { choices: [] }));
  });
  await new Promise((r) => model.listen(0, "127.0.0.1", r));
  const dir = await mkdtemp(path.join(os.tmpdir(), "api-"));
  const port = 3000 + Math.floor(Math.random() * 3000) + 100;
  const server = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], { env: { ...process.env, PORT: port, DATA_DIR: dir } });
  t.after(async () => { server.kill(); model.close(); await rm(dir, { recursive: true, force: true }); });
  await new Promise((r) => server.stdout.once("data", r));
  const base = `http://127.0.0.1:${port}`;
  const put = (url, body, headers = {}) => fetch(base + url, { method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const url = `http://127.0.0.1:${model.address().port}/v1`;

  const view = await (await put("/api/config", { provider: "openai", url, key: "sk-secret" })).json();
  assert.ok(view.providers.find((p) => p.id === "openai").hasKey);
  assert.doesNotMatch(await (await fetch(`${base}/api/config`)).text(), /sk-secret/);
  assert.deepEqual((await (await fetch(`${base}/api/health`)).json()).models, [{ id: "m1" }]);
  await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.deepEqual(seen.at(-1), { url: "/v1/chat/completions", auth: "Bearer sk-secret" });

  const moved = await (await put("/api/config", { provider: "openai", url: "http://127.0.0.1:1/v1" })).json();
  assert.equal(moved.providers.find((p) => p.id === "openai").hasKey, false);
  assert.match(await readFile(path.join(dir, "api.json"), "utf8"), /127\.0\.0\.1:1\/v1/);

  assert.equal((await put("/api/config", { provider: "openai" }, { Origin: "http://evil.example" })).status, 403);
  assert.equal((await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" })).status, 415);
  const status = await new Promise((r) => http.get({ host: "127.0.0.1", port, path: "/api/config", headers: { Host: "evil.example" } }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(status, 403);

  assert.equal((await fetch(`${base}/api/session`)).status, 404);
  await put("/api/session", { state: { messages: [] } });
  assert.deepEqual((await (await fetch(`${base}/api/session`)).json()).state.messages, []);
});
