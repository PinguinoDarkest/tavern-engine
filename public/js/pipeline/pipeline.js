// Конвейер игрового хода: заявка → проверка (движок) → режиссёр → лицедеи → фон → нарратор → вёрстка (движок) → проверка.
// Приложение решает, какие роли вызывать; модель только отвечает на узкие вопросы.

import { heroSheet, heroLooks, modifier } from "../hero.js";
import { ROLES, PROMPTS } from "./roles.js";
import { SCHEMAS, checkSchema, parseJson } from "./schemas.js";
import { resolveAction, succeeded, OUTCOMES } from "./resolve.js";
import { checkNarration, DASH_LINE } from "./verify.js";
import { npcState, npcList, applyNpcChanges, stateLines, presentNpcs, publicScene, sceneKnowledge, cardFor, objects, witnessesOf, commitMemories, turnRecord, recall } from "./world.js";
import { fullCard, shortCard, relationsFor } from "./cards.js";
import { GENERAL, MASTER, LIMITS as NOTES, selectNotes, noteLine, applyNoteOps, byPriority, FIRST_RUN } from "./notes.js";
import { playerName, substitute } from "../prompt.js";
import { executeTool, summarize } from "../tool-handler.js";
import { describeTime, ToolError } from "../game-tools.js";
import { cleanName, addNpc, findCharacter } from "../character-registry.js";
import { serializeBlocks } from "../dialogue-parser.js";
import { setTurnStatus } from "../turns.js";
import { guardTurn, discardTurn } from "../turn-guard.js";
import { advanceWorld, assignTask, scheduleEvent, activeTask, durationOf } from "./clock.js";
import { withCast, createNpc, canGenerate } from "../campaign/npcs.js";
import { addStory } from "../campaign/character.js";
import { locationText } from "../world/describe.js";
import { travel, itemAction, reachable } from "../world/actions.js";
import { nodeById, addPlace } from "../world/map.js";
import { typeOf } from "../world/items.js";
import { tickEffects } from "../world/rules.js";
import { fitPrompt } from "../context-fit.js";
import { estimateTokens } from "../budget.js";

const TRACE_LIMIT = 4000;
const clip = (v, max = TRACE_LIMIT) => {
  const text = typeof v === "string" ? v : JSON.stringify(v);
  return text && text.length > max ? `${text.slice(0, max)}… (обрезано)` : text;
};

class LimitError extends Error {}

/** Вызов роли: настройки роли, JSON-схема, повтор при негодном ответе, запись в журнал этапов. */
function createCaller({ state, item, request, onStage }) {
  const { roles, limits } = state.pipeline;
  // Учёт хода для диагностики. Летописец считается отдельно: он идёт после хода и в лимит не входит.
  const usage = { limit: limits.llmCalls, used: 0, outside: 0, retries: 0, ms: 0, byRole: {}, refused: [] };
  item.usage = usage;
  const noSchema = new Set(); // модели, чей сервер отклонил схему: не тратим на это второй запрос за ход
  const canSpend = (reserve = 0) => usage.used < limits.llmCalls - reserve;
  const refuse = (role) => { if (!usage.refused.includes(role)) usage.refused.push(role); };
  // Обязательное до конца хода: нарратор и его исправление; при включённой проверке — ещё и она, дважды.
  const tail = () => (limits.retries ? 2 : 1) * (state.pipeline.verifier ? 2 : 1);

  async function call(role, { prompt = PROMPTS[role], user, schema, stage = ROLES[role]?.stage, label = ROLES[role]?.title, settings = role, reserve = 0, unlimited = false, meta = {} }) {
    const config = roles[settings];
    let note = "";
    for (let attempt = 1; attempt <= limits.retries + 1; attempt++) {
      const take = () => {
        if (unlimited) usage.outside++;
        else if (!canSpend(reserve)) { refuse(role); return false; }
        else usage.used++;
        usage.byRole[role] = (usage.byRole[role] ?? 0) + 1;
        return true;
      };
      if (!take()) throw new LimitError(`Достигнут лимит запросов за ход (${limits.llmCalls})`);
      if (attempt > 1) usage.retries++;
      onStage(stage);
      const system = `${prompt}\n${config.think ? "/think" : "/no_think"}`;
      const context = state.pipeline.context;
      const room = context ? context - config.maxTokens - estimateTokens(system) - estimateTokens(note) - 100 : Infinity;
      const fitted = context ? fitPrompt(user, room) : { text: user, cut: [], over: false };
      const messages = [
        { role: "system", content: system },
        { role: "user", content: note ? `${fitted.text}\n\n${note}` : fitted.text }
      ];
      const record = { stage: role, label, attempt, requests: 1, ...meta, request: clip(`${messages[0].content}\n\n---\n\n${messages[1].content}`) };
      if (context) record.budget = { context, reply: config.maxTokens, input: estimateTokens(system) + estimateTokens(messages[1].content) };
      const budgetNote = [fitted.cut.length && `не влезло в контекст, сокращено: ${fitted.cut.join("; ")}`, fitted.over && "обязательная часть больше доступного места — увеличьте контекст или уменьшите ответ роли"].filter(Boolean).join(". ");
      if (budgetNote) record.note = budgetNote;
      item.stages.push(record);
      const started = Date.now();
      let reply;
      const watchdog = new AbortController();
      const timer = setTimeout(() => watchdog.abort(), limits.timeoutSec * 1000);
      try {
        reply = await request({
          messages, schema: noSchema.has(config.model) ? null : schema, model: config.model, temperature: config.temperature, maxTokens: config.maxTokens, signal: watchdog.signal,
          mayRetry: () => { const ok = take(); if (ok) { usage.retries++; record.requests++; noSchema.add(config.model); } return ok; }
        });
      } catch (error) {
        record.ms = Date.now() - started;
        usage.ms += record.ms;
        if (watchdog.signal.aborted) { // необязательные роли пропускаются, как при негодном ответе
          record.error = `нет ответа за ${limits.timeoutSec} с`;
          throw Object.assign(new Error(`${label}: ${record.error}`), { badFormat: true });
        }
        record.error = error.message;
        // часть моделей с размышлениями кладёт JSON в reasoning — это не потеря ответа
        if (error.partial && parseJson(error.partial.reasoning)) reply = { content: error.partial.reasoning };
        else throw error;
      } finally {
        clearTimeout(timer);
      }
      record.ms = Date.now() - started;
      usage.ms += record.ms;
      record.raw = clip(reply.content);
      if (reply.reasoning) record.reasoning = clip(reply.reasoning, 1500);
      if (reply.usage) record.tokens = reply.usage.total_tokens;
      if (reply.schemaDropped) noSchema.add(config.model);
      if (reply.schemaDropped) record.note = [record.note, "сервер отклонил JSON-схему, запрос повторён без неё"].filter(Boolean).join(". ");
      const value = parseJson(reply.content);
      const error = value === undefined ? "ответ не является JSON" : checkSchema(value, schema);
      if (!error) { record.parsed = clip(value); delete record.error; return value; }
      record.error = error;
      note = `Previous answer was rejected: ${error}. Reply with the JSON object only.`;
    }
    const failure = new Error(`${label}: модель не дала ответ в нужном формате`);
    failure.badFormat = true;
    throw failure;
  }
  return { call, canSpend, refuse, tail, refused: usage.refused };
}

