import http from "node:http";
import os from "node:os";
import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanCard } from "./public/js/pipeline/cards.js";
import { apiStore, proxyChat, listModels } from "./api.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");
// Свои карточки NPC. DATA_DIR переопределяется только в тестах.
const DATA = process.env.DATA_DIR || path.join(__dirname, "data");
const USER_CARDS = path.join(DATA, "npcs-user.json");
const SESSION = path.join(DATA, "saves", "session.json");
// LAN=1 (start-lan.bat) открывает доступ с телефона в домашней сети по коду.
const LAN = process.env.LAN === "1";
const HOST = LAN ? "0.0.0.0" : "127.0.0.1";
const PORT = Number(process.env.PORT) || 3000;
const api = apiStore(path.join(DATA, "api.json"), process.env.LM_URL);
let accessCode = "";
const BODY_LIMIT = 10 * 1024 * 1024;

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp"
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new Error("Слишком большой запрос");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

// Принимаются только готовые PNG 512x512 (обрезку делает браузер).
function isAvatarPng(data) {
  return data.length > 33 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    data.toString("latin1", 12, 16) === "IHDR" && data.readUInt32BE(16) === 512 && data.readUInt32BE(20) === 512;
}

async function handleAvatar(req, res, pathname) {
  const match = pathname.match(/^\/api\/avatar\/(?:(player)|npc\/([a-z0-9_-]{1,64}))$/);
  if (!match) return sendJson(res, 404, { error: { message: "Неизвестный адрес аватара" } });
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return sendJson(res, 403, { error: { message: "Чужой источник запроса" } });
  const file = match[1] ? path.join(PUBLIC, "assets/avatars/player.png") : path.join(PUBLIC, "assets/avatars/npcs", `${match[2]}.png`);
  try {
    if (req.method === "DELETE") {
      await rm(file, { force: true });
    } else if (req.method === "PUT" && req.headers["content-type"] === "image/png") {
      const data = await readBody(req);
      if (!isAvatarPng(data)) return sendJson(res, 400, { error: { message: "Нужен PNG 512x512" } });
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(`${file}.tmp`, data);
      await rename(`${file}.tmp`, file);
    } else {
      return sendJson(res, 405, { error: { message: "Метод не поддерживается" } });
    }
    sendJson(res, 200, { ok: true });
  } catch (error) {
    sendJson(res, 500, { error: { message: `Не удалось сохранить файл: ${error.message}` } });
  }
}

async function handleCards(req, res) {
  try {
    if (req.method === "GET") {
      const text = await readFile(USER_CARDS, "utf8").catch((e) => { if (e.code === "ENOENT") return '{"cards":[]}'; throw e; });
      return sendJson(res, 200, JSON.parse(text));
    }
    if (req.method !== "PUT") return sendJson(res, 405, { error: { message: "Метод не поддерживается" } });
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) return sendJson(res, 403, { error: { message: "Чужой источник запроса" } });
    if (!req.headers["content-type"]?.startsWith("application/json")) return sendJson(res, 415, { error: { message: "Нужен JSON" } });
    let data;
    try { data = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: { message: "Повреждённый JSON" } }); }
    const cards = Array.isArray(data?.cards) ? data.cards.map(cleanCard) : null;
    if (!cards || cards.some((c) => !c)) return sendJson(res, 400, { error: { message: "Неверная карточка: нужны id и имя" } });
    await mkdir(path.dirname(USER_CARDS), { recursive: true });
    await writeFile(`${USER_CARDS}.tmp`, JSON.stringify({ cards }, null, 1));
    await rename(`${USER_CARDS}.tmp`, USER_CARDS);
    sendJson(res, 200, { ok: true });
  } catch (error) {
    sendJson(res, 500, { error: { message: `Ошибка файла карточек: ${error.message}` } });
  }
}

const isLocal = (req) => /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress ?? "");

/** Имя в заголовке Host: свой компьютер или адрес в локальной сети. Защита от подмены DNS. */
function hostAllowed(req) {
  const host = String(req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  if (["127.0.0.1", "localhost", "[::1]"].includes(host)) return true;
  const own = () => Object.values(os.networkInterfaces()).some((list) => list?.some((n) => n.family === "IPv4" && n.address === host));
  return LAN && (own() || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)\d/.test(host) || host === os.hostname().toLowerCase());
}

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const failures = new Map(); // адрес -> число неверных кодов

/** Устройству из сети нужен код доступа: в ссылке ?code=… один раз, дальше в cookie. */
function admit(req, res, url) {
  if (isLocal(req)) return true;
  const from = req.socket.remoteAddress;
  const cookie = req.headers.cookie?.match(/(?:^|;\s*)tavern=([a-f0-9]+)/)?.[1] ?? "";
  if (accessCode && same(cookie, accessCode)) return true;
  const given = url.searchParams.get("code") ?? "";
  if (given && (failures.get(from) ?? 0) < 10) {
    if (accessCode && same(given.toLowerCase(), accessCode)) {
      res.writeHead(302, { "Set-Cookie": `tavern=${accessCode}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`, Location: "/" });
      res.end();
      return false;
    }
    failures.set(from, (failures.get(from) ?? 0) + 1);
  }
  res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Нужен код доступа. Откройте ссылку из окна сервера на компьютере.");
  return false;
}

