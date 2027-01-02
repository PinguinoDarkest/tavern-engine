// Этап 9.7а: журнал событий и знаний. Событие — что произошло в мире; Knowledge — что узнал конкретный персонаж.
// Пока не подключён к конвейеру: здесь только контракты, проверка, перенос старой памяти и очистка.
// Не путать с state.journal (журнал инструментов) и campaign/ledger.js (общий мир).

export const MEMORY_VERSION = 1;
export const EVENT_LIMIT = 400; // мягкий: защищённое не вытесняется
export const TYPES = ["action", "speech", "movement", "check", "world", "interaction", "atmosphere", "pass", "legacy"];
export const SOURCES = ["player", "npc", "master", "world", "engine"];
export const LEVELS = ["vague", "something", "action", "full"]; // по возрастанию подробности
export const CERTAINTY = ["rumor", "told", "witnessed"];
export const OWN_CHANNELS = ["participant", "saw", "heard", "legacy"]; // из первых рук
export const TOLD_CHANNELS = ["told", "read"];
export const KNOWS = ["actor", "action", "target", "item", "words"];
const SIZES = ["small", "ordinary", "large"];
const SOUNDS = ["none", "voice", "cry", "crash", "music", "other"];
const TEXT = 601; // нынешняя память режется до 600 знаков и получает «…»
const PROTECT = { recent: 8, important: 24, weight: 3 }; // как нынешние MEMORY_LIMIT, LONG_LIMIT и порог долгой памяти
const REJECTED_LIMIT = 20;

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" && v ? v : null);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, TEXT) : null);
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === "string" && x))];
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
const int = (v, fallback, min, max) => (Number.isInteger(v) ? Math.max(min, Math.min(max, v)) : fallback);
const time = (v) => (Number.isFinite(v) ? v : null);

export const emptyMemory = () => ({ v: MEMORY_VERSION, seq: 0, migrated: false, events: [], knowledge: [], rejected: [] });

/** Одна запись на персонажа, событие и первоисточник. */
export const knowledgeKey = (k) => JSON.stringify([k.holderId, k.eventId, k.originId]);

/** Проверенное событие или строка с причиной отказа. */
export function checkEvent(raw) {
  if (!isObject(raw)) return "событие не объект";
  if (!str(raw.id)) return "у события нет id";
  if (!TYPES.includes(raw.type)) return `неизвестный тип события: ${raw.type}`;
  const parts = isObject(raw.parts) ? raw.parts : {};
  if (!text(parts.full)) return "у события нет описания parts.full";
  const where = isObject(raw.where) ? raw.where : {};
  const sight = isObject(raw.sight) ? raw.sight : {};
  const sound = isObject(raw.sound) ? raw.sound : {};
  return {
    id: raw.id, seq: int(raw.seq, 0, 0, Number.MAX_SAFE_INTEGER), turnId: str(raw.turnId), time: time(raw.time),
    type: raw.type, source: oneOf(raw.source, SOURCES, "engine"),
    actorId: str(raw.actorId), targetIds: ids(raw.targetIds), itemIds: ids(raw.itemIds), outcome: str(raw.outcome),
    parts: { full: text(parts.full), bare: text(parts.bare), words: text(parts.words) },
    where: { node: str(where.node), zone: str(where.zone) },
    sight: { visible: sight.visible !== false, size: oneOf(sight.size, SIZES, "ordinary") },
    sound: { loudness: int(sound.loudness, 0, 0, 5), kind: oneOf(sound.kind, SOUNDS, "none") },
    stealth: isObject(raw.stealth) ? { exposure: int(raw.stealth.exposure, 0, 0, 3) } : null,
    causedBy: ids(raw.causedBy), replyTo: str(raw.replyTo), mentions: ids(raw.mentions)
  };
}

