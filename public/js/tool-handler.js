// Распознавание, проверка и выполнение команд модели; автоматический цикл.
// Никакого eval: выполняются только функции из таблицы TOOLS.

import { addNpc, findCharacter } from "./character-registry.js";
import { fitHistory } from "./budget.js";
import { npcState, presentNpcs, commitMemories, turnRecord, witnessesOf } from "./pipeline/world.js";
import { guardTurn, discardTurn } from "./turn-guard.js";
import { advanceWorld } from "./pipeline/clock.js";
import { addresses } from "./names.js";
import { ToolError, rollDice, rollCheck, getHealth, applyDamage, heal, describeTime, advanceTime, randomDie, statusText } from "./game-tools.js";
import { buildSystemPrompt, substitute, withReminder } from "./prompt.js";

export { statusText };
import { findEntity, addJournal } from "./game-state.js";
import { parseDialogue, canonicalize, playerTurn } from "./dialogue-parser.js";
import { findTurn, setTurnStatus } from "./turns.js";
import { travel, itemAction } from "./world/actions.js";
import { nodeByName } from "./world/map.js";

const str = (max = 80) => ({ type: "string", max });
const int = { type: "int" };
const opt = (spec) => ({ ...spec, optional: true });
const reason = opt(str(200));

function entity(state, target) {
  const found = findEntity(state.game, target);
  if (!found) {
    const known = state.game.entities.map((e) => e.name).join(", ");
    throw new ToolError(`Неизвестная цель «${target}». Доступны: ${known}`);
  }
  return found;
}

/** Вывод NPC в сцену и из неё по id или имени; карточка из картотеки добавляется в реестр сама. */
function moveNpc(state, key, present, findCard) {
  const needle = key.trim().toLowerCase();
  const cast = state.characters.filter((c) => c.type === "npc");
  let npc = cast.find((c) => c.id.toLowerCase() === needle || c.name.toLowerCase() === needle);
  const named = npc ? [] : cast.filter((c) => addresses(needle, c, cast)); // первое слово — только если тёзок нет
  if (named.length === 1) [npc] = named;
  if (!npc) {
    const card = present ? findCard?.(needle) : null;
    if (!card) throw new ToolError(`Нет такого персонажа: «${key}»`);
    addNpc(state.characters, { id: card.id, name: card.name.replace(/\s*\(.*?\)/g, ""), color: card.color });
    npc = findCharacter(state.characters, card.id);
  }
  const data = npcState(state, npc.id);
  // где персонаж на карте: вошедший — здесь, ушедший из сцены — неизвестно где
  if (present) data.loc = state.map?.here;
  else if (data.present) delete data.loc;
  data.present = present;
  return { id: npc.id, name: npc.name, present };
}

export const TOOLS = {
  roll_dice: {
    args: { formula: str(40), reason },
    run: (state, a, ctx) => rollDice(a.formula, ctx.rng)
  },
  roll_check: {
    args: { characteristic: opt(str()), score: opt(int), modifier: opt(int), dc: int, mode: opt(str(20)), actor: opt(str()), reason },
    run: (state, { reason: _, ...a }, ctx) => rollCheck(a, ctx)
  },
  apply_damage: {
    args: { target: str(), amount: int, reason },
    run: (state, a) => applyDamage(entity(state, a.target), a.amount)
  },
  heal: {
    args: { target: str(), amount: int, reason },
    run: (state, a) => heal(entity(state, a.target), a.amount)
  },
  get_health: {
    args: { target: str() },
    run: (state, a) => getHealth(entity(state, a.target))
  },
  npc_enter: {
    args: { npc: str(80), reason },
    run: (state, a, ctx) => moveNpc(state, a.npc, true, ctx.findCard)
  },
  npc_leave: {
    args: { npc: str(80), reason },
    run: (state, a, ctx) => moveNpc(state, a.npc, false, ctx.findCard)
  },
  get_time: {
    args: {},
    run: (state) => describeTime(state.game.timeMinutes)
  },
  advance_time: {
    args: { minutes: opt(int), hours: opt(int), reason },
    run: (state, a) => advanceTime(state.game, a)
  },
  travel: {
    args: { place: str(80), reason },
    run: (state, a, ctx) => {
      const node = nodeByName(state.map, a.place);
      if (!node) throw new ToolError(`Нет такого места: «${a.place}»`);
      const trip = travel(state, node.id, { rng: ctx.rng });
      advanceTime(state.game, { minutes: trip.minutes });
      return { minutes: trip.minutes, facts: trip.facts };
    }
  },
  item: {
    args: { action: str(20), item: str(40), target: opt(str(80)), qty: opt(int) },
    run: (state, a) => ({ text: itemAction(state, a) })
  }
};

