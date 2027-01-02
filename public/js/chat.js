// Общение с моделью: запрос, разбор SSE и обычных JSON-ответов, ошибки.

export class ChatError extends Error {
  constructor(message, { diagnostic = null, partial = null, interrupted = false } = {}) {
    super(message);
    this.interrupted = interrupted;
    this.name = "ChatError";
    this.diagnostic = diagnostic;
    this.partial = partial;
  }
}

const RAW_LIMIT = 4000;

/** Инкрементальный разбор SSE. Строки разделяются "\n", "\r\n" или "\r". */
export function createSseParser(onEvent) {
  let buffer = "";
  let data = [];
  let event = "message";

  function dispatch() {
    if (data.length) onEvent({ event, data: data.join("\n") });
    data = [];
    event = "message";
  }
  function line(text) {
    if (text === "") return dispatch();
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") {
      // Некоторые серверы не ставят пустую строку между событиями.
      if (data.length && isComplete(data.join("\n"))) dispatch();
      data.push(value);
    } else if (field === "event") event = value;
  }
  return {
    push(chunk) {
      buffer += chunk;
      // "\r" в самом конце может быть половиной "\r\n" — ждём следующий кусок.
      const held = buffer.endsWith("\r") ? "\r" : "";
      const lines = (held ? buffer.slice(0, -1) : buffer).split(/\r\n|\n|\r/);
      buffer = lines.pop() + held;
      lines.forEach(line);
    },
    end() {
      if (buffer) line(buffer.replace(/\r$/, ""));
      buffer = "";
      dispatch();
    }
  };
}

function isComplete(text) {
  if (text === "[DONE]") return true;
  try { JSON.parse(text); return true; } catch { return false; }
}

/** Отделяет <think>…</think>, если модель присылает рассуждения внутри текста. */
export function splitThink(text) {
  let reasoning = "";
  let content = text;
  const open = content.match(/^\s*<think>/);
  const close = content.indexOf("</think>");
  if (open) {
    if (close === -1) return { content: "", reasoning: content.slice(open[0].length) };
    reasoning = content.slice(open[0].length, close);
    content = content.slice(close + 8).replace(/^\s+/, "");
  } else if (close !== -1 && !content.slice(0, close).includes("<think>")) {
    // открывающий тег был частью шаблона промпта
    reasoning = content.slice(0, close);
    content = content.slice(close + 8).replace(/^\s+/, "");
  } else if ("<think>".startsWith(content.trim()) && content.trim()) {
    content = "";
  }
  return { content, reasoning };
}

function errorText(error) {
  return typeof error === "string" ? error : error?.message ?? JSON.stringify(error);
}

function createAccumulator() {
  const acc = { content: "", reasoning: "", finishReason: null, toolCalls: [], recognized: false, usage: null };

  acc.add = (data) => {
    if (data?.error) throw new ChatError(`Модель вернула ошибку: ${errorText(data.error)}`);
    if (data?.usage) acc.usage = data.usage;
    if (!Array.isArray(data?.choices)) return false;
    if (data.choices.length === 0) return Boolean(data.usage); // служебный кадр со статистикой
    const choice = data.choices[0];
    const part = choice?.delta ?? choice?.message;
    if (choice?.finish_reason) { acc.finishReason = choice.finish_reason; acc.recognized = true; }
    if (!part || typeof part !== "object") return Boolean(choice?.finish_reason);
    let known = Object.keys(part).length === 0 || "role" in part;
    if (typeof part.content === "string") { acc.content += part.content; known = true; }
    const thought = part.reasoning_content ?? part.reasoning;
    if (typeof thought === "string") { acc.reasoning += thought; known = true; }
    for (const [i, call] of (part.tool_calls ?? []).entries()) {
      const slot = (acc.toolCalls[call.index ?? i] ??= { name: "", arguments: "" });
      slot.name += call.function?.name ?? "";
      slot.arguments += call.function?.arguments ?? "";
      known = true;
    }
    return known || Boolean(choice.finish_reason);
  };

  acc.view = () => {
    const split = splitThink(acc.content);
    return { content: split.content, reasoning: acc.reasoning + split.reasoning };
  };
  return acc;
}

/**
 * Один запрос к модели.
 * Возвращает { content, reasoning, finishReason, toolCalls }.
 * Пустой ответ, обрыв и непонятный формат — это ChatError.
 */