/** Проверенное знание или строка с причиной отказа. events — Map id → событие. */
export function checkKnowledge(raw, events) {
  if (!isObject(raw)) return "знание не объект";
  if (!str(raw.holderId) || !str(raw.originId)) return "нет holderId или originId";
  const event = events.get(raw.eventId);
  if (!event) return `нет события ${raw.eventId}`;
  if (event.type === "pass") return "отметка паса никому не раздаётся";
  if (event.type === "atmosphere") return "атмосфера в знания не записывается";
  const channels = ids(raw.channels).filter((c) => OWN_CHANNELS.includes(c) || TOLD_CHANNELS.includes(c));
  if (!channels.length) return "не указан канал";
  const own = channels.every((c) => OWN_CHANNELS.includes(c));
  if (!own && !channels.every((c) => TOLD_CHANNELS.includes(c))) return "своё восприятие и пересказ смешаны в одной записи";
  const given = ids(raw.channels);
  if (event.type === "legacy" ? given.length !== 1 || given[0] !== "legacy" : given.includes("legacy")) return "у перенесённой памяти канал только legacy, у остальных событий его нет";
  const hops = int(raw.hops, 0, 0, 1000);
  if (own && (raw.originId !== raw.holderId || hops !== 0 || raw.certainty !== "witnessed")) return "своё восприятие: originId — сам персонаж, hops 0, witnessed";
  if (!own && (raw.originId === raw.holderId || hops < 1 || !["told", "rumor"].includes(raw.certainty))) return "пересказ: чужой originId, hops от 1, told или rumor";
  if (channels.includes("told") && !str(raw.fromId)) return "пересказ без рассказчика";
  const knows = isObject(raw.knows) ? raw.knows : {};
  return {
    holderId: raw.holderId, eventId: raw.eventId,
    learnedSeq: int(raw.learnedSeq, 0, 0, Number.MAX_SAFE_INTEGER), learnedAt: time(raw.learnedAt),
    channels, knows: Object.fromEntries(KNOWS.map((key) => [key, knows[key] === true])),
    level: oneOf(raw.level, LEVELS, "something"), certainty: raw.certainty,
    originId: raw.originId, fromId: own ? null : str(raw.fromId),
    viaEventId: !own && events.has(raw.viaEventId) ? raw.viaEventId : null,
    hops, weight: int(raw.weight, 2, 1, 5)
  };
}

/** Перенесённую память помнит только один персонаж — её владелец. */
const foreignLegacy = (records, record, events) => events.get(record.eventId).type === "legacy"
  && records.some((k) => k.eventId === record.eventId && k.holderId !== record.holderId);

const eventMap = (memory) => new Map(memory.events.map((e) => [e.id, e]));

/** Записывает событие; номер и id назначает журнал. */
export function addEvent(memory, fields) {
  const seq = memory.seq + 1;
  const event = checkEvent({ ...fields, id: `ev${seq}`, seq });
  if (typeof event === "string") throw new Error(event);
  memory.seq = seq;
  memory.events.push(event);
  return event;
}

/**
 * Единственный способ добавить знание. Повтор того же первоисточника не создаёт записи:
 * подробности дополняются, происхождение меняется только на строго более короткий путь, достоверность не растёт.
 */
export function addKnowledge(memory, fields) {
  const learnedSeq = memory.seq + 1;
  const events = eventMap(memory);
  const record = checkKnowledge({ ...fields, learnedSeq }, events);
  if (typeof record === "string") throw new Error(record);
  if (foreignLegacy(memory.knowledge, record, events)) throw new Error("перенесённая память принадлежит другому персонажу");
  const key = knowledgeKey(record);
  const old = memory.knowledge.find((k) => knowledgeKey(k) === key);
  if (!old) {
    memory.seq = learnedSeq;
    memory.knowledge.push(record);
    return record;
  }
  merge(old, record);
  return old;
}

function merge(old, next) {
  for (const key of KNOWS) old.knows[key] ||= next.knows[key];
  old.channels = [...new Set([...old.channels, ...next.channels])];
  if (LEVELS.indexOf(next.level) > LEVELS.indexOf(old.level)) old.level = next.level;
  old.weight = Math.max(old.weight, next.weight);
  if (CERTAINTY.indexOf(next.certainty) < CERTAINTY.indexOf(old.certainty)) old.certainty = next.certainty;
  if (next.hops < old.hops) Object.assign(old, { hops: next.hops, fromId: next.fromId, viaEventId: next.viaEventId });
}

