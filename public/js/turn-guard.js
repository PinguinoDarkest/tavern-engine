// Ход как транзакция: мир меняется только если ход дошёл до конца.
// После технической ошибки выпавшие кубики сохраняются и достаются повтору той же реплики.
// После успешного хода и после остановки игроком (STOP) бросок всегда новый.

import { takeSnapshot, restoreWorld } from "./undo.js";
import { randomDie } from "./game-tools.js";

export function guardTurn(state, text, rng = randomDie) {
  const before = takeSnapshot(state, null).data;
  const saved = state.replay?.text === text ? structuredClone(state.replay.rolls) : {};
  const used = {};
  const remember = () => {
    const rolls = {};
    for (const sides of new Set([...Object.keys(used), ...Object.keys(saved)])) rolls[sides] = [...(used[sides] ?? []), ...(saved[sides] ?? [])];
    if (Object.keys(rolls).length) state.replay = { text, rolls }; // пишется сразу: переживает перезагрузку страницы
  };
  return {
    rng(sides) {
      const value = saved[sides]?.length ? saved[sides].shift() : rng(sides);
      (used[sides] ??= []).push(value);
      remember();
      return value;
    },
    commit() { delete state.replay; },
    /** Откатывает мир. Возвращает пояснение для игрока. */
    fail(error) {
      restoreWorld(state, before);
      const note = "Ход не применён: мир остался таким, каким был до него.";
      if (error?.name === "AbortError") { delete state.replay; return note; }
      remember();
      return state.replay ? `${note} Бросок сохранён: повтор той же реплики использует его.` : note;
    }
  };
}

/** Реплика и ответ неудачного хода остаются на экране, но не входят в историю для модели. */
export function discardTurn(state, item) {
  item.discarded = true;
  for (const message of state.messages) if (message.turnId && message.turnId === item.turnId) message.discarded = true;
}