export async function requestCompletion({
  messages, model, temperature, maxTokens, stream = true, signal, onUpdate = () => {},
  schema = null, fetchImpl = (...args) => fetch(...args), mayRetry = () => true
}) {
  const format = schema ? { response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema } } } : {};
  let response;
  try {
    response = await fetchImpl("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens, stream, ...format }),
      signal
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ChatError("Нет связи с сервером Tavern Engine. Проверьте, что start.bat запущен.");
  }

  if (!response.ok) {
    const detail = await response.text();
    // Сервер или модель без structured output: тот же запрос без схемы, формат проверит движок.
    if (schema && response.status === 400 && /response_format|json_schema|schema|grammar|structured/i.test(detail) && mayRetry()) {
      const reply = await requestCompletion({ messages, model, temperature, maxTokens, stream, signal, onUpdate, fetchImpl });
      return { ...reply, schemaDropped: true };
    }
    let text = detail;
    try { text = errorText(JSON.parse(detail).error) ?? detail; } catch { /* не JSON */ }
    throw new ChatError(`Ошибка модели ${response.status}: ${text.slice(0, 500)}`);
  }

  const acc = createAccumulator();
  const unknown = [];
  let raw = "";
  let done = false;
  let isSse = (response.headers.get("content-type") ?? "").includes("text/event-stream");

  const parser = createSseParser(({ event, data }) => {
    if (data === "[DONE]") { done = true; return; }
    let parsed;
    try { parsed = JSON.parse(data); } catch {
      if (event === "error") throw new ChatError(`Модель вернула ошибку: ${data.slice(0, 500)}`);
      unknown.push(data);
      return;
    }
    if (event === "error") throw new ChatError(`Модель вернула ошибку: ${errorText(parsed.error ?? parsed)}`);
    if (acc.add(parsed)) acc.recognized = true;
    else unknown.push(data);
  });

  try {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const feed = (text) => {
      if (!text) return;
      if (raw.length < RAW_LIMIT) raw += text.slice(0, RAW_LIMIT - raw.length);
      if (!isSse && /^\s*(data|event):/.test(raw)) isSse = true;
      if (isSse) { parser.push(text); onUpdate(acc.view()); }
    };
    let whole = "";
    while (true) {
      const { value, done: finished } = await reader.read();
      const text = finished ? decoder.decode() : decoder.decode(value, { stream: true });
      whole += text;
      feed(text);
      if (finished || done) break;
    }
    if (isSse) parser.end();
    else {
      let parsed;
      try { parsed = JSON.parse(whole); } catch { parsed = null; }
      if (parsed && acc.add(parsed)) { acc.recognized = true; done = true; }
      else if (whole.trim()) unknown.push(whole);
      else done = true;
    }
  } catch (error) {
    if (error.name === "AbortError") { error.partial = acc.view(); throw error; }
    if (error instanceof ChatError) { error.partial = acc.view(); throw error; }
    throw new ChatError(`Соединение оборвалось во время ответа: ${error.message}`, { partial: acc.view(), interrupted: true });
  }

  const view = acc.view();
  onUpdate(view);
  const diagnostic = unknown.length ? unknown.join("\n").slice(0, RAW_LIMIT) : null;
  const toolCalls = acc.toolCalls.filter(Boolean);

  if (!view.content.trim() && !toolCalls.length) {
    if (view.reasoning.trim()) {
      const hint = acc.finishReason === "length" ? " Лимит токенов закончился на рассуждениях — увеличьте «Максимум токенов»." : "";
      throw new ChatError(`Модель прислала только рассуждения, без ответа.${hint}`, { partial: view, diagnostic });
    }
    if (diagnostic) throw new ChatError("Ответ в неожиданном формате — сырые данные показаны ниже.", { diagnostic });
    throw new ChatError("Модель вернула пустой ответ. Проверьте, что она загружена, и повторите запрос.");
  }
  if (isSse && !done && !acc.finishReason) {
    throw new ChatError("Поток оборвался до конца генерации. Ответ неполный.", { partial: view, diagnostic, interrupted: true });
  }
  return { ...view, finishReason: acc.finishReason, toolCalls, diagnostic, usage: acc.usage };
}
