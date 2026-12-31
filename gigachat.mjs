// Прямой GigaChat API: OAuth по Authorization Key, токен только в памяти, сертификаты НУЦ Минцифры из certs/.

import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { randomUUID, X509Certificate } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SCOPE = "GIGACHAT_API_PERS";
const LIFETIME = 30 * 60_000;
const MARGIN = 60_000; // новый токен берётся за минуту до конца старого
const CERT_ERRORS = ["SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_GET_ISSUER_CERT"];

// Переменные окружения нужны тестам с локальными имитациями.
export const oauthUrl = () => process.env.GIGACHAT_OAUTH_URL || "https://ngw.devices.sberbank.ru:9443/api/v2/oauth";

/** Стандартные корневые сертификаты плюс файлы из certs/. Без файлов — поведение Node по умолчанию. */
function trusted() {
  const dir = process.env.GIGACHAT_CERTS_DIR || path.join(ROOT, "certs");
  let names = [];
  try { names = readdirSync(dir).filter((n) => /\.(crt|pem|cer)$/i.test(n)); } catch { return undefined; }
  const own = [];
  for (const name of names) {
    try {
      const data = readFileSync(path.join(dir, name));
      own.push(data.includes("-----BEGIN") ? data.toString("utf8") : new X509Certificate(data).toString());
    } catch (error) { console.error(`Сертификат certs/${name} не прочитан: ${error.message}`); }
  }
  if (!own.length) return undefined;
  const extra = process.env.NODE_EXTRA_CA_CERTS; // опция ca заменяет список Node, поэтому добавляем и его
  if (extra) try { own.push(readFileSync(extra, "utf8")); } catch { /* Node уже предупредил */ }
  return [...tls.rootCertificates, ...own];
}

/** Запрос с нашими сертификатами; возвращает поток ответа. Проверка TLS не отключается. */
export function send(address, { method = "GET", headers = {}, body, signal } = {}) {
  const url = new URL(address);
  return new Promise((resolve, reject) => {
    const options = { method, headers: body ? { ...headers, "Content-Length": Buffer.byteLength(body) } : headers, signal };
    if (url.protocol === "https:") options.ca = trusted();
    const req = (url.protocol === "https:" ? https : http).request(url, options, resolve);
    req.on("error", (error) => {
      if (CERT_ERRORS.includes(error.code)) error.message = "нет доверия сертификату сервера. Положите сертификаты НУЦ Минцифры в папку certs/ и перезапустите сервер (см. certs/README.txt)";
      reject(error);
    });
    req.end(body);
  });
}

export async function readText(reply) {
  const chunks = [];
  for await (const chunk of reply) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const tokens = new Map(); // Authorization Key -> { token, expires } | { pending }

async function authorize(key) {
  const reply = await send(oauthUrl(), {
    method: "POST",
    headers: { Authorization: `Basic ${key.replace(/^Basic\s+/i, "")}`, RqUID: randomUUID(), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: `scope=${SCOPE}`,
    signal: AbortSignal.timeout(15000)
  });
  const text = await readText(reply);
  let data = {};
  try { data = JSON.parse(text); } catch { /* не JSON */ }
  if (reply.statusCode !== 200 || typeof data.access_token !== "string") {
    throw new Error(`авторизация GigaChat не удалась (${reply.statusCode}${data.message ? `: ${String(data.message).slice(0, 200)}` : ""}). Проверьте Authorization Key`);
  }
  // expires_at приходит в секундах или миллисекундах
  const stamp = Number(data.expires_at);
  const expires = stamp > 0 ? (stamp < 1e12 ? stamp * 1000 : stamp) : Date.now() + LIFETIME;
  return { token: data.access_token, expires };
}

/** Один запрос авторизации на всех: параллельные вызовы ждут его же. stale — токен, получивший 401. */
export async function accessToken(key, stale) {
  const entry = tokens.get(key);
  if (entry?.pending) return entry.pending;
  if (entry && entry.token !== stale && entry.expires - MARGIN > Date.now()) return entry.token;
  const pending = authorize(key).then(
    (fresh) => { tokens.set(key, fresh); return fresh.token; },
    (error) => { tokens.delete(key); throw error; }
  );
  tokens.set(key, { pending });
  return pending;
}

export const forgetTokens = () => tokens.clear();

/** Запрос к API с токеном; на 401 — новый токен и ровно один повтор. */
export async function authorized(api, address, options = {}) {
  const attempt = async (token) => send(address, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } });
  const token = await accessToken(api.key);
  const reply = await attempt(token);
  if (reply.statusCode !== 401) return reply;
  reply.resume();
  return attempt(await accessToken(api.key, token));
}

/** Формат запроса GigaChat: своя запись json_schema, одно системное сообщение первым, температура больше нуля. */
export function adaptGigaChat(data) {
  const system = (data.messages ?? []).filter((m) => m.role === "system").map((m) => m.content);
  if (system.length) data.messages = [{ role: "system", content: system.join("\n\n") }, ...data.messages.filter((m) => m.role !== "system")];
  if (typeof data.temperature === "number" && data.temperature <= 0) data.temperature = 0.001;
  const wrapped = data.response_format?.json_schema;
  if (wrapped) data.response_format = { type: "json_schema", schema: wrapped.schema, strict: true };
  return data;
}

/** Схему не приняли: описываем её словами в системном сообщении, чтобы роли отвечали в том же формате. */
export function schemaAsText(data) {
  const { response_format: format, ...rest } = data;
  const note = `\n\nОтветь только одним JSON-объектом по этой JSON Schema, без пояснений:\n${JSON.stringify(format.schema)}`;
  const [first, ...others] = rest.messages ?? [];
  rest.messages = first?.role === "system" ? [{ ...first, content: first.content + note }, ...others] : [{ role: "system", content: note.trim() }, ...(rest.messages ?? [])];
  return rest;
}

export async function proxyGigaChat(api, res, data, sendError) {
  const abort = new AbortController();
  res.on("close", () => { if (!res.writableFinished) abort.abort(); });
  const post = (payload) => authorized(api, `${api.url}/chat/completions`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(payload), signal: abort.signal
  });
  try {
    let reply = await post(data);
    // какими словами модель отвергает схему, не описано: при 400/422 один раз пробуем передать схему текстом
    if (data.response_format && (reply.statusCode === 400 || reply.statusCode === 422)) {
      reply.resume();
      reply = await post(schemaAsText(data));
    }
    res.writeHead(reply.statusCode, { "Content-Type": reply.headers["content-type"] || "application/json", "Cache-Control": "no-cache" });
    reply.on("error", () => res.destroy());
    reply.on("aborted", () => res.destroy());
    reply.pipe(res);
  } catch (error) {
    if (abort.signal.aborted) return;
    if (res.headersSent) return res.destroy();
    sendError(502, `Ошибка связи с ${api.title}: ${error.message || error.code}`);
  }
}

export async function gigaModels(api) {
  const reply = await authorized(api, `${api.url}/models`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  let data = {};
  try { data = JSON.parse(await readText(reply)); } catch { /* не JSON */ }
  if (reply.statusCode !== 200) throw new Error(`GigaChat вернул ошибку ${reply.statusCode}${data.message ? `: ${String(data.message).slice(0, 200)}` : ""}`);
  // модели эмбеддингов и проверки текста для игры не годятся
  return (data.data ?? []).filter((m) => typeof m?.id === "string" && (!m.type || m.type === "chat")).map((m) => ({ id: m.id }));
}