export function validateArgs(tool, args) {
  if (!Object.hasOwn(TOOLS, tool)) throw new ToolError(`Неизвестный инструмент «${String(tool).slice(0, 60)}»`);
  if (args === null || typeof args !== "object" || Array.isArray(args)) throw new ToolError("args должен быть объектом");
  const schema = TOOLS[tool].args;
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema, key)) throw new ToolError(`Лишний аргумент «${key.slice(0, 40)}» для ${tool}`);
  }
  const clean = {};
  for (const [key, spec] of Object.entries(schema)) {
    let value = args[key];
    if (value === undefined || value === null) {
      if (!spec.optional) throw new ToolError(`Не хватает аргумента «${key}» для ${tool}`);
      continue;
    }
    if (spec.type === "int") {
      if (typeof value === "string" && /^\s*[+-]?\d+\s*$/.test(value)) value = Number(value);
      if (!Number.isSafeInteger(value)) throw new ToolError(`«${key}» должен быть целым числом`);
    } else if (typeof value !== "string" || value.length > spec.max) {
      throw new ToolError(`«${key}» должен быть строкой до ${spec.max} символов`);
    }
    clean[key] = value;
  }
  return clean;
}

/** Выполняет одну команду. Всегда возвращает tool_result и пишет в журнал. */
export function executeTool(state, call, { rng = randomDie, resolveCharacteristic, findCard, source = "модель", turnId } = {}) {
  const started = performance.now();
  let outcome;
  let args = call.args;
  try {
    if (call.error) throw new ToolError(call.error);
    args = validateArgs(call.tool, call.args);
    outcome = { ok: true, result: TOOLS[call.tool].run(state, args, { rng, resolveCharacteristic, findCard }) };
  } catch (error) {
    outcome = { ok: false, error: error instanceof ToolError ? error.message : `Внутренняя ошибка: ${error.message}` };
  }
  const result = { type: "tool_result", tool: String(call.tool ?? "?"), ...outcome };
  addJournal(state, {
    source,
    ...(turnId ? { turnId } : {}),
    request: call.raw ?? JSON.stringify({ type: "tool_call", tool: call.tool, args: call.args }),
    tool: result.tool,
    args,
    ...outcome,
    durationMs: Math.round((performance.now() - started) * 100) / 100
  });
  return result;
}

