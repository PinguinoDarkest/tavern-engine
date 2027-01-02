// Кто и что воспринял. 9.7а2 — прежние правила: кто рядом, тот знает всё. Этот файл заменяет подэтап б.

/** Получатели в момент события: present — все, кто сейчас на месте (игрок тоже). */
export function audience(event, { present = [], whisperTo = null, unnoticed = false } = {}) {
  const own = event.actorId ? [event.actorId] : [];
  if (whisperTo) return [...new Set([...own, whisperTo])];
  if (unnoticed) return own;
  return [...new Set([...own, ...present])];
}

/** Что именно воспринял один получатель. null — ничего. */
export function perceive(event, holderId) {
  const participant = event.actorId === holderId || event.targetIds.includes(holderId);
  return {
    channel: participant ? "participant" : event.type === "speech" ? "heard" : "saw",
    knows: { actor: Boolean(event.actorId), action: true, target: event.targetIds.length > 0, item: event.itemIds.length > 0, words: Boolean(event.parts.words) }
  };
}
