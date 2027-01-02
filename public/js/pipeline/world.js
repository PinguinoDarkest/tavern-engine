// Мир для конвейера: кто в сцене, динамические данные NPC и что каждому из них известно.

import { findCharacter } from "../character-registry.js";
import { healthStatus } from "../game-tools.js";
import { addresses } from "../names.js";

export const MEMORY_LIMIT = 8;
export const LONG_LIMIT = 24;
const IMPORTANT = 3; // с этой важности событие уходит в долгую память
/** Изменяемые данные NPC (каноническая карточка не трогается). */
export const STATE_FIELDS = [["mood", "Настроение"], ["place", "Где находится"], ["busy", "Чем занят"], ["look", "Изменения во внешности"]];
const FIELD_LIMIT = 80;
const short = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, FIELD_LIMIT) : "");
const DEFAULT_PRESENT = ["agata_krum", "zizi_shmyg"];
const KNOWLEDGE = /^\s*Кто что знает\s*:?\s*$/im;

export function npcState(state, id) {
  return (state.npcs[id] ??= { present: DEFAULT_PRESENT.includes(id), mood: "", place: "", busy: "", look: "", relations: {}, memories: [], longTerm: [] });
}

export const npcList = (state) => state.characters.filter((c) => c.type === "npc");

/** NPC, которые находятся в сцене и в состоянии действовать. */
export function presentNpcs(state) {
  return npcList(state).filter((c) => {
    if (!npcState(state, c.id).present) return false;
    const entity = state.game.entities.find((e) => e.id === c.id);
    return !entity || !["dead", "unconscious"].includes(healthStatus(entity));
  });
}

/** Общедоступная часть сцены: без раздела «Кто что знает». */
export const publicScene = (text) => String(text ?? "").split(KNOWLEDGE)[0].trim();

/**
 * Из раздела «Кто что знает» — только строки про этого персонажа.
 * who — персонаж из реестра или имя строкой; others — остальные, чтобы не путать тёзок.
 */
export function sceneKnowledge(text, who, others = []) {
  const character = typeof who === "string" ? { id: who, name: who } : who;
  const section = String(text ?? "").split(KNOWLEDGE)[1] ?? "";
  return section.split("\n").map((l) => l.replace(/^\s*-\s*/, "").trim()).filter((l) => l && addresses(l, character, others));
}

export const cardFor = (canon, character) => canon.cards.find((c) => c.id === character.id) ?? { id: character.id, name: character.name };

export const objects = (state) => state.game.entities.filter((e) => e.kind === "object");

/** HP для NPC заводятся только когда по нему впервые бьют. */
export function ensureEntity(state, id) {
  let entity = state.game.entities.find((e) => e.id === id);
  if (entity) return entity;
  const character = findCharacter(state.characters, id);
  if (!character) return null;
  entity = { id, kind: "npc", name: character.name, hp: 10, maxHp: 10, dead: false };
  state.game.entities.push(entity);
  return entity;
}

export function remember(state, ids, memory, { weight = 2, turnId } = {}) {
  for (const id of ids) {
    const npc = npcState(state, id);
    npc.memories.push(memory);
    npc.memories.splice(0, npc.memories.length - MEMORY_LIMIT);
    if (weight < IMPORTANT) continue;
    npc.longTerm ??= [];
    npc.longTerm.push({ text: memory, time: state.game.timeMinutes, weight, ...(turnId ? { turnId } : {}) });
    while (npc.longTerm.length > LONG_LIMIT) { // сначала уходит менее важное, из равных — самое старое
      const least = Math.min(...npc.longTerm.map((m) => m.weight));
      npc.longTerm.splice(npc.longTerm.findIndex((m) => m.weight === least), 1);
    }
  }
}

/** Что NPC помнит сейчас: важное из прошлого, затем недавнее, без повторов. */
export function recall(state, id, { recent = MEMORY_LIMIT, long = 8 } = {}) {
  const data = npcState(state, id);
  const fresh = data.memories.slice(-recent);
  const old = [...(data.longTerm ?? [])].filter((m) => !fresh.includes(m.text))
    .sort((a, b) => b.weight - a.weight || b.time - a.time).slice(0, long).sort((a, b) => a.time - b.time);
  return [...old.map((m) => m.text), ...fresh];
}