export function summarize(result) {
  if (!result.ok) return `⚠ ${result.tool}: ${result.error}`;
  const r = result.result;
  switch (result.tool) {
    case "roll_dice": return `🎲 ${r.formula}: [${r.rolls.join(", ")}]${r.modifier ? ` ${r.modifier > 0 ? "+" : "−"} ${Math.abs(r.modifier)}` : ""} = ${r.total}`;
    case "roll_check": return `🎲 ${[r.actor, r.characteristic].filter(Boolean).join(", ") || "Проверка"} — ${r.breakdown}`;
    case "apply_damage": return `♥ ${r.name}: урон ${r.damage}, HP ${r.before} → ${r.hp}${statusText(r.status)}`;
    case "heal": return `♥ ${r.name}: лечение ${r.healed}, HP ${r.before} → ${r.hp}${statusText(r.status)}`;
    case "get_health": return `♥ ${r.name}: HP ${r.hp}/${r.maxHp}${statusText(r.status)}`;
    case "travel": return `🚶 ${r.facts.join(" ")} (${r.minutes} мин)`;
    case "item": return `🎒 ${r.text}`;
    case "npc_enter": return `➜ ${r.name} появляется в сцене`;
    case "npc_leave": return `➜ ${r.name} уходит из сцены`;
    case "get_time": return `⏳ День ${r.day}, ${r.time}`;
    case "advance_time": return `⏳ Прошло ${r.advancedMinutes} мин → День ${r.now.day}, ${r.now.time}`;
    default: return result.tool;
  }
}

// ---------- Распознавание команд в тексте ----------

/** Конец объекта, начинающегося в start, с учётом строк; -1 если не закрыт. */
function objectEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Для каждой строки: можно ли в ней начинать команду. Нельзя внутри блока кода,
 * внутри закрытой реплики ::: , в цитате и в коде с отступом.
 */
function commandLines(text) {
  const lines = text.split("\n");
  const allowed = [];
  let fence = null;
  let dialogueEnd = -1;
  let quote = false;
  let offset = 0;
  lines.forEach((line, i) => {
    let ok = i > dialogueEnd;
    const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      ok = false;
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
    } else if (mark) { fence = mark; ok = false; }
    else if (ok && /^\s*:::\s*(npc|master)\b/i.test(line)) {
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s*:::\s*(npc|master)\b/i.test(lines[j])) break;
        if (/:::\s*$/.test(lines[j])) { dialogueEnd = j; ok = false; break; }
      }
    }
    if (/^\s*>/.test(line)) quote = true;
    else if (!line.trim()) quote = false;
    if (quote || /^( {4}|\t)/.test(line)) ok = false;
    allowed.push({ start: offset, ok });
    offset += line.length + 1;
  });
  return (index) => {
    let n = allowed.length - 1;
    while (allowed[n].start > index) n--;
    return allowed[n];
  };
}

const looksLikeCommand = (value) => value?.type === "tool_call";

/**
 * Команда выполняется, только если стоит в отдельной строке (или строках):
 * {"type":"tool_call",...} либо <tool_call>{"name","arguments"}</tool_call> (Qwen).
 * Всё остальное — обычный текст; ignored говорит, что похожее на команду пропущено.
 */