/**
 * Прошлые ходы простым текстом — только то, что видно в мире. Текущий ход и неудачные ходы не входят.
 * viewer — id NPC: тогда остаются только события, которые он видел или слышал.
 */
function recentHistory(state, current, count, viewer = null) {
  const past = state.messages.filter((m) => m !== current && m.turnId !== current.turnId && m.role !== "error" && !m.discarded);
  const plain = (m) => {
    if (m.role === "user") return `Игрок: ${clip(m.content, 300)}`;
    const blocks = (m.blocks ?? []).filter((b) => b.type !== "tool_result");
    return clip(serializeBlocks(blocks, state.characters) || m.content, 700).replace(/:::npc name="([^"]*)"[^\n]*\n([\s\S]*?)\n:::/g, "$1: $2");
  };
  if (!viewer) return past.slice(-count).map(plain).join("\n");
  // ходы из старых сохранений событий не содержат: там свидетели отмечены только на весь ход
  const old = new Set(past.filter((m) => m.role === "assistant" && !m.events && m.presentIds?.includes(viewer)
    && m.blocks?.[0]?.type !== "master_text").map((m) => m.turnId));
  return past.flatMap((m) => {
    if (m.events) return m.events.filter((e) => e.ids.includes(viewer)).map((e) => e.text).join(" ") || [];
    return old.has(m.turnId) ? plain(m) : [];
  }).slice(-count).map((line) => clip(line, 700)).join("\n");
}

const PARTS_OF_DAY = [[5, "ночь"], [11, "утро"], [17, "день"], [23, "вечер"], [24, "ночь"]];
export function clock(state) {
  const now = describeTime(state.game.timeMinutes);
  const hour = Number(now.time.slice(0, 2));
  return `Сейчас: день ${now.day}, ${now.time} (${PARTS_OF_DAY.find(([end]) => hour < end)[1]}).`;
}

/** Раздел заметок для промпта; {{user}} заменяется именем. */
function notesSection(state, title, owners, limit) {
  const notes = selectNotes(state, owners, limit);
  return section(`${title} (важность 1–10)`, substitute(notes.map(noteLine).join("\n"), state.characters));
}
const commonNotes = (state) => notesSection(state, "Общие заметки", [GENERAL], NOTES.general);
// Лист персонажа идёт вместе с заметками: его читают обработчик, мастер и нарратор, но не NPC.
const masterNotes = (state) => compose(
  section("Персонаж игрока", heroSheet(state, playerName(state.characters))),
  notesSection(state, "Заметки", [GENERAL, MASTER], NOTES.general)
);

const worldRules = (state) => state.worldRules && `Постоянные правила мира (не нарушать):\n${substitute(state.worldRules, state.characters)}`;

function situation(state) {
  const things = objects(state).map((e) => `${e.name} (id ${e.id}, неодушевлённый${e.dead ? ", разрушен" : ""})`);
  const opening = publicScene(substitute(state.systemPrompt, state.characters));
  const place = state.current ? `Завязка истории (с тех пор многое могло измениться): ${opening}\nСейчас происходит: ${state.current}` : opening;
  return [clock(state), worldRules(state), place, locationText(state), things.length && `Предметы: ${things.join("; ")}.`].filter(Boolean).join("\n");
}

const section = (title, body) => (body ? `## ${title}\n${body}` : "");
const compose = (...parts) => parts.filter(Boolean).join("\n\n");

/** Одна реакция NPC по его карточке и только по тому, что он знает. */
async function playActor(ctx, { npc, task, event, heard, meta }) {
  const { state, canon, caller, hero, message } = ctx;
  const present = presentNpcs(state);
  const others = present.filter((c) => c.id !== npc.id);
  const data = npcState(state, npc.id);
  // пока летописец не разобрал ходы, о них помнит только память: берём не меньше интервала
  const recent = state.pipeline.chronicler ? Math.max(3, state.pipeline.notesEvery) : data.memories.length;
  const knows = [...sceneKnowledge(state.systemPrompt, npc, npcList(state)), ...recall(state, npc.id, { recent: recent || 1 })];
  const witnessed = recentHistory(state, message, 2, npc.id);
  const answer = await caller.call("actor", {
    stage: `${npc.name} думает`,
    label: `Лицедей: ${npc.name}`,
    reserve: ctx.caller.tail() + (meta.depth ? ctx.pending : 0),
    meta,
    schema: SCHEMAS.actor({ others: others.map((c) => c.id) }),
    user: compose(
      section("Твоя карточка", fullCard(cardFor(canon, npc), present.map((c) => c.name))),
      canon.rules.length && section("Правила таверны (обязательны)", canon.rules.join("\n")),
      section("Место", situation(state)),
      section("Рядом", [`${hero} — ${ctx.heroKnown}`, ...others.map((c) => {
        const seen = npcState(state, c.id);
        return `${c.name} (id ${c.id}): ${[shortCard(cardFor(canon, c)), seen.place, seen.busy, seen.look].filter(Boolean).join("; ")}`;
      })].join("\n")),
      commonNotes(state),
      notesSection(state, "Твои заметки", [npc.id], NOTES.npc),
      section("Что ты помнишь и знаешь", knows.join("\n")),
      section("Твоё состояние", stateLines(state, npc.id).join("\n")),
      section("Недавно при тебе", witnessed),
      section("Только что произошло", compose(event, heard)),
      task && `Повод отреагировать: ${task}`,
      meta.depth === 0 && ctx.addressedId !== npc.id && !ctx.arrivals?.has(npc.id)
        && "Игрок обращается не к тебе. Реагировать не обязательно: пустые action и speech — нормальный ответ."
    )
  });
  applyNpcChanges(state, npc.id, answer, ["player", ...others.map((c) => c.id)]);
  return {
    npc,
    action: answer.action.trim(),
    speech: answer.speech.trim().replace(/^[—–-]\s*/, "").replace(/^["«](.*)["»]$/s, "$1"),
    attempt: answer.attempt,
    harmsPlayer: answer.attempt_harms_player,
    wants: answer.wants_reply_from,
    leaves: answer.leaves_room === true
  };
}

