// Подключение к модели: провайдер, адрес и ключ. Ключ живёт только в data/api.json на этом компьютере
// и браузеру не отдаётся.

import http from "node:http";
import https from "node:https";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { adaptGigaChat, proxyGigaChat, gigaModels } from "./gigachat.mjs";

export const PROVIDERS = {
  lmstudio: { title: "LM Studio", url: "http://127.0.0.1:1234/v1", editable: true },
  openrouter: { title: "OpenRouter", url: "https://openrouter.ai/api/v1", needsKey: true },
  openai: { title: "Другой OpenAI-совместимый", url: "", editable: true },
  gemini: { title: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", needsKey: true },
  claude: { title: "Claude (Anthropic)", url: "https://api.anthropic.com/v1", needsKey: true },
  gigachat: { title: "GigaChat", url: "https://api.giga.chat/v1", needsKey: true }
};

/** "http://host:1234" и "…/v1/chat/completions" приводятся к корню API. Пустая строка — адрес негоден. */
export function cleanUrl(value) {
  let text = String(value ?? "").trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  if (!text) return "";
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  try {
    const url = new URL(text);
    if (url.username || url.password || url.search || url.hash) return "";
    return url.pathname === "/" ? `${url.origin}/v1` : `${url.origin}${url.pathname}`;
  } catch { return ""; }
}

export function apiStore(file, envUrl) {
  const defaults = () => ({ provider: "lmstudio", urls: {}, keys: {}, accessCode: "" });
  async function load() {
    try { return { ...defaults(), ...JSON.parse(await readFile(file, "utf8")) }; }
    catch (error) {
      if (error.code !== "ENOENT") console.error(`Файл настроек API повреждён: ${error.message}`);
      return defaults();
    }
  }
  async function save(config) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(config, null, 1), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }
  const urlOf = (config, id) => (PROVIDERS[id].editable && config.urls[id])
    || (id === "lmstudio" && envUrl ? cleanUrl(envUrl) : "")
    || (id === "gigachat" && process.env.GIGACHAT_API_URL) || PROVIDERS[id].url; // переменная — для тестов
  return {
    load,
    save,
    async current() {
      const config = await load();
      const id = PROVIDERS[config.provider] ? config.provider : "lmstudio";
      return { id, ...PROVIDERS[id], url: urlOf(config, id), key: config.keys[id] ?? "" };
    },
    /** То, что можно показать в браузере: без самих ключей. */
    async view() {
      const config = await load();
      return {
        provider: PROVIDERS[config.provider] ? config.provider : "lmstudio",
        providers: Object.entries(PROVIDERS).map(([id, p]) => ({
          id, title: p.title, url: urlOf(config, id), editable: Boolean(p.editable), needsKey: Boolean(p.needsKey), hasKey: Boolean(config.keys[id])
        }))
      };
    },
    /** key: строка — записать, "" или отсутствует — оставить, clearKey — удалить. */
    async update({ provider, url, key, clearKey }) {
      if (!PROVIDERS[provider]) throw new Error("Неизвестный провайдер");
      const config = await load();
      config.provider = provider;
      if (PROVIDERS[provider].editable && typeof url === "string") {
        const next = cleanUrl(url);
        if (url.trim() && !next) throw new Error("Неверный адрес API");
        // другой адрес — старый ключ на него не отправляется
        if (next !== urlOf(config, provider)) delete config.keys[provider];
        if (next) config.urls[provider] = next; else delete config.urls[provider];
      }
      if (clearKey) delete config.keys[provider];
      else if (typeof key === "string" && key.trim()) {
        if (!/^[\x21-\x7e]{1,500}$/.test(key.trim())) throw new Error("Ключ содержит недопустимые символы");
        config.keys[provider] = key.trim();
      }
      await save(config);
    }
  };
}

function headers(api, extra = {}) {
  const out = { ...extra };
  if (api.key) out.Authorization = `Bearer ${api.key}`;
  if (api.id === "openrouter") out["X-Title"] = "Tavern Engine";
  return out;
}

const transport = (url) => (url.protocol === "https:" ? https : http);

/** Правит запрос под особенности провайдера. */
export function adaptBody(api, body) {
  if (api.id === "lmstudio" || api.id === "openai") return body;
  let data;
  try { data = JSON.parse(body); } catch { return body; }
  // метки Qwen облачным моделям не нужны
  for (const m of data.messages ?? []) if (m.role === "system" && typeof m.content === "string") m.content = m.content.replace(/\n\/(no_)?think$/, "");
  // новые модели Claude отвечают ошибкой на температуру ниже 1 — не передаём
  if (api.id === "claude") delete data.temperature;
  if (api.id === "gigachat") adaptGigaChat(data);
  return Buffer.from(JSON.stringify(data));
}

/** При отключении браузера (кнопка «Остановить») запрос к модели обрывается. */
export function proxyChat(api, res, body, sendError) {
  if (!api.url) return sendError(400, "Не задан адрес API (вкладка «Модель»)");
  if (api.needsKey && !api.key) return sendError(400, `Не задан ключ API для ${api.title} (вкладка «Модель»)`);
  const url = new URL(`${api.url}/chat/completions`);
  const data = adaptBody(api, body);
  if (api.id === "gigachat") {
    let parsed;
    try { parsed = JSON.parse(data); } catch { return sendError(400, "Повреждённый JSON"); }
    return proxyGigaChat(api, res, parsed, sendError);
  }
  // http.request вместо fetch: у fetch есть 5-минутный таймаут, а локальная модель может думать дольше.
  const upstream = transport(url).request(url, {
    method: "POST",
    headers: headers(api, { "Content-Type": "application/json", "Content-Length": data.length })
  }, (reply) => {
    res.writeHead(reply.statusCode, {
      "Content-Type": reply.headers["content-type"] || "application/json",
      "Cache-Control": "no-cache"
    });
    reply.on("error", () => res.destroy());
    reply.on("aborted", () => res.destroy()); // обрыв должен быть виден клиенту
    reply.pipe(res);
  });
  upstream.on("error", (error) => {
    if (res.headersSent) return res.destroy();
    sendError(502, `Ошибка связи с ${api.title}: ${error.message || error.code}`);
  });
  res.on("close", () => { if (!res.writableFinished) upstream.destroy(); });
  upstream.end(data);
}

export async function listModels(api) {
  const fail = (error) => ({ ok: false, provider: api.id, title: api.title, models: [], error });
  if (!api.url) return fail("Не задан адрес API");
  if (api.needsKey && !api.key) return fail(`Не задан ключ API для ${api.title}`);
  try {
    if (api.id === "gigachat") return { ok: true, provider: api.id, title: api.title, models: await gigaModels(api), error: null };
    const auth = api.id === "claude" ? { "x-api-key": api.key, "anthropic-version": "2023-06-01" } : headers(api);
    const response = await fetch(`${api.url}/models${api.id === "claude" ? "?limit=100" : ""}`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return fail(`${api.title} вернул ошибку ${response.status}${data.error?.message ? `: ${data.error.message.slice(0, 200)}` : ""}`);
    const models = (data.data ?? []).filter((m) => typeof m?.id === "string").map((m) => ({ id: m.id.replace(/^models\//, "") }));
    return { ok: true, provider: api.id, title: api.title, models, error: null };
  } catch (error) {
    return fail(`Не удалось подключиться к ${api.title} (${api.url}): ${error.cause?.code ?? error.message}`);
  }
}