/**
 * Загрузка из сохранения. Никогда не бросает исключение: негодное пропускается и перечисляется в problems,
 * а первые отвергнутые записи остаются в memory.rejected, чтобы не пропасть молча.
 */
export function normalizeMemory(saved) {
  const memory = emptyMemory();
  const problems = [];
  if (saved === undefined) return { memory, problems };
  if (!isObject(saved)) return { memory, problems: ["state.memory не объект"] };
  const rejected = Array.isArray(saved.rejected) ? saved.rejected.filter(isObject).slice(0, REJECTED_LIMIT) : [];
  const reject = (reason, record) => {
    problems.push(reason);
    if (rejected.length < REJECTED_LIMIT) rejected.push({ reason, record });
  };
  memory.migrated = saved.migrated === true;
  const events = new Map();
  for (const raw of Array.isArray(saved.events) ? saved.events : []) {
    const event = checkEvent(raw);
    if (typeof event === "string") reject(event, raw);
    else if (events.has(event.id)) reject(`повтор события ${event.id}`, raw);
    else events.set(event.id, event);
  }
  memory.events = [...events.values()];
  scrubReferences(memory, events, problems);
  const seen = new Map();
  for (const raw of Array.isArray(saved.knowledge) ? saved.knowledge : []) {
    const record = checkKnowledge(raw, events);
    if (typeof record === "string") { reject(record, raw); continue; }
    if (foreignLegacy([...seen.values()], record, events)) { reject("перенесённая память принадлежит другому персонажу", raw); continue; }
    if (raw.viaEventId && !record.viaEventId) problems.push(`ссылка на разговор ${raw.viaEventId} очищена`);
    const old = seen.get(knowledgeKey(record));
    if (old) { merge(old, record); problems.push("две записи одного знания объединены"); }
    else seen.set(knowledgeKey(record), record);
  }
  memory.knowledge = [...seen.values()];
  memory.seq = [...memory.events.map((e) => e.seq), ...memory.knowledge.map((k) => k.learnedSeq)]
    .reduce((max, n) => Math.max(max, n), int(saved.seq, 0, 0, Number.MAX_SAFE_INTEGER));
  memory.rejected = rejected;
  return { memory, problems };
}

/** Убирает из событий ссылки на события, которых нет. */
function scrubReferences(memory, events, problems = []) {
  for (const event of memory.events) {
    for (const key of ["causedBy", "mentions"]) {
      const kept = event[key].filter((id) => events.has(id));
      if (kept.length !== event[key].length) problems.push(`в ${event.id} очищены ссылки ${key}`);
      event[key] = kept;
    }
    if (event.replyTo && !events.has(event.replyTo)) { problems.push(`в ${event.id} очищена ссылка replyTo`); event.replyTo = null; }
  }
}

/** Знания, на которых держится память: вытеснять их и их события нельзя. */
export function protectedRecords(memory) {
  const holders = new Map();
  for (const record of memory.knowledge) {
    if (!holders.has(record.holderId)) holders.set(record.holderId, []);
    holders.get(record.holderId).push(record);
  }
  const keep = new Set();
  for (const [holder, records] of holders) {
    const recent = [...records].sort((a, b) => b.learnedSeq - a.learnedSeq);
    for (const r of recent.slice(0, PROTECT.recent)) keep.add(r);
    if (holder === "player") continue;
    for (const r of recent.filter((k) => k.weight >= PROTECT.weight).sort((a, b) => b.weight - a.weight).slice(0, PROTECT.important)) keep.add(r);
  }
  return keep;
}

/**
 * Очистка сверх лимита. Событие с хотя бы одной защищённой записью (или из текущего хода) остаётся.
 * Первыми уходят наименее важные, из равных — самые старые, вместе со своими знаниями и ссылками на них.
 */