/** Обращение по имени, если модель не назвала адресата: ровно один присутствующий, названный в тексте. */
export function namedNpc(text, present) {
  const found = present.filter((c) => {
    const name = c.name.split(" ")[0].toLowerCase();
    const stem = name.length > 3 ? name.slice(0, -1) : `${name.slice(0, -1)}[аяеиюуй]`;
    return new RegExp(`(?<!\\p{L})${stem.replace(/[.*+?^${}()|\\]/g, "\\$&").replace(/\\\[/g, "[")}\\p{L}{0,2}(?!\\p{L})`, "u").test(text.toLowerCase());
  });
  return found.length === 1 ? found[0] : null;
}

/** Все из списка, чьё имя встречается в тексте. */
export const mentioned = (text, list) => list.filter((c) => namedNpc(text ?? "", [c]));

/** Режиссёр; если он не ответил как надо, реагирует тот, к кому обращались. */
async function direct(ctx, { event, addressed, present, masterTask = "" }) {
  const { state, canon, caller } = ctx;
  const fallback = () => ({ reactions: (addressed ? [addressed] : present.slice(0, 1)).map((c) => ({ npc_id: c.id, order: 1, task: masterTask })) });
  if (present.length === 1) return fallback(); // выбирать не из кого
  try {
    return await caller.call("director", {
      reserve: caller.tail() + 1,
      schema: SCHEMAS.director({ npcs: present.map((c) => c.id) }),
      user: compose(
        section("Место", situation(state)),
        section("Присутствуют", present.map((c) => {
          const card = cardFor(canon, c);
          return [
            `${c.name} (id ${c.id}): ${shortCard(card)}`,
            relationsFor(card, present.map((o) => o.name)),
            ...stateLines(state, c.id),
            ...npcState(state, c.id).memories.slice(-2).map((m) => `Помнит: ${m}`)
          ].filter(Boolean).join("\n");
        }).join("\n\n")),
        commonNotes(state),
        section("Недавно", recentHistory(state, ctx.message, 2)),
        section("Событие", event),
        section("Задача от мастера", masterTask),
        `Не больше ${state.pipeline.limits.actors} реакций.`
      )
    });
  } catch (error) {
    if (error.name === "AbortError") throw error; // необязательная роль: любой другой сбой не роняет ход
    if (!(error instanceof LimitError)) ctx.item.notices.push("Режиссёр не справился — участников выбрал движок");
    return fallback();
  }
}

/** Выполняет очередь лицедеев: равный order не слышит друг друга. */
async function runActors(ctx, { reactions, present, event, arrivals = new Map(), by = "режиссёр" }) {
  const { state, beats, item, caller } = ctx;
  const { limits } = state.pipeline;
  const queue = reactions
    .filter((r, i) => present.some((c) => c.id === r.npc_id) && reactions.findIndex((o) => o.npc_id === r.npc_id) === i)
    .sort((a, b) => a.order - b.order);
  if (queue.length > limits.actors) item.notices.push(`Реакций больше лимита: сыграно ${limits.actors} из ${queue.length}`);
  queue.length = Math.min(queue.length, limits.actors);

  const heardBefore = [];
  const count = ctx.npcCalls;
  ctx.arrivals = arrivals;
  let order = 0;
  for (let i = 0; i < queue.length; i++) {
    const reaction = queue[i];
    order = Math.max(order, reaction.order);
    const npc = present.find((c) => c.id === reaction.npc_id);
    if (!npcState(state, npc.id).present) continue; // уже ушёл
    let result;
    const depth = reaction.depth ?? 0;
    // ответ по цепочке уступает ещё не сыгранным первичным реакциям и фону
    ctx.pending = depth ? queue.slice(i + 1).filter((r) => !r.depth).length + (state.pipeline.background ? 1 : 0) : 0;
    if (!caller.canSpend(caller.tail() + ctx.pending)) {
      caller.refuse("actor");
      if (depth) continue;
      item.notices.push(`Лимит запросов: не сыграно реакций — ${queue.length - i}`);
      break;
    }
    count.total++;
    if (!depth) count.primary++;
    count.maxDepth = Math.max(count.maxDepth, depth);
    try {
      result = await playActor(ctx, {
        npc, event: arrivals.get(npc.id) ?? event, task: reaction.task,
        meta: { depth, by: reaction.by ?? by },
        heard: heardBefore.filter((b) => b.ids.includes(npc.id)).map((b) => `${b.name}: ${b.action}${b.speech ? ` — «${b.speech}»` : ""}`).join("\n")
      });
    } catch (error) {
      if (!error.badFormat && !(error instanceof LimitError)) throw error;
      count.failed++;
      item.notices.push(error.message);
      continue;
    }
    let action = result.action.replace(/:::/g, "");
    if (action && checkNarration([{ id: "x" }], new Map([["x", action]])).length) action = "";
    const beat = { id: `npc${beats.length}`, npc, name: npc.name, action, speech: result.speech, lines: [], required: false, own: true };
    // своя попытка NPC: бросок и урон считает движок, не чаще раза за ход
    let outcome = "";
    if (result.attempt !== "none" && state.toolSettings.enabled) {
      const check = resolveAction(state, {
        actor: npc.name, who: npc.id, needsCheck: true, characteristic: result.attempt, difficulty: "средне",
        harm: result.harmsPlayer ? "light" : "none", target: state.game.entities.find((e) => e.kind === "player")?.id
      }, ctx.toolOptions);
      beat.lines = check.lines;
      outcome = ` ${check.facts.join(" ")}`;
    }
    beat.facts = `${npc.name}: ${action}${outcome}${result.speech ? ` Говорит: «${result.speech}»` : ""}`;
    if (outcome) { // итог броска описывает нарратор, само действие и слова уже в блоке NPC
      beat.outcome = `Опиши только итог попытки (${npc.name}).${outcome}`;
      beat.required = true;
    }
    // кто видит и слышит это именно сейчас; шёпот слышен только собеседнику
    beat.ids = ctx.whisper ? [ctx.whisper] : presentNpcs(state).map((c) => c.id);
    if (action || result.speech || outcome) ctx.events.push({ text: beat.facts, ids: beat.ids, private: Boolean(ctx.whisper), about: npc.id === ctx.addressedId || result.speech && result.wants === "player" ? [npc.id] : [] });
    beats.push(beat);
    heardBefore.push(beat);
    ctx.publish();

    // NPC сам вышел из зала: в следующих репликах он уже не участвует
    if (result.leaves && state.pipeline.masterMoves) {
      moveInScene(ctx, "npc_leave", npc.id, "сам ушёл из зала");
      npcState(state, npc.id).holdUntil = state.game.timeMinutes + HOLD;
      ctx.events.push({ text: "Потом ты ушёл из зала.", ids: [npc.id], self: true });
    }
    // ответ на обращение идёт сразу следом; глубина цепочки считается отдельно от первичных реакций
    const target = present.find((c) => c.id === result.wants && c.id !== npc.id);
    if (target && depth < limits.replyDepth && npcState(state, target.id).present && (!ctx.whisper || target.id === ctx.whisper)
      && !queue.slice(i + 1).some((r) => r.npc_id === target.id)) {
      queue.splice(i + 1, 0, { npc_id: target.id, order: order + 1, depth: depth + 1, by: npc.name, task: `К тебе обращается ${npc.name}` });
    }
  }
}

