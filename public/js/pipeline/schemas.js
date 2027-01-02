// JSON-схемы ответов ролей (LM Studio: response_format json_schema) и их проверка.

import { NODE_TYPES } from "../world/map.js";

export const ITEM_ACTIONS = ["none", "use", "equip", "unequip", "take", "give", "drop", "put"];
export const CHARACTERISTICS = ["Сила", "Ловкость", "Выносливость", "Интеллект", "Мудрость", "Харизма"];
export const DIFFICULTY = { "легко": 8, "средне": 12, "трудно": 15, "очень трудно": 18 };

const str = { type: "string" };
const bool = { type: "boolean" };
const oneOf = (values) => ({ type: "string", enum: [...new Set(values)] });
const object = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const list = (items) => ({ type: "array", items });

export const SCHEMAS = {
  interpreter: ({ targets, places = [], items = [] }) => object({
    kind: oneOf(["action", "speech", "intention", "question", "ooc"]),
    summary: str,
    target_id: oneOf(["none", ...targets]),
    needs_check: bool,
    characteristic: oneOf(CHARACTERISTICS),
    difficulty: oneOf(Object.keys(DIFFICULTY)),
    auto: oneOf(["success", "failure"]),
    harm: oneOf(["none", "light", "medium", "heavy"]),
    hidden: bool,
    duration: oneOf(["instant", "short", "talk", "task", "long", "night"]),
    move_to: oneOf(["none", ...places]),
    item_action: oneOf(ITEM_ACTIONS),
    item: oneOf(["none", ...items])
  }),
  director: ({ npcs }) => object({
    reactions: list(object({ npc_id: oneOf(npcs), order: { type: "integer" }, task: str }))
  }),
  master: ({ absent, present }) => object({
    new_npc: list(object({ name: str, race: str, gender: str, job: str, appearance: str, character: str, background: str, reason: str })),
    new_place: list(object({ name: str, type: oneOf(NODE_TYPES), description: str, points: list(str) })),
    plot: str,
    scene: str,
    event: str,
    enter: list(object({ npc_id: oneOf(["none", ...absent]), how: str })),
    leave: list(object({ npc_id: oneOf(["none", ...present]), how: str })),
    director_task: str,
    tasks: list(object({ npc_id: oneOf(["none", ...present]), what: str, minutes: { type: "integer" } })),
    later: list(object({ in_minutes: { type: "integer" }, what: str }))
  }),
  actor: ({ others }) => object({
    action: str,
    speech: str,
    mood: str,
    place: str,
    busy: str,
    look: str,
    relation_to: oneOf(["none", "player", ...others]),
    relation: str,
    attempt: oneOf(["none", ...CHARACTERISTICS]),
    attempt_harms_player: bool,
    wants_reply_from: oneOf(["none", ...others]),
    leaves_room: bool
  }),
  background: ({ who }) => object({ events: list(object({ who: oneOf(["crowd", ...who]), action: str, song: bool, speech: str })) }),
  answer: () => object({ answer: str }),
  narrator: ({ beats }) => object({ blocks: list(object({ beat: oneOf(beats), text: str })) }),
  verifier: ({ beats }) => object({ problems: list(object({ beat: oneOf(beats), issue: str })) }),
  chronicler: ({ ids, owners }) => object({
    notes: list(object({ id: oneOf(["new", ...ids]), turn: { type: "integer" }, remove: bool, owners: list(oneOf(owners)), kind: oneOf(["fact", "rumor", "claim"]), text: str, priority: { type: "integer" } }))
  })
};

/** Минимальная проверка по нашей части JSON Schema. Возвращает текст ошибки или "". */
export function checkSchema(value, schema, path = "ответ") {
  if (schema.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return `${path}: нужен объект`;
    for (const key of schema.required) {
      if (!(key in value)) return `${path}: нет поля ${key}`;
      const error = checkSchema(value[key], schema.properties[key], `${path}.${key}`);
      if (error) return error;
    }
    return "";
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return `${path}: нужен массив`;
    return value.map((v, i) => checkSchema(v, schema.items, `${path}[${i}]`)).find(Boolean) ?? "";
  }
  if (schema.type === "integer") return Number.isInteger(value) ? "" : `${path}: нужно целое число`;
  if (typeof value !== schema.type) return `${path}: нужен тип ${schema.type}`;
  if (schema.enum && !schema.enum.includes(value)) return `${path}: значение «${value}» не из списка`;
  return "";
}

/** JSON из ответа модели: терпит ```-обёртку и текст вокруг. */
export function parseJson(text) {
  const clean = String(text ?? "").replace(/```(?:json)?/gi, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try { return JSON.parse(clean.slice(start, end + 1)); } catch { return undefined; }
}
