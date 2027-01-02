// Откат последнего хода: снимок мира перед ходом, чтобы перегенерировать или переписать реплику.

const KEYS = ["game", "npcs", "notes", "noteSeq", "plot", "current", "journal", "characters", "world", "map", "inv", "story", "cast"];

export function takeSnapshot(state, turnId) {
  return {
    turnId,
    noted: state.messages.filter((m) => m.noted).map((m) => m.id),
    data: structuredClone(Object.fromEntries(KEYS.map((key) => [key, state[key]])))
  };
}

/** Можно ли откатить: есть снимок и он от последнего хода. */
export const canUndo = (state) => Boolean(state.undo && state.turns.at(-1)?.id === state.undo.turnId);

/** Возвращает мир из снимка. Заметки, добавленные вручную уже после снимка, не теряются. */
export function restoreWorld(state, data) {
  const manual = state.notes.filter((n) => n.manual && !data.notes.some((old) => old.id === n.id));
  Object.assign(state, structuredClone(data));
  for (const note of manual) state.notes.push({ ...note, id: `n${++state.noteSeq}` });
}

/** Убирает последний ход и возвращает мир, каким он был до него. Результат — текст игрока. */
export function undoTurn(state) {
  if (!canUndo(state)) return null;
  const { turnId, noted, data } = state.undo;
  const text = state.messages.find((m) => m.turnId === turnId && m.role === "user")?.content ?? "";
  restoreWorld(state, data);
  state.messages = state.messages.filter((m) => m.turnId !== turnId);
  for (const m of state.messages) if (m.noted && !noted.includes(m.id)) delete m.noted;
  state.turns.pop();
  state.currentTurn = state.turns.reduce((max, t) => (t.status === "completed" ? Math.max(max, t.number) : max), 0) + 1;
  delete state.undo;
  return text;
}