/** Вход и выход идут через те же инструменты, что и в моно-режиме: проверка id и запись в журнал. */
function moveInScene(ctx, tool, id, reason) {
  return executeTool(ctx.state, { tool, args: { npc: id, reason: clip(reason, 190) } }, {
    ...ctx.toolOptions, source: "движок",
    findCard: (key) => ctx.canon.cards.find((c) => c.id.toLowerCase() === key)
  });
}

const MAX_MOVES = 2;
const HOLD = 60; // минут после входа или выхода по сюжету расписание NPC не действует // не больше двух входов и двух выходов за ход

/** Мастер игры: ведёт сюжет, создаёт события, вводит и выводит NPC, даёт задачу режиссёру. */
async function runMaster(ctx, { event, addressed }) {
  const { state, canon, caller, beats, item } = ctx;
  const present = presentNpcs(state);
  const moves = state.pipeline.masterMoves;
  const known = new Map(npcList(state).filter((c) => !state.cast.archived.includes(c.id)).map((c) => [c.id, c]));
  const absent = !moves ? [] : [...new Set([...known.keys(), ...canon.cards.map((c) => c.id)])]
    .filter((id) => !present.some((c) => c.id === id) && !state.cast.archived.includes(id) && !state.game.entities.some((e) => e.id === id && e.hp <= 0));
  const describe = (id) => {
    const card = canon.cards.find((c) => c.id === id);
    const job = String(card?.job ?? "").split(/[.;\n]/)[0].slice(0, 30);
    return `${id} — ${(card?.name ?? known.get(id).name).replace(/\s*\(.*?\)/g, "")}${job ? `, ${job}` : ""}`;
  };
  let plan;
  try {
    plan = await caller.call("master", {
      reserve: caller.tail() + 1,
      schema: SCHEMAS.master({ absent, present: moves ? present.map((c) => c.id) : [] }),
      user: compose(
        section("Стартовый сюжет и факты о месте (так всё начиналось)", substitute(state.systemPrompt, state.characters)),
        clock(state),
        section("Постоянные правила мира", substitute(state.worldRules, state.characters)),
        section("Где сейчас игрок", locationText(state)),
        section("Что происходит сейчас", state.current),
        section("Твой сюжет", state.plot || "пока не придуман"),
        masterNotes(state),
        section("Сейчас в сцене", present.map((c) => `${c.name} (id ${c.id}): ${[shortCard(cardFor(canon, c)), ...stateLines(state, c.id)].join("; ")}`).join("\n") || "никого"),
        section("Можно ввести", absent.map(describe).join("\n")),
        section("Игрок упоминает отсутствующих", mentioned(ctx.userText, absent.map((id) => ({ id, name: canon.cards.find((c) => c.id === id)?.name ?? known.get(id).name }))).map((c) => `${c.name} (id ${c.id})`).join(", ")),
        section("Недавно", recentHistory(state, item, 3)),
        section("Что сделал игрок", event)
      )
    });
  } catch (error) {
    if (!error.badFormat && !(error instanceof LimitError)) throw error;
    item.notices.push(error.message);
    return { task: "", arrivals: new Map(), happened: "" };
  }
  state.plot = plan.plot.trim().slice(0, 1200) || state.plot;
  state.current = plan.scene.trim().slice(0, 700) || state.current;
  for (const task of plan.tasks.slice(0, 3)) {
    if (task.npc_id !== "none" && task.npc_id !== addressed?.id) assignTask(state, { npc: task.npc_id, what: task.what, minutes: task.minutes });
  }
  for (const item of plan.later.slice(0, 3)) {
    if (item.in_minutes > 0) scheduleEvent(state, { at: state.game.timeMinutes + item.in_minutes, text: item.what });
  }

  for (const place of (plan.new_place ?? []).slice(0, 1)) {
    const added = addPlace(state.map, { ...place, from: state.map.here });
    if (added.ok) item.notices.push(`На карте новое место: ${added.node.name}`);
  }

  const room = () => presentNpcs(state).map((c) => c.id);
  const scene = (id, text) => {
    beats.push({ id, lines: [], required: true, facts: text, plain: text });
    ctx.events.push({ text: `${clock(state)} ${text}`, ids: room() });
  };
  const happened = plan.event.trim();
  if (happened) scene("event", happened);

  for (const move of plan.leave.slice(0, MAX_MOVES)) {
    const npc = present.find((c) => c.id === move.npc_id);
    if (!npc || npc.id === addressed?.id || !npcState(state, npc.id).present) continue; // собеседника игрока мастер не уводит
    const how = move.how.trim() || `${npc.name} уходит.`;
    scene("leave", how); // уходящий ещё в зале и знает, как он ушёл
    moveInScene(ctx, "npc_leave", npc.id, how);
    npcState(state, npc.id).holdUntil = state.game.timeMinutes + HOLD; // расписание не вернёт его тут же
  }

  const arrivals = new Map();
  const entering = [...plan.enter];
  for (const proposal of moves && canGenerate(state) ? (plan.new_npc ?? []).slice(0, 1) : []) {
    const made = createNpc(state, ctx.canon, proposal);
    if (!made.ok) { item.notices.push(`Новый персонаж отклонён: ${made.error}`); continue; }
    if (state.cast.archived.includes(made.id) || present.some((c) => c.id === made.id)) continue;
    if (!absent.includes(made.id)) absent.push(made.id);
    if (!made.reused) {
      ctx.canon = withCast(ctx.canon, state);
      item.notices.push(`Новый персонаж: ${state.cast.cards[made.id].name}`);
    }
    entering.unshift({ npc_id: made.id, how: "" });
  }
  for (const move of entering.slice(0, MAX_MOVES)) {
    if (!absent.includes(move.npc_id) || arrivals.has(move.npc_id)) continue;
    if (!moveInScene(ctx, "npc_enter", move.npc_id, move.how || "входит в зал").ok) continue;
    const npc = findCharacter(state.characters, move.npc_id);
    npcState(state, npc.id).holdUntil = state.game.timeMinutes + HOLD;
    const how = move.how.trim() || `${npc.name} появляется.`;
    scene("enter", how); // что было до прихода, новенький не знает
    arrivals.set(npc.id, `Ты только что появился здесь. ${how}`);
  }
  return { task: plan.director_task.trim(), arrivals, happened };
}

