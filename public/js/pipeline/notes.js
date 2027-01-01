// Долгая память: факты с приоритетом 1–10. Хранит и проверяет приложение, модель только предлагает правки.

import { describeTime } from "../game-tools.js";

export const GENERAL = "general"; // известно всем
export const MASTER = "master";   // знает только ведущий (скрытое от NPC)
export const LIMITS = { general: 5, npc: 10, stored: 200, perRun: 8, text: 240 };
export const KINDS = { fact: "", rumor: "слух: ", claim: "с чьих-то слов: " };
export const FIRST_RUN = 5; // летописец не вызывается раньше пятого сообщения игрока

const isNote = (n) => n && typeof n.id === "string" && typeof n.text === "string" && n.text.trim() && Array.isArray(n.owners);
const clamp = (p) => Math.max(1, Math.min(10, Math.round(Number(p)) || 1));
const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function normalizeNotes(saved) {
  const seen = new Set();
  return (Array.isArray(saved) ? saved : []).filter((n) => isNote(n) && !seen.has(n.id) && seen.add(n.id)).map((n) => ({
    id: n.id,
    text: n.text.trim().slice(0, LIMITS.text),
    priority: clamp(n.priority),
    owners: n.owners.filter((o) => typeof o === "string"),
    seq: Number.isInteger(n.seq) ? n.seq : 0,
    time: Number.isInteger(n.time) ? n.time : 0,
    manual: n.manual === true,
    kind: Object.hasOwn(KINDS, n.kind) ? n.kind : "fact",
    ...(typeof n.turnId === "string" ? { turnId: n.turnId } : {})
  })).filter((n) => n.owners.length);
}

/** Важные сверху, при равенстве — новые. */
export const isShared = (note) => note.owners.some((o) => o === GENERAL || o === MASTER);
export const byPriority = (notes) => [...notes].sort((a, b) => b.priority - a.priority || b.seq - a.seq);

/**
 * Что получает роль: заметки указанных владельцев, не больше limit, по убыванию важности.
 * pick: "recent" — берутся последние по обновлению, "priority" — самые важные.
 */
export function selectNotes(state, owners, limit, pick = state.pipeline.notesPick) {
  const mine = state.notes.filter((n) => n.owners.some((o) => owners.includes(o)));
  const chosen = pick === "priority" ? byPriority(mine) : [...mine].sort((a, b) => b.seq - a.seq);
  return byPriority(chosen.slice(0, limit));
}

export function noteLine(note) {
  const at = describeTime(note.time);
  return `- [${note.priority}] (день ${at.day}, ${at.time}) ${KINDS[note.kind] ?? ""}${note.text}`;
}

function nextSeq(state) {
  state.noteSeq = Math.max(state.noteSeq ?? 0, ...state.notes.map((n) => n.seq)) + 1;
  return state.noteSeq;
}

export function addNote(state, { text, priority, owners, manual = false, kind = "fact", turnId }) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, LIMITS.text);
  if (!clean || !owners.length) return null;
  const seq = nextSeq(state);
  const twin = state.notes.find((n) => norm(n.text) === norm(clean) && (n.kind ?? "fact") === kind);
  if (twin) { // тот же факт не дублируется, а расширяется круг знающих
    Object.assign(twin, { priority: clamp(priority), owners: [...new Set([...twin.owners, ...owners])], seq });
    return twin;
  }
  const note = { id: `n${seq}`, text: clean, priority: clamp(priority), owners: [...new Set(owners)], seq, time: state.game.timeMinutes, manual, kind, ...(turnId ? { turnId } : {}) };
  state.notes.push(note);
  if (state.notes.length > LIMITS.stored) state.notes.splice(state.notes.indexOf(byPriority(state.notes).at(-1)), 1);
  return note;
}

/**
 * Применяет правки летописца. turns — разобранные ходы [{present, unnoticed}].
 * Кто может узнать факт, решают свидетели того хода, на который ссылается правка.
 * Заметку меняют на месте или удаляют, только если все знавшие о ней тоже свидетели;
 * иначе прежняя остаётся как была, а новое записывается отдельно.
 */
export function applyNoteOps(state, ops, { shown, turns }) {
  const done = [];
  for (const op of ops.slice(0, LIMITS.perRun)) {
    const turn = turns[op.turn - 1];
    const audience = !turn || turn.unnoticed ? [MASTER] : [...(turn.private ? [] : [GENERAL]), MASTER, ...turn.present];
    const owners = [...new Set(op.owners.filter((o) => audience.includes(o)))];
    const old = shown.has(op.id) ? state.notes.find((n) => n.id === op.id) : null;
    const allSaw = old && old.owners.every((o) => audience.includes(o));
    if (op.remove) {
      if (allSaw) { state.notes.splice(state.notes.indexOf(old), 1); done.push(`удалено: ${old.text}`); }
      continue;
    }
    const text = op.text.replace(/\s+/g, " ").trim().slice(0, LIMITS.text);
    // общий факт переписывается только тем, что тоже известно всем
    if (allSaw && (!old.owners.includes(GENERAL) || owners.includes(GENERAL))) {
      const next = [...new Set([...old.owners, ...owners])];
      Object.assign(old, { text: text || old.text, priority: clamp(op.priority), owners: next, seq: nextSeq(state), time: state.game.timeMinutes, manual: false, kind: op.kind ?? old.kind, ...(turn?.turnId ? { turnId: turn.turnId } : {}) });
      done.push(`изменено: [${old.priority}] ${old.text}`);
    } else {
      const note = addNote(state, { text, priority: op.priority, owners: owners.length ? owners : [MASTER], kind: op.kind ?? "fact", turnId: turn?.turnId });
      if (note) done.push(`добавлено: [${note.priority}] ${note.text}`);
    }
  }
  return done;
}
