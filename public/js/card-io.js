// Импорт и экспорт карточек NPC: свой JSON (с портретами) и markdown-таблица NPC_ai.

import { cleanCard, parseCards } from "./pipeline/cards.js";

export const FORMAT = "tavern-cards";
const PNG = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

export function exportData(cards, portraits = {}) {
  return {
    format: FORMAT, version: 1,
    cards: cards.map((card) => ({ ...cleanCard(card), ...(portraits[card.id] ? { portrait: portraits[card.id] } : {}) }))
  };
}

/** Возвращает { cards, portraits, skipped }. Бросает Error, если файл не про карточки. */
export function parseImport(text, filename = "") {
  let list;
  if (/\.(md|markdown|txt)$/i.test(filename)) list = parseCards(text).cards;
  else {
    let data;
    try { data = JSON.parse(String(text).replace(/^\uFEFF/, "")); } catch { throw new Error("Файл не читается как JSON"); }
    list = Array.isArray(data) ? data : data?.cards;
  }
  if (!Array.isArray(list) || !list.length) throw new Error("В файле нет карточек");
  const cards = new Map();
  const portraits = {};
  let skipped = 0;
  for (const raw of list) {
    const card = cleanCard(raw);
    if (!card || ["player", "master", "none", "general"].includes(card.id)) { skipped++; continue; }
    cards.set(card.id, card);
    if (typeof raw.portrait === "string" && PNG.test(raw.portrait)) portraits[card.id] = raw.portrait;
  }
  return { cards: [...cards.values()], portraits, skipped };
}
