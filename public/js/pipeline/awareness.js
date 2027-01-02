// 9.7а2: запись событий с получателями, обезличенное описание (bare), подробность (level), пересказ и выборка.
// К конвейеру пока не подключено.

import { addEvent, addKnowledge } from "./knowledge.js";
import { audience, perceive } from "./perception.js";

/** Наблюдаемое действие без автора, цели, предмета и исхода. Ключ передаёт тот, кто записывает событие. */
export const BARE = {
  attack: "замахивается", take: "что-то берёт", give: "что-то передаёт", drop: "что-то кладёт", use: "чем-то пользуется",
  equip: "что-то надевает или берёт в руки", leave: "уходит", enter: "появляется", speech: "что-то говорит"
};

const GENERIC = { cry: "слышен крик", crash: "слышен грохот", voice: "слышны голоса", music: "слышна музыка" };

const stems = (name) => String(name ?? "").toLowerCase().split(/[^\p{L}]+/u)
  .filter((w) => w.length >= 3).map((w) => (w.length > 3 ? w.slice(0, -1) : w));

/** bare годится, только если в нём нет имён участников и вещей, чисел, цитат и самих слов. Сомнение — null. */
export function safeBare(bare, { names = [], words = null } = {}) {
  if (!bare || /[\d«»"]/u.test(bare)) return null;
  const parts = bare.toLowerCase().split(/[^\p{L}]+/u);
  if (names.flatMap(stems).some((stem) => parts.some((w) => w.startsWith(stem)))) return null;
  if (words && bare.toLowerCase().includes(words.toLowerCase())) return null;
  return bare;
}

/** Подробность по тому, что известно. Без действия различие something / vague задаёт восприятие (faint). */
export function levelOf(event, knows, { faint = false } = {}) {
  if (knows.action) {
    const whole = (knows.actor || !event.actorId) && (knows.target || !event.targetIds.length)
      && (knows.item || !event.itemIds.length) && (knows.words || !event.parts.words);
    return whole ? "full" : "action";
  }
  return !faint && (knows.actor || knows.words) ? "something" : "vague";
}

const find = (memory, id) => memory.events.find((e) => e.id === id);

/**
 * Записывает событие и раздаёт знания тем, кто на месте сейчас.
 * deed — ключ BARE; names — имена участников и вещей для проверки bare; about, hurt — кому это важно.
 */
export function observe(memory, fields, { present = [], whisperTo = null, unnoticed = false, deed = null, names = [], about = [], hurt = [], background = false } = {}) {
  if (fields.type === "legacy") throw new Error("перенесённую память создаёт только перенос");
  const words = fields.parts?.words?.trim() || null;
  if (words && fields.parts.full?.includes(words)) throw new Error("слова хранятся только в parts.words, не в parts.full");
  const mentions = (fields.mentions ?? []).filter((id) => memory.knowledge.some((k) => k.holderId === fields.actorId && k.eventId === id));
  const bare = safeBare(BARE[deed] ?? null, { names, words });
  const event = addEvent(memory, { ...fields, mentions, parts: { full: fields.parts?.full, words, bare } });
  const records = [];
  if (event.type === "pass" || event.type === "atmosphere") return { event, records };
  for (const holderId of audience(event, { present, whisperTo, unnoticed })) {
    const seen = perceive(event, holderId);
    if (!seen) continue;
    records.push(addKnowledge(memory, {
      holderId, eventId: event.id, originId: holderId, channels: [seen.channel], knows: seen.knows,
      level: levelOf(event, seen.knows, seen), certainty: "witnessed", hops: 0, learnedAt: event.time,
      weight: hurt.includes(holderId) ? 5 : about.includes(holderId) ? 3 : background ? 1 : 2
    }));
  }
  return { event, records };
}

const PATH = { witnessed: 2, told: 1, rumor: 0 };

/** Одна версия события у персонажа: своё наблюдение, иначе с кратчайшим путём, при равенстве — достовернее и раньше. */
export function bestRecord(records) {
  return [...records].sort((a, b) => a.hops - b.hops || PATH[b.certainty] - PATH[a.certainty] || a.learnedSeq - b.learnedSeq)[0] ?? null;
}

const recordsOf = (memory, holderId, eventId) => memory.knowledge.filter((k) => k.holderId === holderId && k.eventId === eventId);

/**
 * Пересказ в разговоре speechId: говорящий передаёт то, на что сослался (mentions).
 * Получают только расслышавшие слова. Передаётся не больше, чем говорящий знал до этого разговора.
 */
export function retell(memory, speechId) {
  const speech = find(memory, speechId);
  if (!speech || speech.type !== "speech" || !speech.actorId) return [];
  const from = speech.actorId;
  const listeners = memory.knowledge.filter((k) => k.eventId === speech.id && k.holderId !== from && k.knows.words).map((k) => k.holderId);
  const out = [];
  for (const eventId of speech.mentions) {
    const event = find(memory, eventId);
    if (!event || event.type === "legacy") continue;
    const source = bestRecord(recordsOf(memory, from, eventId).filter((k) => k.learnedSeq < speech.seq));
    if (!source) continue;
    for (const to of listeners) {
      if (to === source.originId) continue; // своя история вернулась
      out.push(addKnowledge(memory, {
        holderId: to, eventId, originId: source.originId, fromId: from, viaEventId: speech.id, channels: ["told"],
        knows: { ...source.knows }, level: source.level, hops: source.hops + 1,
        certainty: source.certainty === "rumor" ? "rumor" : "told", learnedAt: speech.time,
        weight: event.targetIds.includes(to) || event.actorId === to ? 3 : 2
      }));
    }
  }
  return out;
}

/**
 * Текст события так, как его знает персонаж: только из того, что отмечено в knows.
 * full целиком — лишь когда известно всё; иначе bare или общая фраза, без цели и предмета.
 */
export function describe(event, record, nameOf = (id) => id) {
  const { knows } = record;
  const who = knows.actor && event.actorId ? nameOf(event.actorId) : null;
  const words = knows.words && event.parts.words ? `«${event.parts.words}»` : null;
  const whole = levelOf(event, { ...knows, words: true }) === "full"; // слова добавляются отдельно
  let body;
  if (event.type === "legacy" || whole) body = event.parts.full;
  else if (knows.action && event.parts.bare) body = `${who ?? "кто-то"} ${event.parts.bare}`;
  else {
    const generic = GENERIC[event.sound.kind] ?? (event.type === "speech" ? "слышны голоса" : "что-то происходит");
    body = who ? `${who}: ${generic}` : generic;
  }
  const text = words ? `${body} ${words}` : body;
  if (record.certainty === "witnessed") return text;
  const teller = record.fromId ? nameOf(record.fromId) : "кто-то";
  return record.certainty === "told" ? `Со слов (${teller}): ${text}` : `Слух (${teller}): ${text}`;
}

/** Что персонаж помнит сейчас: важное из прошлого, затем недавнее, по одной версии на событие. */
export function recallEvents(memory, holderId, { recent = 8, long = 8, nameOf } = {}) {
  const byEvent = new Map();
  for (const k of memory.knowledge) {
    if (k.holderId !== holderId) continue;
    if (!byEvent.has(k.eventId)) byEvent.set(k.eventId, []);
    byEvent.get(k.eventId).push(k);
  }
  const events = new Map(memory.events.map((e) => [e.id, e]));
  const all = [...byEvent].map(([eventId, records]) => {
    const record = bestRecord(records);
    return { eventId, record, weight: Math.max(...records.map((r) => r.weight)), at: Math.min(...records.map((r) => r.learnedSeq)) };
  }).sort((a, b) => a.at - b.at);
  const fresh = recent ? all.slice(-recent) : [];
  const old = all.slice(0, all.length - fresh.length).filter((e) => e.weight >= 3)
    .sort((a, b) => b.weight - a.weight || b.at - a.at).slice(0, long).sort((a, b) => a.at - b.at);
  return [...old, ...fresh].map((e) => ({
    eventId: e.eventId, certainty: e.record.certainty, weight: e.weight,
    text: describe(events.get(e.eventId), e.record, nameOf)
  }));
}