const BACKGROUND_EVENTS = 3;

/** Фоновая жизнь: занятые своим NPC и посетители. Печатается дословно, нарратор это не переписывает. */
async function runBackground(ctx, { event }) {
  const { state, canon, caller, beats, item } = ctx;
  const busy = new Set(beats.filter((b) => b.npc).map((b) => b.npc.id));
  const extras = presentNpcs(state).filter((c) => !busy.has(c.id) && c.id !== ctx.addressedId && !activeTask(state, c.id));
  const earlier = state.messages.filter((m) => m !== item && m.background).slice(-2).map((m) => m.background).join("\n");
  if (!extras.length && nodeById(state.map, state.map.here).type !== "таверна") return; // оживлять некого
  let answer;
  try {
    answer = await caller.call("background", {
      reserve: caller.tail(),
      schema: SCHEMAS.background({ who: extras.map((c) => c.id) }),
      user: compose(
        section("Место", situation(state)),
        section("Персонажи на фоне", extras.map((c) => `${c.name} (id ${c.id}): ${[shortCard(cardFor(canon, c)), cardFor(canon, c).speech?.split("\n")[0], ...stateLines(state, c.id)].filter(Boolean).join("; ")}`).join("\n") || "никого, только посетители (crowd)"),
        section("Уже было на фоне", earlier),
        section("Заметное событие в зале", event)
      )
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    item.notices.push(`Фон пропущен: ${error.message}`);
    return;
  }
  const blocks = [];
  const facts = [];
  for (const entry of answer.events.slice(0, BACKGROUND_EVENTS)) {
    const npc = extras.find((c) => c.id === entry.who);
    if (entry.who !== "crowd" && !npc) continue;
    const action = entry.action.replace(/:::/g, "").trim();
    // те же правила, что и для нарратора: чужой язык, слова за игрока, цифры механики
    const shown = action && !checkNarration([{ id: "x" }], new Map([["x", action]])).length ? action : "";
    if (shown && !npc) blocks.push({ type: "narration", content: `*${shown.replace(/\*/g, "")}*` });
    const speech = entry.speech.replace(/:::/g, "").split("\n").map((l) => l.trim().replace(/^[—–-]\s*/, "")).filter(Boolean).slice(0, 6).join("\n");
    const said = speech && (entry.song ? `♪ ${speech} ♪` : `«${speech}»`);
    if (npc && (shown || said)) blocks.push({ type: "npc_dialogue", speakerId: npc.id, name: cleanName(npc.name), content: [shown, said].filter(Boolean).join(entry.song ? "\n" : " ") });
    else if (!npc && speech) blocks.push({ type: "narration", content: `*Кто-то в зале: «${speech}»*` });
    if (action || speech) facts.push([npc?.name ?? "Посетители", action, speech && `«${speech.replace(/\n/g, " / ")}»`].filter(Boolean).join(": "));
  }
  if (!blocks.length) return;
  blocks.forEach((b) => { b.bg = true; }); // интерфейс сворачивает фон отдельно
  item.background = clip(facts.join("\n"), 500);
  ctx.events.push({ text: `На фоне: ${item.background}`, ids: presentNpcs(state).map((c) => c.id), background: true });
  beats.push({ id: "background", fixed: blocks, lines: [], required: false, facts: `На фоне: ${item.background}` });
  ctx.publish();
}

/** Нарратор по готовым блокам; нарушения возвращаются ему на доработку. */
async function narrate(ctx) {
  const { state, canon, caller, item } = ctx;
  // фон и блоки NPC уже готовы и печатаются как есть
  const beats = ctx.beats.filter((b) => !b.fixed && (!b.own || b.outcome)).map((b) => (b.outcome ? { ...b, facts: b.outcome, speech: "" } : b));
  if (!beats.length) return { texts: new Map(), problems: [] };
  const { limits, verifier } = state.pipeline;
  const user = compose(
    canon.rules.length && section("Правила таверны (обязательны)", canon.rules.join("\n")),
    section("Место", situation(state)),
    `Персонаж игрока: ${ctx.hero} (обращайся «ты»).`,
    masterNotes(state),
    section("Недавно (не повторяй эти фразы)", recentHistory(state, ctx.message, 2)),
    section("Блоки по порядку", beats.map((b) => `[${b.id}] ${b.facts}`).join("\n"))
  );
  const schema = SCHEMAS.narrator({ beats: beats.map((b) => b.id) });
  const toMap = (answer) => new Map(answer.blocks.map((b) => [b.beat, b.text.trim()]));
  let texts = new Map();
  let problems = [];
  let note = "";
  for (let round = 0; round <= limits.retries; round++) {
    if (!caller.canSpend()) break;
    try {
      // повтор из-за формата не должен съедать место проверки
      texts = toMap(await caller.call("narrator", { schema, reserve: verifier ? 1 : 0, user: note ? `${user}\n\n${note}` : user, ...(round ? { stage: "Бьём поэта за ошибки" } : {}) }));
    } catch (error) {
      if (!error.badFormat && !(error instanceof LimitError)) throw error;
      item.notices.push(error.message);
      break;
    }
    problems = checkNarration(beats, texts);
    if (!problems.length && verifier && caller.canSpend()) {
      try {
        const checked = await caller.call("verifier", {
          schema: SCHEMAS.verifier({ beats: beats.map((b) => b.id) }),
          user: beats.map((b) => `[${b.id}] Факты: ${b.facts}\nТекст: ${texts.get(b.id) ?? ""}`).join("\n\n")
        });
        problems = checked.problems;
      } catch (error) {
        if (error.name === "AbortError") throw error;
        item.notices.push(error.message);
      }
    }
    item.stages.push({ stage: "check", label: "Проверка движком", attempt: round + 1, parsed: problems.length ? clip(problems) : "нарушений не найдено" });
    if (!problems.length) break;
    note = `Исправь и верни все блоки заново. Нарушения:\n${problems.map((p) => `[${p.beat}] ${p.issue}`).join("\n")}`;
  }
  return { texts, problems };
}

const BATCH_LIMIT = 10;

/**
 * Летописец — единственный этап, который пишет и меняет заметки. Вызывается после ответа,
 * когда накопилось notesEvery неразобранных сообщений, и не раньше пятого. Сбой не портит ход.
 */
async function chronicle(ctx) {
  const { state, caller, item, hero } = ctx;
  const recorded = state.messages.filter((m) => m.role === "assistant" && m.record);
  const pending = recorded.filter((m) => !m.noted);
  if (!state.pipeline.chronicler || recorded.length < FIRST_RUN || pending.length < state.pipeline.notesEvery) return;
  const batch = pending.filter((m) => m.record.facts).slice(-BATCH_LIMIT);
  if (!batch.length) { pending.forEach((m) => { m.noted = true; }); return; }

  const turns = batch.flatMap((m) => (m.record.parts ?? [m.record]).map((part) => ({ ...part, turnId: m.turnId })));
  const witnesses = [...new Set(turns.flatMap((t) => t.present))].map((id) => state.characters.find((c) => c.id === id)).filter(Boolean);
  const allowed = [GENERAL, MASTER, ...witnesses.map((c) => c.id)];
  const known = byPriority(state.notes.filter((n) => n.owners.some((o) => allowed.includes(o)))).slice(0, 20);
  const shown = new Set(known.map((n) => n.id));
  const nameOf = (id) => witnesses.find((c) => c.id === id)?.name ?? id;
  try {
    const answer = await caller.call("chronicler", {
      unlimited: true,
      schema: SCHEMAS.chronicler({ ids: [...shown], owners: allowed }),
      user: compose(
        section("Участники", [`${hero} — персонаж игрока`, ...witnesses.map((c) => `${c.name} (id ${c.id})`)].join("\n")),
        section("Существующие заметки", known.map((n) => `id=${n.id} [${n.priority}] знают: ${n.owners.join(", ")} — ${n.text}`).join("\n") || "пока нет"),
        section("Ходы по порядку", turns.map((t, i) => [
          `### Ход ${i + 1}. ${t.time}`,
          `Свидетели: ${t.unnoticed ? "никого, действие не заметили" : t.present.map(nameOf).join(", ") || "никого из NPC"}`,
          `Слова или действие игрока (${hero}): ${t.player}`,
          t.facts
        ].join("\n")).join("\n\n"))
      )
    });
    const done = applyNoteOps(state, answer.notes, { shown, turns });
    pending.forEach((m) => { m.noted = true; });
    item.stages.push({ stage: "check", label: "Заметки", attempt: 1, parsed: done.join("\n") || "изменений нет" });
  } catch (error) {
    item.notices.push(error.name === "AbortError" ? "Летописец остановлен — заметки не обновлены" : `Заметки не обновлены: ${error.message}`);
  }
}

/** Вёрстка: разметку и порядок задаёт код, поэтому формат не может сломаться. */
export function layout(beats, texts) {
  const blocks = [];
  for (const beat of beats) {
    if (beat.fixed) { blocks.push(...beat.fixed); continue; }
    blocks.push(...beat.lines);
    let text = texts.get(beat.id) ?? "";
    // строки-реплики в повествовании не выводятся: речь NPC уже есть отдельным блоком
    text = text.split("\n").filter((l) => !DASH_LINE.test(l)).join("\n").replace(/:::/g, "").trim();
    if (!beat.npc) {
      if (!text && beat.fallback !== false) text = beat.plain ?? "";
      if (text) blocks.push({ type: "narration", content: text });
      continue;
    }
    // всё от NPC — в его блоке: действия обычным текстом, речь в кавычках
    const own = [beat.action, beat.speech && `«${beat.speech}»`].filter(Boolean).join(" ");
    if (own) blocks.push({ type: "npc_dialogue", speakerId: beat.npc.id, name: cleanName(beat.npc.name), content: own });
    if (beat.outcome && text) blocks.push({ type: "narration", content: text });
  }
  return blocks;
}

/**
 * Один игровой ход. item — сообщение мастера в state.messages.
 * request({messages, schema, model, temperature, maxTokens}) -> {content, reasoning, usage}
 */
export async function runPipeline({ state, item, turn = null, canon = { cards: [], rules: [] }, request, onStage = () => {}, onChange = () => {}, toolOptions = {} }) {
  item.blocks = [];
  item.notices = [];
  item.stages = [];
  item.apiTurns = [];
  item.reasoning = "";
  if (turn) setTurnStatus(state, turn, "generating");

  const hero = playerName(state.characters);
  const userText = [...state.messages].reverse().find((m) => m.role === "user" && m.turnId === item.turnId)?.content
    ?? [...state.messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const beats = [];
  canon = withCast(canon, state);
  const caller = createCaller({ state, item, request, onStage });
  const ctx = {
    state, item, canon, caller, beats, hero, message: item, userText,
    heroKnown: `персонаж игрока${heroLooks(state) ? ` (${heroLooks(state)})` : ""}; его имя и прошлое тебе известны только из сцены и твоей памяти`,
    toolOptions: { ...toolOptions, turnId: turn?.id },
    events: [], npcCalls: { primary: 0, total: 0, maxDepth: 0, failed: 0 },
    publish() { show(layout(beats, new Map())); }
  };
  const show = (blocks) => {
    item.blocks = blocks;
    item.content = serializeBlocks(blocks.filter((b) => b.type !== "tool_result"), state.characters);
    onChange();
  };
  const finish = (blocks) => {
    show(blocks);
    if (item.content) item.apiTurns.push({ role: "assistant", content: item.content });
    if (turn) setTurnStatus(state, turn, "completed");
    onChange();
  };

  const guard = guardTurn(state, userText, toolOptions.rng);
  ctx.toolOptions.rng = guard.rng;
  delete item.events;
  let committed = false;

  try {
    let present = presentNpcs(state);
    item.presentIds = [];
    const targets = [...present.map((c) => c.id), ...objects(state).map((e) => e.id)];
    const claim = await caller.call("interpreter", {
      reserve: 1,
      schema: SCHEMAS.interpreter({
        targets, places: state.map.nodes.filter((n) => !n.hidden && n.id !== state.map.here).map((n) => n.id),
        items: reachable(state).map((i) => i.uid)
      }),
      user: compose(
        section("Место", situation(state)),
        section("Присутствуют", present.map((c) => `${c.name} (id ${c.id})`).join("\n") || "никого"),
        section("Места (id для move_to)", state.map.nodes.filter((n) => !n.hidden && n.id !== state.map.here).map((n) => `${n.id} — ${n.name}`).join("\n")),
        section("Вещи под рукой (id для item)", reachable(state).map((i) => `${i.uid} — ${typeOf(state, i.type).name}${i.holder === "c:player" ? " (у игрока)" : ""}`).join("\n")),
        masterNotes(state),
        section("Недавно", recentHistory(state, item, 2)),
        section(`Сообщение игрока (${hero})`, userText)
      )
    });

    // Вопрос, намерение или реплика вне игры: ни бросков, ни NPC, ни движения времени.
    if (["question", "ooc", "intention"].includes(claim.kind)) {
      const reply = await caller.call("answer", {
        settings: "narrator", stage: "Мастер отвечает", label: "Ответ мастера",
        schema: SCHEMAS.answer(),
        user: compose(section("Место", situation(state)), masterNotes(state), section("Недавно", recentHistory(state, item, 4)), section("Игрок пишет", userText))
      });
      item.events = []; // разговор вне игры никто из NPC не слышал
      item.record = { player: clip(userText, 600), facts: "", present: [], unnoticed: false, time: clock(state) };
      guard.commit();
      committed = true;
      finish([{ type: "master_text", content: reply.answer.trim() }]);
      await chronicle(ctx);
      return onChange();
    }

    // Разрешение действия.
    let addressed = present.find((c) => c.id === claim.target_id)
      ?? (claim.target_id === "none" ? namedNpc(userText, present) : null);
    const resolved = claim.kind === "action"
      ? resolveAction(state, {
        actor: hero, who: "player", needsCheck: claim.needs_check, auto: claim.auto, characteristic: claim.characteristic,
        difficulty: claim.difficulty, harm: claim.harm,
        target: claim.target_id === "none" ? null : claim.target_id
      }, ctx.toolOptions)
      : { outcome: "success", lines: [], facts: [] };
    const summary = claim.summary.trim() || userText;

    // Переход и вещи: выполняет движок и только после удачного действия; отказ — такой же факт хода.
    let trip = null, departed = null;
    const act = claim.kind === "action" && succeeded(resolved.outcome);
    const doWorld = (tool, run) => {
      try {
        const text = run();
        resolved.facts.push(text);
        resolved.lines.push({ type: "tool_result", tool, content: text, ok: true });
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        resolved.facts.push(`${error.message}.`);
        resolved.lines.push({ type: "tool_result", tool, content: `✗ ${error.message}`, ok: false });
      }
    };
    if (act && claim.item_action && claim.item_action !== "none" && claim.item !== "none") {
      doWorld("item", () => itemAction(state, { action: claim.item_action, item: claim.item, target: claim.target_id }));
    }
    if (act && claim.move_to && claim.move_to !== "none") {
      const left = { from: nodeById(state.map, state.map.here).name, ids: present.map((c) => c.id) };
      doWorld("travel", () => {
        trip = travel(state, claim.move_to, { rng: guard.rng });
        departed = left;
        return trip.facts.join(" ");
      });
      if (trip) {
        present = presentNpcs(state);
        addressed = present.find((c) => c.id === claim.target_id) ?? null;
        ctx.events.push({ text: `${clock(state)} ${hero} уходит: ${departed.from} → ${nodeById(state.map, trip.arrived).name}.`, ids: departed.ids });
      }
    }
    const event = claim.kind === "speech"
      ? `${hero} говорит: «${clip(userText, 500)}»`
      : `${summary} ${resolved.facts.join(" ")}`;
    beats.push({
      id: "player", speechOnly: claim.kind === "speech", lines: resolved.lines, required: claim.kind === "action",
      facts: claim.kind === "speech" ? `${hero} что-то сказал (его слова уже напечатаны, не повторяй). Опиши только, как это прозвучало для окружающих, или верни пустую строку.` : `${event}`,
      plain: claim.kind === "action" ? `${summary} (${OUTCOMES[resolved.outcome]})` : "",
      fallback: claim.kind === "action"
    });
    ctx.publish();

    // Шёпот слышит только собеседник; удачное незаметное действие не замечает никто.
    const whisper = claim.kind === "speech" && claim.hidden && addressed ? addressed.id : null;
    const unnoticed = !whisper && claim.hidden && succeeded(resolved.outcome);
    ctx.whisper = whisper;
    ctx.addressedId = addressed?.id;
    ctx.events.push({
      text: whisper ? `${event} (шёпотом, слышишь только ты)` : event, player: true,
      ids: whisper ? [whisper] : unnoticed ? [] : present.map((c) => c.id),
      private: Boolean(whisper), hidden: unnoticed,
      about: addressed ? [addressed.id] : [],
      hurt: claim.harm !== "none" && succeeded(resolved.outcome) && claim.target_id !== "none" ? [claim.target_id] : []
    });

    if (state.pipeline.master && !caller.canSpend(caller.tail() + 1)) caller.refuse("master");
    const master = state.pipeline.master && caller.canSpend(caller.tail() + 1)
      ? await runMaster(ctx, { event: unnoticed ? `${event} (никто этого не заметил)` : whisper ? `${event} (шёпотом, слышит только ${addressed.name})` : event, addressed })
      : { task: "", arrivals: new Map(), happened: "" };
    ctx.publish();

    // ушедшие не реагируют, пришедшие — реагируют на своё появление
    const now = presentNpcs(state);
    const actors = whisper ? now.filter((c) => c.id === whisper) : unnoticed ? now.filter((c) => master.arrivals.has(c.id)) : now;
    if (actors.length) {
      const seen = [unnoticed ? "" : event, master.happened].filter(Boolean).join(" ");
      // обратились к кому-то одному и никому не угрожают — отвечает он, остальные заняты своим
      const only = addressed && actors.some((c) => c.id === addressed.id) && (claim.kind === "speech" || claim.harm === "none");
      const plan = only
        ? { reactions: [{ npc_id: addressed.id, order: 1, task: master.task }] }
        : await direct(ctx, { event: seen || [...master.arrivals.values()].join(" "), addressed, present: actors, masterTask: master.task });
      await runActors(ctx, { reactions: plan.reactions, present: actors, event: whisper ? `${event} (шёпотом, только тебе)` : seen, arrivals: master.arrivals, by: only ? "обращение игрока" : "режиссёр" });
    }
    if (state.pipeline.background && !caller.canSpend(caller.tail())) caller.refuse("background");
    if (state.pipeline.background && caller.canSpend(caller.tail())) {
      await runBackground(ctx, { event: [claim.kind === "action" && !unnoticed ? event : "", master.happened].filter(Boolean).join(" ") });
    }

    const { texts, problems } = await narrate(ctx);
    if (!texts.size && beats.some((b) => !b.fixed && (!b.own || b.outcome))) item.notices.push("Нарратор не ответил — показаны сухие факты хода");
    else if (problems.length) item.notices.push(`Проверка: остались нарушения (${problems.map((p) => p.issue).join("; ")})`);

    if (state.toolSettings.enabled) {
      const time = executeTool(state, { tool: "advance_time", args: { minutes: trip?.minutes ?? durationOf(claim) } }, { ...ctx.toolOptions, source: "движок" });
      if (!time.ok) item.notices.push(summarize(time));
    }
    // мир догоняет новое время: события, конец задач, расписания — без запросов к модели
    const passed = advanceWorld(state, { move: (id, present, reason) => moveInScene(ctx, present ? "npc_enter" : "npc_leave", id, reason).ok });
    for (const hit of tickEffects(state)) {
      const room = presentNpcs(state).map((c) => c.id);
      const isPlayer = state.game.entities.some((e) => e.id === hit.id && e.kind === "player");
      passed.push({ text: hit.text, ids: isPlayer || room.includes(hit.id) ? room : [hit.id] });
    }
    ctx.events.push(...passed);
    commitMemories(state, ctx.events, { turnId: item.turnId });
    item.events = ctx.events.map(({ text, ids }) => ({ text: clip(text, 400), ids }));
    item.presentIds = witnessesOf(ctx.events);
    item.record = turnRecord(ctx.events, { player: userText, time: clock(state) });
    if (caller.refused.length) item.notices.push(`Лимит запросов за ход (${state.pipeline.limits.llmCalls}): пропущено — ${caller.refused.map((r) => ROLES[r]?.title ?? r).join(", ")}`);
    if (claim.kind === "action") addStory(state, `${clock(state)} ${summary} ${resolved.facts.join(" ")}`);
    const calls = ctx.npcCalls;
    if (calls.total) item.stages.push({ stage: "check", label: "Вызовы NPC", attempt: 1, calls, parsed: `первичных ${calls.primary}, всего ${calls.total}, максимальная глубина ${calls.maxDepth}, ошибок ${calls.failed}` });
    guard.commit();
    committed = true;
    finish([...layout(beats, texts), ...passed.map((e) => ({ type: "narration", content: e.text }))]);
    await chronicle(ctx);
    onChange();
  } catch (error) {
    if (committed) throw error; // ход уже применён, сбой случился после него
    // Мир возвращается к началу хода; то, что успело напечататься, остаётся только на экране.
    show(beats.length ? layout(beats, new Map()) : item.blocks);
    item.notices.push(guard.fail(error));
    discardTurn(state, item);
    if (turn) setTurnStatus(state, turn, error.name === "AbortError" || error.interrupted ? "interrupted" : "error");
    onChange();
    throw error;
  }
}