async function handleConfig(req, res) {
  try {
    if (req.method === "GET") return sendJson(res, 200, { ...(await api.view()), local: isLocal(req) });
    if (req.method !== "PUT") return sendJson(res, 405, { error: { message: "Метод не поддерживается" } });
    if (!isLocal(req)) return sendJson(res, 403, { error: { message: "Настройки API меняются только на самом компьютере" } });
    await api.update(JSON.parse(await readBody(req)));
    sendJson(res, 200, { ...(await api.view()), local: true });
  } catch (error) {
    sendJson(res, 400, { error: { message: error.message } });
  }
}

// Копия сессии на компьютере: чтобы продолжить игру с другого устройства.
async function handleSession(req, res) {
  try {
    if (req.method === "GET") {
      const text = await readFile(SESSION, "utf8").catch((e) => { if (e.code === "ENOENT") return null; throw e; });
      return text ? sendJson(res, 200, JSON.parse(text)) : sendJson(res, 404, { error: { message: "На компьютере ещё нет сохранённой сессии" } });
    }
    if (req.method !== "PUT") return sendJson(res, 405, { error: { message: "Метод не поддерживается" } });
    const data = JSON.parse(await readBody(req));
    if (!data?.state || !Array.isArray(data.state.messages)) return sendJson(res, 400, { error: { message: "Это не сессия" } });
    await mkdir(path.dirname(SESSION), { recursive: true });
    await writeFile(`${SESSION}.tmp`, JSON.stringify(data));
    await rename(`${SESSION}.tmp`, SESSION);
    sendJson(res, 200, { ok: true });
  } catch (error) {
    sendJson(res, 500, { error: { message: `Ошибка файла сессии: ${error.message}` } });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (!hostAllowed(req)) { res.writeHead(403); res.end("Forbidden"); return; }
  if (!admit(req, res, url)) return;
  // менять что-либо может только сама страница приложения
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) return sendJson(res, 403, { error: { message: "Чужой источник запроса" } });
    if (!url.pathname.startsWith("/api/avatar/") && !/^application\/json/.test(req.headers["content-type"] ?? "")) {
      return sendJson(res, 415, { error: { message: "Нужен JSON" } });
    }
  }

  if (url.pathname === "/api/health") {
    sendJson(res, 200, await listModels(await api.current()));
    return;
  }
  if (url.pathname === "/api/config") { await handleConfig(req, res); return; }
  if (url.pathname === "/api/session") { await handleSession(req, res); return; }

  if (url.pathname === "/api/chat" && req.method === "POST") {
    try {
      const body = await readBody(req);
      proxyChat(await api.current(), res, body, (status, message) => sendJson(res, status, { error: { message } }));
    } catch (error) {
      if (!res.headersSent) sendJson(res, 413, { error: { message: error.message } });
    }
    return;
  }

  if (url.pathname === "/api/cards") {
    await handleCards(req, res);
    return;
  }

  if (url.pathname.startsWith("/api/avatar/")) {
    await handleAvatar(req, res, url.pathname);
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400); res.end("Bad request"); return;
  }
  if (pathname === "/") pathname = "/index.html";
  const filePath = path.resolve(PUBLIC, `.${pathname}`);
  if (!filePath.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403); res.end("Forbidden"); return;
  }
  const type = mime[path.extname(filePath).toLowerCase()];
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { "Content-Type": type || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  } catch {
    // Отсутствующая картинка — не ошибка: интерфейс показывает тёмную заглушку.
    if (pathname.startsWith("/assets/") && type?.startsWith("image/")) {
      res.writeHead(204); res.end(); return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
});

const address = `http://127.0.0.1:${PORT}`;
function openBrowser() {
  if (process.env.OPEN !== "1") return;
  const command = process.platform === "win32" ? ["cmd", ["/c", "start", "", address]] : process.platform === "darwin" ? ["open", [address]] : ["xdg-open", [address]];
  execFile(...command, () => {});
}

server.on("error", (error) => {
  if (error.code !== "EADDRINUSE") throw error;
  console.log(`Порт ${PORT} занят: Tavern Engine, вероятно, уже запущен. Закройте старое окно, если нужен новый запуск.`);
  openBrowser();
  process.exitCode = 1;
});

if (LAN) {
  const config = await api.load();
  if (!config.accessCode) { config.accessCode = randomBytes(4).toString("hex"); await api.save(config); }
  accessCode = config.accessCode;
}

server.listen(PORT, HOST, () => {
  console.log(`Tavern Engine открыт: ${address}`);
  if (LAN) {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family === "IPv4" && !net.internal) console.log(`С телефона в той же сети: http://${net.address}:${PORT}/?code=${accessCode}`);
      }
    }
    console.log("Ссылку с кодом никому не передавайте. Соединение без шифрования — только для домашней сети.");
  }
  console.log("Провайдер модели выбирается на вкладке «Модель».");
  openBrowser();
});
