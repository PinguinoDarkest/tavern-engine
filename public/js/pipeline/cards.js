// Карточки NPC: разбор markdown-таблицы персонажей и выборки из карточки для разных ролей.

import { suggestId, isValidColor } from "../character-registry.js";

const firstName = (name) => name.split(" ")[0];

const FIELDS = { id: "number", name: "name", race: "race", gender: "gender", "пол": "gender", age: "age", job: "job", appearance: "appearance", persona: "persona", background: "background", details: "details", color: "color", speech: "speech", relations: "relations", notes: "notes", tastes: "tastes" };
const TAVERN_OWNER = "Владелец таверны";

/** Формат: блок «## N. Имя», внутри «**поле:** значение» и списки под полем. */
export function parseCards(markdown) {
  const text = String(markdown).replace(/\r\n?/g, "\n");
  const rules = (text.match(/^## Правила таверны\s*\n([\s\S]*?)(?=^## )/m)?.[1] ?? "")
    .split("\n").map((l) => l.replace(/^- /, "").replace(/\*\*/g, "").trim()).filter(Boolean);
  const cards = [];
  for (const chunk of text.split(/^## (?=\d+\. )/m).slice(1)) {
    const card = {};
    let key = null;
    for (const line of chunk.split("\n").slice(1)) {
      if (/^---\s*$/.test(line) || /^## /.test(line)) break;
      const head = line.match(/^\*\*([A-Za-z_]+):\*\*\s*(.*)$/);
      if (head) {
        key = FIELDS[head[1].toLowerCase()] ?? null;
        if (key) card[key] = head[2].trim();
      } else if (key && line.trim()) {
        card[key] = `${card[key] ? `${card[key]}\n` : ""}${line.replace(/\s+$/, "")}`;
      }
    }
    if (!card.name) continue;
    card.id = suggestId(card.name.replace(/\(.*?\)/g, "")) || `npc_${card.number}`;
    if (cards.some((c) => c.id === card.id)) card.id = `${card.id}_${card.number}`;
    card.color = isValidColor(card.color) ? card.color : null;
    delete card.number;
    cards.push(card);
  }
  return { rules, cards };
}

const clip = (text, max) => (String(text ?? "").length > max ? `${String(text).slice(0, max)}…` : String(text ?? ""));
const line = (text, label) => String(text ?? "").split("\n").find((l) => l.includes(`${label}:`))?.split(`${label}:`)[1]?.trim() ?? "";

/** Краткая справка: для режиссёра и соседей по сцене. Без секретов, заметок и биографии. */
export function shortCard(card) {
  const parts = [card.race, card.gender && `пол ${card.gender}`, card.age && `${card.age} лет`, line(card.persona, "ХАРАКТЕР") || clip(card.persona, 120)];
  return parts.filter(Boolean).join(", ");
}

/** Строки отношений из карточки, касающиеся тех, кто сейчас рядом. */
export function relationsFor(card, presentNames = []) {
  return String(card.relations ?? "").split("\n")
    .filter((l) => {
      const who = l.replace(/^-\s*/, "").split(":")[0];
      return l.includes(TAVERN_OWNER) || presentNames.some((n) => n === who
        || (who === firstName(n) && presentNames.filter((o) => firstName(o) === who).length === 1));
    }).join("\n");
}

/** Полная карточка: только для лицедея, который играет этого персонажа. */
export function fullCard(card, presentNames = []) {
  const relations = relationsFor(card, presentNames);
  return [
    `Имя: ${card.name}`,
    [card.race && `раса: ${card.race}`, card.gender && `пол: ${card.gender}`, card.age && `возраст: ${card.age}`, card.job && `занятие: ${card.job}`].filter(Boolean).join("; "),
    card.appearance && `Внешность:\n${card.appearance}`,
    card.persona && `Характер:\n${card.persona}`,
    card.background && `Биография: ${card.background}`,
    card.details && `Особенности:\n${card.details}`,
    card.speech && `Как говорит:\n${card.speech}`,
    relations && `Отношения:\n${relations}`,
    card.notes && `Важно: ${card.notes}`,
    card.tastes && `Вкусы:\n${card.tastes}`
  ].filter(Boolean).join("\n");
}

export const CARD_FIELDS = [
  ["name", "Имя", 1], ["gender", "Пол", 1], ["age", "Возраст", 1], ["race", "Раса", 1], ["job", "Занятие", 1],
  ["appearance", "Внешность", 5], ["persona", "Характер", 5], ["background", "Биография", 4], ["details", "Особенности", 4],
  ["speech", "Как говорит (примеры реплик)", 4], ["relations", "Отношения (строки «- Имя: …»)", 5], ["notes", "Важное и секреты", 3], ["tastes", "Вкусы", 3]
];
export const CARD_TEXT_LIMIT = 8000;

/** Карточка из формы или файла: только известные поля, строки ограничены по длине. */
export function cleanCard(card) {
  if (!card || typeof card !== "object" || !/^[a-z0-9_-]{1,64}$/.test(card.id ?? "")) return null;
  const out = { id: card.id, color: isValidColor(card.color) ? card.color : null };
  for (const [key] of CARD_FIELDS) {
    const value = typeof card[key] === "string" ? card[key].replace(/\r\n?/g, "\n").trim().slice(0, CARD_TEXT_LIMIT) : "";
    if (value) out[key] = value;
  }
  return out.name ? out : null;
}

/** Свои правки лежат отдельно и накладываются поверх таблицы: импорт таблицы их не стирает. */
export function mergeCards(base, user = []) {
  const map = new Map(base.map((c) => [c.id, c]));
  for (const card of user) {
    const gender = card.gender ?? map.get(card.id)?.gender;
    map.set(card.id, gender ? { ...card, gender } : card);
  }
  return [...map.values()];
}
