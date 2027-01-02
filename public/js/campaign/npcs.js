// NPC, придуманные мастером по ходу игры. Личность (карточка) записывается один раз и не переписывается,
// изменчивое состояние живёт в state.npcs. Хранятся внутри кампании, а не в общей таблице карточек.

import { addNpc, findCharacter, cleanName, suggestId } from "../character-registry.js";
import { addresses } from "../names.js";
import { describeTime } from "../game-tools.js";
import { npcState } from "../pipeline/world.js";

export const NPC_LIMITS = { total: 20, everyTurns: 5 };
const FIELDS = { race: 40, gender: 20, job: 80, appearance: 400, character: 400, background: 600, speech: 200 };
const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function normalizeCast(saved) {
  const data = saved && typeof saved === "object" ? saved : {};
  const cards = Object.fromEntries(Object.entries(data.cards ?? {}).filter(([id, c]) => /^[a-z0-9_-]{1,64}$/.test(id) && typeof c?.name === "string"));
  return { cards, archived: (Array.isArray(data.archived) ? data.archived : []).filter((id) => typeof id === "string"), lastTurn: Number.isInteger(data.lastTurn) ? data.lastTurn : 0 };
}

/** Карточки таблицы плюс придуманные в этой кампании. */
export const withCast = (canon, state) => ({ ...canon, cards: [...canon.cards, ...Object.values(state.cast.cards).filter((c) => !canon.cards.some((k) => k.id === c.id))] });

/** Тот же персонаж, если имя уже кому-то принадлежит. */
export function findSame(state, canon, name) {
  const key = name.toLowerCase();
  const people = [...state.characters.filter((c) => c.type === "npc"), ...canon.cards.filter((c) => !findCharacter(state.characters, c.id))];
  return people.find((c) => c.name.toLowerCase() === key) ?? people.find((c) => addresses(key, c, people)) ?? null;
}

export const canGenerate = (state) => state.pipeline.dynamicNpcs !== false
  && Object.keys(state.cast.cards).length < NPC_LIMITS.total
  && (!state.cast.lastTurn || state.currentTurn - state.cast.lastTurn >= NPC_LIMITS.everyTurns);

/** Проверяет предложение модели и только потом записывает. { ok, id, reused } или { ok: false, error }. */
export function createNpc(state, canon, proposal) {
  const name = cleanName(proposal?.name);
  if (!name || /^(player|master|none|general)$/i.test(name)) return { ok: false, error: "нет имени" };
  const same = findSame(state, canon, name);
  if (same) return { ok: true, id: same.id, reused: true };
  if (!canGenerate(state)) return { ok: false, error: "лимит новых персонажей" };
  if (!text(proposal.job, 80) && !text(proposal.appearance, 400)) return { ok: false, error: "слишком пустое описание" };
  const base = suggestId(name) || "npc";
  let id = base;
  for (let i = 2; findCharacter(state.characters, id) || canon.cards.some((c) => c.id === id) || state.cast.cards[id]; i++) id = `${base}_${i}`.slice(0, 64);
  const now = describeTime(state.game.timeMinutes);
  state.cast.cards[id] = {
    id, name, ...Object.fromEntries(Object.entries(FIELDS).map(([k, max]) => [k, text(proposal[k], max)]).filter(([, v]) => v)),
    source: "мастер", created: `день ${now.day}, ${now.time}`, reason: text(proposal.reason, 200)
  };
  state.cast.lastTurn = state.currentTurn;
  addNpc(state.characters, { id, name });
  npcState(state, id).present = false;
  return { ok: true, id, reused: false };
}

/** Выбывает из симуляции, но остаётся в записях и памяти других. */
export function archiveNpc(state, id, on = true) {
  state.cast.archived = state.cast.archived.filter((x) => x !== id);
  if (on) { state.cast.archived.push(id); npcState(state, id).present = false; }
}

/** Новая игра: придуманные персонажи уходят вместе с миром. */
export function dropCast(state) {
  state.characters = state.characters.filter((c) => !state.cast.cards[c.id]);
  for (const id of Object.keys(state.cast.cards)) delete state.npcs[id];
  state.cast = normalizeCast();
}
