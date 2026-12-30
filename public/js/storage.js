import { normalizeState } from "./game-state.js";

const KEY = "tavern-engine-state-v3";
// Старые ключи не удаляются: это запасные копии сессий 0.2 и 0.1.
const OLD_KEYS = ["tavern-engine-state-v2", "tavern-engine-state-v1"];
const BROKEN_KEY = "tavern-engine-state-broken";
const BACKUP_KEY = "tavern-engine-state-backup";

export function loadState(store = globalThis.localStorage) {
  let raw = null;
  try {
    raw = [KEY, ...OLD_KEYS].map((key) => store.getItem(key)).find((value) => value !== null && value !== undefined) ?? null;
    const saved = raw ? JSON.parse(raw) : null;
    const state = normalizeState(saved);
    // Если что-то пришлось отбросить, исходная запись сохраняется отдельно.
    const lost = ["messages", "turns", "characters", "journal"].some((key) => Array.isArray(saved?.[key]) && saved[key].length > state[key].length);
    if (lost) try { store.setItem(BACKUP_KEY, raw); } catch { /* нет места */ }
    return state;
  } catch {
    try { if (raw) store.setItem(BROKEN_KEY, raw); } catch { /* хранилище недоступно */ }
    return normalizeState(null);
  }
}

/** Возвращает false, если браузер не смог сохранить (например, кончилось место). */
export function saveState(state, store = globalThis.localStorage) {
  try {
    store.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