export function extractToolCalls(text) {
  const lineAt = commandLines(text);
  const calls = [];
  let first = -1;
  let ignored = false;
  const startsLine = (index) => {
    const line = lineAt(index);
    return line.ok && !text.slice(line.start, index).trim();
  };
  for (let i = text.indexOf("{"); i !== -1; i = text.indexOf("{", i + 1)) {
    const tag = text.slice(0, i).match(/<tool_call>\s*$/i);
    const begin = tag ? tag.index : i;
    const end = objectEnd(text, i);
    let value = null;
    if (end !== -1) try { value = JSON.parse(text.slice(i, end)); } catch { /* не JSON */ }
    const broken = !value && (tag || /^\{\s*"type"\s*:\s*"tool_call"/.test(text.slice(i)));
    const call = broken ? { tool: "?", args: {}, error: "Команда повреждена: это не корректный JSON" }
      : looksLikeCommand(value) ? { tool: value.tool, args: value.args ?? {} }
      : tag && typeof value?.name === "string" ? { tool: value.name, args: value.arguments ?? {} }
      : null;
    if (call) {
      const tail = end === -1 ? "" : text.slice(end).split("\n")[0].replace(/<\/tool_call>/i, "");
      if (startsLine(begin) && !tail.trim()) {
        call.raw = end === -1 ? text.slice(i, i + 500) : text.slice(i, end);
        calls.push(call);
        if (first === -1) first = begin;
      } else ignored = true;
    }
    if (end !== -1) i = end - 1;
    else if (broken) break;
  }
  if (first === -1) return { calls, before: text, discarded: "", ignored };

  const before = text.slice(0, first).trimEnd();
  // Всё, что модель дописала после команды, она писала, не зная результата.
  let rest = text.slice(first);
  for (const call of calls) rest = rest.replace(call.raw, "");
  const discarded = rest.replace(/<\/?tool_call>/gi, "").trim();
  return { calls, before, discarded, ignored };
}

/** Что показывать во время потока: прячем команду, которая ещё печатается. */
export function visibleWhileStreaming(text) {
  const { calls, before } = extractToolCalls(text);
  if (calls.length && !calls[0].error) return before;
  const lineAt = commandLines(text);
  for (let i = text.indexOf("{"); i !== -1; i = text.indexOf("{", i + 1)) {
    const end = objectEnd(text, i);
    if (end !== -1) { i = end - 1; continue; }
    const line = lineAt(i);
    const prefix = text.slice(line.start, i).replace(/<tool_call>/i, "");
    if (line.ok && !prefix.trim() && /^\{\s*("|$)/.test(text.slice(i))) {
      return text.slice(0, i).replace(/<tool_call>\s*$/i, "").trimEnd();
    }
  }
  return text.replace(/(^|\n)[ \t]{0,3}<tool_call>\s*$/i, "");
}

/** Только отдельное сообщение: «Стоп!» внутри игры командой не считается. */
export const isStop = (text) => /^\s*(stop|STOP|СТОП)\s*[.!]*\s*$/i.test(text) && !/^\s*(Стоп|стоп)/.test(text);
const STOP_NOTE = "[Сообщение движка, не игрока]\nИгрок отправил STOP: повествование остановлено. Не возобновляй сцену без явной просьбы игрока.";

/** История чата -> сообщения для API; соседние реплики одной роли склеиваются. */
export function buildApiMessages(state, { current } = {}) {
  const out = [];
  const push = (role, content) => {
    if (!content?.trim()) return;
    const last = out[out.length - 1];
    // Повтор той же реплики после ошибки не удваиваем.
    if (role === "user" && last?.role === "user" && `\n\n${last.content}`.endsWith(`\n\n${content}`)) return;
    if (last?.role === role) last.content += `\n\n${content}`;
    else out.push({ role, content });
  };
  push("system", buildSystemPrompt(state));
  for (const message of state.messages) {
    if (message === current || (message.discarded && message.turnId !== current?.turnId)) continue;
    if (message.role === "user") {
      push("user", isStop(message.content) ? STOP_NOTE : playerTurn(substitute(message.content, state.characters), state.characters));
    }
    else if (message.role === "assistant") {
      if (message.apiTurns?.length) message.apiTurns.forEach((t) => push(t.role, t.content));
      else push("assistant", canonicalize(message.content, state.characters));
      const tools = (message.blocks ?? []).filter((b) => b.type === "tool_result");
      const status = findTurn(state, message.turnId)?.status;
      if (tools.length && (status === "interrupted" || status === "error")) {
        const done = message.apiTurns?.length ? "" : `\nВыполнено:\n${tools.map((b) => b.content).join("\n")}`;
        push("user", `[Сообщение движка, не игрока]\nПредыдущий ответ прерван. Уже выполненные инструменты не повторяй.${done}`);
      }
    }
  }
  return fitHistory(out, state.pipeline?.context, state.maxTokens);
}

function resultMessage(results, final) {
  const lines = results.map((r) => JSON.stringify(r)).join("\n");
  const tail = final
    ? "Лимит вызовов исчерпан. Заверши повествование обычным текстом, без команд."
    : "Продолжай повествование с учётом результата. Не повторяй уже выполненные команды.";
  return `[Сообщение движка, не игрока]\n${lines}\n${tail}`;
}

/**
 * Автоматический цикл: запрос -> команды -> выполнение -> результат модели.
 * item — сообщение мастера в state.messages, дополняется по ходу.
 * request(messages, onUpdate) — один запрос к модели (см. chat.js).
 */
export async function runTurn({ state, item, turn = null, request, onChange = () => {}, toolOptions }) {
  const { enabled, maxCalls } = state.toolSettings;
  item.blocks = [];
  const texts = [];
  item.apiTurns = [];
  item.notices = [];
  item.reasoning = "";
  const thoughts = [];
  let used = 0;
  let finalRound = false;
  // диагностика моно-режима; его цикл ограничен maxCalls + 2 ≤ 12 запросами
  item.stages = [];
  item.usage = { limit: maxCalls + 2, used: 0, outside: 0, retries: 0, ms: 0, byRole: {}, refused: [] };
  let live = { content: "", reasoning: "" };
  if (turn) setTurnStatus(state, turn, "generating");
  const userText = [...state.messages].reverse().find((m) => m.role === "user" && m.turnId === item.turnId)?.content ?? "";
  const startIds = presentNpcs(state).map((c) => c.id);
  const guard = guardTurn(state, userText, toolOptions?.rng);
  delete item.events;
  // Память NPC: сообщение игрока слышали те, кто был в начале хода, ответ — кто остался в конце.
  const commit = () => {
    // время двигает инструмент advance_time; здесь мир догоняет его: события, задачи, расписания
    const passed = advanceWorld(state, {
      move: (id, present, reason) => executeTool(state, { tool: present ? "npc_enter" : "npc_leave", args: { npc: id, reason: String(reason).slice(0, 190) } }, { ...toolOptions, source: "движок", turnId: turn?.id }).ok
    });
    for (const e of passed) item.blocks.push({ type: "narration", content: e.text });
    const events = [
      { text: `Игрок: ${clip(userText)}`, ids: startIds, player: true },
      { text: `Мастер: ${clip(texts.join(" "))}`, ids: presentNpcs(state).map((c) => c.id) },
      ...passed
    ];
    commitMemories(state, events, { turnId: item.turnId });
    item.events = events.map(({ text, ids }) => ({ text, ids }));
    item.presentIds = witnessesOf(events);
    const at = describeTime(state.game.timeMinutes);
    item.record = turnRecord(events, { player: userText, time: `Сейчас: день ${at.day}, ${at.time}.` });
    guard.commit();
  };
  // статус меняется до последней перерисовки, чтобы интерфейс сразу видел итог
  const finish = (status) => { if (turn) setTurnStatus(state, turn, status); };

  const refresh = (streaming = "") => {
    item.content = [...texts, streaming].filter(Boolean).join("\n\n");
    item.reasoning = [...thoughts, live.reasoning].filter((t) => t?.trim()).join("\n\n");
    // Недопечатанный текст сохраняется отдельно на случай перезагрузки страницы.
    if (streaming) item.streaming = streaming;
    else delete item.streaming;
    onChange(streaming);
  };
  const addText = (text) => {
    if (!text.trim()) return;
    texts.push(text.trim());
    item.blocks.push(...parseDialogue(text));
  };
  const forModel = (text) => canonicalize(text, state.characters);

  try {
    // Каждый раунд с командами тратит хотя бы один вызов, плюс один финальный.
    for (let round = 0; round <= maxCalls + 1; round++) {
      live = { content: "", reasoning: "" };
      const messages = withReminder(mergeTurns(buildApiMessages(state, { current: item }).concat(item.apiTurns)), state.characters);
      const record = { stage: "mono", label: "Мастер (моно)", attempt: 1 };
      item.stages.push(record);
      item.usage.used++;
      item.usage.byRole.mono = item.usage.used;
      const started = Date.now();
      let reply;
      try {
        reply = await request(messages, (view) => {
          live = view;
          refresh(enabled ? visibleWhileStreaming(view.content) : view.content);
        });
      } finally {
        record.ms = Date.now() - started;
        item.usage.ms += record.ms;
      }
      if (reply.usage) record.tokens = reply.usage.total_tokens;
      thoughts.push(reply.reasoning);
      live = { content: "", reasoning: "" };
      if (reply.finishReason === "length") item.notices.push("Ответ обрезан: достигнут лимит токенов");
      if (reply.diagnostic) item.diagnostic = reply.diagnostic;

      const found = enabled ? extractToolCalls(reply.content) : { calls: [], before: reply.content, discarded: "" };
      if (found.ignored) item.notices.push("Похожее на команду не выполнено: оно не в отдельной строке или внутри кода, цитаты, реплики");
      for (const native of enabled ? reply.toolCalls ?? [] : []) {
        let args = {};
        let error;
        try { args = JSON.parse(native.arguments || "{}"); } catch { error = "Аргументы native tool call — не JSON"; }
        found.calls.push({ tool: native.name, args, error });
      }

      if (!found.calls.length) {
        if (!reply.content.trim()) {
          item.diagnostic = JSON.stringify(reply.toolCalls).slice(0, 4000);
          throw new Error("Модель прислала только вызов функции, а инструменты выключены.");
        }
        addText(reply.content);
        item.apiTurns.push({ role: "assistant", content: forModel(reply.content) });
        commit();
        finish("completed");
        return refresh();
      }

      addText(found.before);
      if (finalRound) {
        item.notices.push("Модель снова запросила инструмент после исчерпания лимита — команда не выполнена");
        item.apiTurns.push({ role: "assistant", content: forModel(found.before) });
        if (!found.before.trim() && !texts.length) {
          throw new Error("Лимит вызовов исчерпан, а модель так и не дала текстового ответа.");
        }
        commit();
        finish("completed");
        return refresh();
      }
      if (found.discarded) item.notices.push("Текст, написанный моделью после команды до получения результата, отброшен");

      const results = [];
      for (const call of found.calls.slice(0, maxCalls - used)) {
        const result = executeTool(state, call, { ...toolOptions, rng: guard.rng, turnId: turn?.id });
        used++;
        results.push(result);
        item.blocks.push({ type: "tool_result", tool: result.tool, content: summarize(result), ok: result.ok });
      }
      const skipped = found.calls.length - results.length;
      if (skipped > 0) item.notices.push(`Превышен лимит вызовов: не выполнено команд — ${skipped}`);
      finalRound = used >= maxCalls;
      const sent = [forModel(found.before), ...found.calls.slice(0, results.length).map((c) => c.raw ?? JSON.stringify({ type: "tool_call", tool: c.tool, args: c.args }))];
      item.apiTurns.push({ role: "assistant", content: sent.filter(Boolean).join("\n") });
      item.apiTurns.push({ role: "user", content: resultMessage(results, finalRound) });
      refresh();
    }
  } catch (error) {
    // То, что уже пришло, остаётся на экране, но ход не применяется.
    const partial = error.partial?.content ?? live.content;
    const text = enabled ? visibleWhileStreaming(partial) : partial;
    addText(text);
    if (text.trim()) item.apiTurns.push({ role: "assistant", content: forModel(text) });
    live = { content: "", reasoning: error.partial?.reasoning ?? live.reasoning };
    finish(error.name === "AbortError" || error.interrupted ? "interrupted" : "error");
    item.notices.push(guard.fail(error));
    discardTurn(state, item);
    refresh();
    throw error;
  }
}

const clip = (text, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Склеивает соседние реплики одной роли (история + текущий ход). */
function mergeTurns(turns) {
  const out = [];
  for (const turn of turns) {
    if (!turn.content?.trim()) continue;
    if (out.at(-1)?.role === turn.role) out.at(-1).content += `\n\n${turn.content}`;
    else out.push({ ...turn });
  }
  return out;
}
