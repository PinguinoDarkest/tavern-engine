// Игровой ход: сообщения игрока + весь ответ мастера. Номер растёт только после завершённого ответа.

export const TURN_STATUSES = ["pending", "generating", "completed", "interrupted", "error"];
export const STATUS_LABELS = { pending: "ожидает ответа", generating: "генерируется", completed: "", interrupted: "прерван", error: "ошибка" };

export const currentTurnNumber = (turns) =>
  turns.reduce((max, t) => (t.status === "completed" ? Math.max(max, t.number) : max), 0) + 1;

export const findTurn = (state, id) => state.turns.find((t) => t.id === id) ?? null;

function nextTurnId(turns) {
  const last = turns.reduce((max, t) => Math.max(max, Number(t.id.match(/(\d+)$/)?.[1] ?? 0)), 0);
  return `turn_${String(last + 1).padStart(4, "0")}`;
}

function createTurn(turns, startedAt) {
  const turn = { id: nextTurnId(turns), number: currentTurnNumber(turns), status: "pending", startedAt, completedAt: null, messageIds: [] };
  turns.push(turn);
  return turn;
}

export function startTurn(state, now = new Date().toISOString()) {
  const turn = createTurn(state.turns, now);
  state.currentTurn = turn.number;
  return turn;
}

export function attachMessage(turn, message) {
  message.turnId = turn.id;
  if (!turn.messageIds.includes(message.id)) turn.messageIds.push(message.id);
}

export function detachMessage(turn, message) {
  turn.messageIds = turn.messageIds.filter((id) => id !== message.id);
}

export function setTurnStatus(state, turn, status, now = new Date().toISOString()) {
  if (turn.status === "completed") return; // завершённый ход не меняется и не считается повторно
  turn.status = status;
  if (status === "completed") turn.completedAt = now;
  state.currentTurn = currentTurnNumber(state.turns);
}

const interrupted = (m) => m.pending || /прерван|остановлена/i.test((m.notices ?? []).join(" ")) || /\[Генерация остановлена\]\s*$/.test(m.content);
const failed = (m) => (m.notices ?? []).some((n) => n.startsWith("Ошибка:"));

/** Ходы для сообщений без turnId (сохранения 0.1, 0.2 и ранняя 0.3). Даты не выдумываются. */
export function addMissingTurns(turns, messages) {
  let open = null;
  let answered = false;
  const close = () => {
    if (!open) return;
    const replies = open.replies;
    open.turn.status = !replies.length || replies.some(interrupted) ? "interrupted" : replies.some(failed) ? "error" : "completed";
    open = null;
  };
  for (const message of messages) {
    if (message.turnId) { close(); continue; }
    if (message.role === "user") {
      if (open && answered) close();
      if (!open) { open = { turn: createTurn(turns, null), replies: [] }; answered = false; }
      attachMessage(open.turn, message);
    } else if (message.role === "assistant" && open) {
      attachMessage(open.turn, message);
      open.replies.push(message);
      answered = true;
    }
  }
  close();
}
