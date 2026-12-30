import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanCard, mergeCards } from "../public/js/pipeline/cards.js";

test("карточки: чистка полей и наложение своих правок на таблицу", () => {
  assert.equal(cleanCard({ id: "Плохой id", name: "x" }), null);
  assert.equal(cleanCard({ id: "a", name: " " }), null);
  assert.deepEqual(cleanCard({ id: "a", name: " Ада ", color: "red", junk: "1" }), { id: "a", color: null, name: "Ада" });
  const merged = mergeCards([{ id: "a", name: "Старое" }, { id: "b", name: "Б" }], [{ id: "a", name: "Новое" }, { id: "c", name: "В" }]);
  assert.deepEqual(merged.map((c) => c.name), ["Новое", "Б", "В"]);
});

test("карточки: сервер сохраняет свои правки в файл и отклоняет чужие и негодные запросы", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "te-cards-"));
  const port = 3000 + Math.floor(Math.random() * 2000) + 100;
  const server = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], { env: { ...process.env, PORT: port, DATA_DIR: dir } });
  t.after(async () => { server.kill(); await rm(dir, { recursive: true, force: true }); });
  await new Promise((resolve) => server.stdout.once("data", resolve));
  const url = `http://127.0.0.1:${port}/api/cards`;
  const put = (body, headers = {}) => fetch(url, { method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body });

  assert.deepEqual(await (await fetch(url)).json(), { cards: [] });
  assert.equal((await put(JSON.stringify({ cards: [{ id: "ada", name: "Ада", age: "30" }] }))).status, 200);
  assert.equal((await (await fetch(url)).json()).cards[0].age, "30");
  assert.equal((await put('{"cards":[{"id":"x"}]}')).status, 400);
  assert.equal((await put("не json")).status, 400);
  assert.equal((await put('{"cards":[]}', { Origin: "http://evil.example" })).status, 403);
  assert.equal((await (await fetch(url)).json()).cards.length, 1);
});