// Событие хода: { text, ids — кто видел или слышал, private — шёпот, hidden — никто не заметил, self — личное }.
export const witnessesOf = (events) => [...new Set(events.flatMap((e) => e.ids))];
const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Каждый NPC запоминает только те события хода, свидетелем которых был. */
export function commitMemories(state, events, { turnId } = {}) {
  for (const id of witnessesOf(events)) {
    const seen = events.filter((e) => e.ids.includes(id));
    // важность: что касалось самого NPC (обращение, его ответ, урон ему) запоминается надолго
    const weight = Math.max(...seen.map((e) => (e.hurt?.includes(id) ? 5 : e.about?.includes(id) ? 3 : e.background ? 1 : 2)));
    remember(state, [id], cut(seen.map((e) => e.text).join(" "), 600), { weight, turnId });
  }
}

/**
 * Запись хода для летописца. parts — куски с разным составом свидетелей:
 * заметку о факте могут получить только те, кто видел именно этот кусок.
 */
export function turnRecord(events, { player, time }) {
  const parts = [];
  let key;
  for (const e of events) {
    if (e.self) continue;
    const next = JSON.stringify([[...e.ids].sort(), Boolean(e.private), Boolean(e.hidden)]);
    if (next !== key) parts.push({ player: "—", facts: "", present: e.ids, private: Boolean(e.private), unnoticed: Boolean(e.hidden), time });
    key = next;
    const part = parts.at(-1);
    if (e.player) part.player = cut(player, 600);
    part.facts = cut([part.facts, e.text].filter(Boolean).join("\n"), 1500);
  }
  return {
    player: cut(player, 600), facts: cut(parts.map((p) => p.facts).join("\n"), 1500),
    present: witnessesOf(events), unnoticed: events.some((e) => e.hidden), time, parts
  };
}

export function normalizeNpcs(saved) {
  const out = {};
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return out;
  for (const [id, npc] of Object.entries(saved)) {
    if (!npc || typeof npc !== "object") continue;
    out[id] = {
      present: npc.present === true,
      ...Object.fromEntries(STATE_FIELDS.map(([key]) => [key, short(npc[key])])),
      relations: Object.fromEntries(Object.entries(npc.relations && typeof npc.relations === "object" ? npc.relations : {}).map(([k, v]) => [k, short(v)]).filter(([, v]) => v)),
      memories: (Array.isArray(npc.memories) ? npc.memories : []).filter((m) => typeof m === "string").slice(-MEMORY_LIMIT),
      ...(Array.isArray(npc.schedule) ? { schedule: npc.schedule.filter((s) => s && Number.isInteger(s.from) && Number.isInteger(s.to) && typeof s.place === "string").slice(0, 12) } : {}),
      ...(typeof npc.loc === "string" ? { loc: npc.loc } : {}),
      ...(Number.isFinite(npc.holdUntil) ? { holdUntil: npc.holdUntil } : {}),
      longTerm: (Array.isArray(npc.longTerm) ? npc.longTerm : []).filter((m) => m && typeof m.text === "string").slice(-LONG_LIMIT)
        .map((m) => ({ text: m.text.slice(0, 600), time: Number(m.time) || 0, weight: Number(m.weight) || IMPORTANT, ...(typeof m.turnId === "string" ? { turnId: m.turnId } : {}) }))
    };
  }
  return out;
}

/** Новая игра: состав сцены остаётся, всё накопленное сбрасывается. */
export function resetNpcs(state) {
  for (const [id, npc] of Object.entries(state.npcs)) state.npcs[id] = { present: npc.present, mood: "", place: "", busy: "", look: "", relations: {}, memories: [], longTerm: [], ...(npc.schedule?.length ? { schedule: npc.schedule } : {}) };
}

/** Предложение лицедея: пустая строка — без изменений, «нейтрально» убирает отношение из списка. */
export function applyNpcChanges(state, id, changes, targets) {
  const data = npcState(state, id);
  for (const [key] of STATE_FIELDS) if (short(changes[key])) data[key] = short(changes[key]);
  const relation = short(changes.relation);
  if (!targets.includes(changes.relation_to) || !relation) return;
  if (/^нейтрал/i.test(relation)) delete data.relations[changes.relation_to];
  else data.relations[changes.relation_to] = relation;
}

/** Текущее состояние одной строкой на признак; здоровье — только если пострадал. */
export function stateLines(state, id) {
  const data = npcState(state, id);
  const entity = state.game.entities.find((e) => e.id === id);
  const lines = STATE_FIELDS.filter(([key]) => data[key]).map(([key, title]) => `${title}: ${data[key]}`);
  if (entity && entity.hp < entity.maxHp) lines.push(`Здоровье: ранен, ${entity.hp} из ${entity.maxHp}`);
  const nameOf = (target) => (target === "player" ? state.characters.find((c) => c.type === "player")?.name : findCharacter(state.characters, target)?.name) ?? target;
  for (const [target, text] of Object.entries(data.relations ?? {})) lines.push(`Отношение к «${nameOf(target)}» сейчас: ${text}`);
  return lines;
}
