// Общий мир: то, что игрок сам объявил известным за пределами кампании. Лежит отдельно от сохранений;
// другая кампания получает запись только по явному действию и только один раз.

import { addNote, GENERAL } from "../pipeline/notes.js";
import { newId } from "./ids.js";

export const LEDGER_KEY = "tavern-engine-world";
export const LEDGER_LIMIT = 100;

export function loadLedger(store = globalThis.localStorage) {
  try {
    const list = JSON.parse(store.getItem(LEDGER_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((e) => e && typeof e.id === "string" && typeof e.text === "string") : [];
  } catch { return []; }
}

export function publish(state, { text, kind = "rumor" }, store = globalThis.localStorage) {
  const clean = String(text ?? "").trim().slice(0, 300);
  if (!clean) return null;
  const entry = { id: newId("w"), campaignId: state.campaign.id, title: state.title, at: new Date().toISOString(), kind: kind === "fact" ? "fact" : "rumor", text: clean };
  store.setItem(LEDGER_KEY, JSON.stringify([...loadLedger(store), entry].slice(-LEDGER_LIMIT)));
  return entry;
}

export const incoming = (state, ledger) => ledger.filter((e) => e.campaignId !== state.campaign.id && !state.campaign.applied.includes(e.id));

/** Факт становится общей заметкой, слух — слухом: он не превращается в установленное. */
export function accept(state, entry) {
  if (!incoming(state, [entry]).length) return false;
  addNote(state, { text: entry.text, priority: 5, owners: [GENERAL], kind: entry.kind === "fact" ? "fact" : "rumor" });
  state.campaign.applied.push(entry.id);
  return true;
}