export function prune(memory, { turnId = null, limit = EVENT_LIMIT } = {}) {
  const excess = memory.events.length - limit;
  if (excess <= 0) return { removed: 0, over: 0 };
  const kept = new Set([...protectedRecords(memory)].map((r) => r.eventId));
  const weight = new Map();
  for (const r of memory.knowledge) weight.set(r.eventId, Math.max(weight.get(r.eventId) ?? 0, r.weight));
  const drop = new Set(memory.events
    .filter((e) => !kept.has(e.id) && !(turnId && e.turnId === turnId))
    .sort((a, b) => (weight.get(a.id) ?? 0) - (weight.get(b.id) ?? 0) || a.seq - b.seq)
    .slice(0, excess).map((e) => e.id));
  memory.events = memory.events.filter((e) => !drop.has(e.id));
  memory.knowledge = memory.knowledge.filter((k) => !drop.has(k.eventId));
  const events = eventMap(memory);
  scrubReferences(memory, events);
  for (const record of memory.knowledge) if (record.viaEventId && !events.has(record.viaEventId)) record.viaEventId = null;
  return { removed: drop.size, over: Math.max(0, memory.events.length - limit) };
}

const everything = { actor: true, action: true, target: true, item: true, words: true };

/** Старая память одного NPC по порядку: сначала только долгая, затем недавняя (каждое повторение сохраняется). */
function legacyList(npc, problems, id) {
  const list = (key, title, textOf) => {
    const value = npc[key];
    if (value === undefined) return [];
    if (!Array.isArray(value)) { problems.push(`${id}: ${title} — не список`); return []; }
    return value.filter((entry) => {
      const full = textOf(entry);
      const ok = typeof full === "string" && full.trim() && full.trim().length <= TEXT;
      if (!ok) problems.push(`${id}: повреждённая запись (${title})`);
      return ok;
    });
  };
  const long = list("longTerm", "долгая память", (m) => (isObject(m) ? m.text : null));
  const recent = list("memories", "память", (m) => m);
  // сохранение укорачивает долгую запись до 600 знаков и теряет «…»: это та же память, а не вторая
  const same = (a, b) => a.trim().slice(0, 600) === b.trim().slice(0, 600);
  const unused = [...long];
  const fresh = recent.map((memory) => {
    const at = unused.findIndex((m) => same(m.text, memory));
    return at < 0 ? { text: memory } : { ...unused.splice(at, 1)[0], text: memory };
  });
  return [...unused.sort((a, b) => (a.time || 0) - (b.time || 0)), ...fresh];
}

/**
 * Перенос npc.memories и npc.longTerm — всё или ничего. Строится на копии и проверяется до замены; state.npcs не меняется.
 * При любой повреждённой исходной записи журнал остаётся прежним и migrated не ставится: после исправления можно повторить.
 * Повторный вызов после успеха ничего не делает. При подключении журнала (а3) вызывается один раз при загрузке.
 */
export function migrateLegacy(state) {
  if (state.memory?.migrated) return { memory: state.memory, added: 0, problems: [] };
  const { memory } = normalizeMemory(state.memory);
  const problems = [];
  const expected = [];
  const abort = () => ({ memory: state.memory, added: 0, problems });
  if (state.npcs !== undefined && !isObject(state.npcs)) { problems.push("список персонажей повреждён"); return abort(); }
  for (const [holderId, npc] of Object.entries(state.npcs ?? {})) {
    if (!isObject(npc)) { problems.push(`${holderId}: повреждённый персонаж`); continue; }
    for (const entry of legacyList(npc, problems, holderId)) {
      const event = addEvent(memory, { type: "legacy", source: "engine", turnId: entry.turnId, time: entry.time, parts: { full: entry.text } });
      addKnowledge(memory, {
        holderId, eventId: event.id, originId: holderId, channels: ["legacy"], knows: everything,
        level: "full", certainty: "witnessed", hops: 0, weight: int(entry.weight, 2, 1, 5), learnedAt: event.time
      });
      expected.push([holderId, event.id, text(entry.text)]);
    }
  }
  if (problems.length) return abort();
  const events = eventMap(memory);
  const known = new Set(memory.knowledge.map((k) => JSON.stringify([k.holderId, k.eventId])));
  const lost = expected.filter(([holder, id, full]) => events.get(id)?.parts.full !== full || !known.has(JSON.stringify([holder, id])));
  if (lost.length) return { memory: state.memory, added: 0, problems: [...problems, `перенос не прошёл проверку: потеряно ${lost.length}`] };
  memory.migrated = true;
  state.memory = memory;
  return { memory, added: expected.length, problems };
}
