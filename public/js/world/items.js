// Предметы: тип отдельно, экземпляр (стек) отдельно. Владелец — персонаж ("c:<id>"), место ("l:<id>") или ящик ("b:<id>").
// Любая операция сначала проверяет всё, потом меняет: предмет не может пропасть или раздвоиться.

import { ToolError, heal } from "../game-tools.js";

export const ITEM_TYPES = {
  coin: { name: "Монета", category: "деньги", weight: 0.01, stack: 999 },
  beer: { name: "Кружка пива", category: "еда", weight: 0.6, stack: 5, use: { effect: "пьян" } },
  bread: { name: "Хлеб", category: "еда", weight: 0.4, stack: 5, use: { heal: 2 } },
  ham: { name: "Окорок", category: "еда", weight: 3, stack: 2, use: { heal: 5 } },
  potion: { name: "Лечебная настойка", category: "зелье", weight: 0.3, stack: 5, use: { heal: 8 } },
  rope: { name: "Верёвка", category: "снаряжение", weight: 2, stack: 1 },
  torch: { name: "Факел", category: "снаряжение", weight: 0.5, stack: 5 },
  knife: { name: "Нож", category: "оружие", weight: 0.4, stack: 1, slot: "рука", damage: 4 },
  club: { name: "Дубинка", category: "оружие", weight: 1.5, stack: 1, slot: "рука", damage: 6 },
  sword: { name: "Меч", category: "оружие", weight: 2.5, stack: 1, slot: "рука", damage: 8 },
  jacket: { name: "Кожаная куртка", category: "броня", weight: 4, stack: 1, slot: "тело", defense: 1 },
  mail: { name: "Кольчуга", category: "броня", weight: 11, stack: 1, slot: "тело", defense: 3 },
  lockpick: { name: "Отмычки", category: "снаряжение", weight: 0.2, stack: 1, slot: "пояс", checks: { "Ловкость": 1 } }
};
export const LIMITS = { items: 300, carryNpc: 50 };

// Хранилища и общие запасы: стоят на месте, вместимость не ограничена.
export const DEFAULT_BOXES = {
  pantry: { name: "Кладовая", loc: "kitchen" }, chest: { name: "Сундук", loc: "rooms" }, stores: { name: "Общие запасы", loc: "cellar" }
};

export const normalizeInventory = (saved) => {
  const data = saved && typeof saved === "object" ? saved : {};
  const custom = Object.fromEntries(Object.entries(data.types ?? {}).filter(([id, t]) => /^[a-z0-9_-]{1,40}$/.test(id) && typeof t?.name === "string")
    .map(([id, t]) => [id, { ...t, weight: Math.max(0, Number(t.weight) || 0), stack: Math.max(1, Number(t.stack) || 1) }]));
  const seen = new Set();
  const items = (Array.isArray(data.items) ? data.items : []).filter((i) => i && typeof i.uid === "string" && !seen.has(i.uid) && seen.add(i.uid)
    && typeof i.holder === "string" && Number.isInteger(i.qty) && i.qty > 0 && (ITEM_TYPES[i.type] || custom[i.type])).slice(0, LIMITS.items);
  const boxes = Object.fromEntries(Object.entries({ ...DEFAULT_BOXES, ...data.boxes })
    .filter(([id, b]) => /^[a-z0-9_-]{1,40}$/.test(id) && typeof b?.name === "string" && typeof b.loc === "string"));
  return { seq: Number.isInteger(data.seq) ? data.seq : items.length, types: custom, items, boxes };
};

const bag = (state) => (state.inv ??= normalizeInventory());
export const typeOf = (state, id) => ITEM_TYPES[id] ?? bag(state).types[id] ?? null;
export const itemsOf = (state, holder) => bag(state).items.filter((i) => i.holder === holder);
const holderOf = (who) => (who.includes(":") ? who : `c:${who}`);
export const equipped = (state, who) => itemsOf(state, holderOf(who)).filter((i) => i.equipped);
export const weightOf = (state, holder) => itemsOf(state, holder).reduce((sum, i) => sum + i.qty * typeOf(state, i.type).weight, 0);
export const capacityOf = (state, holder) => (!holder.startsWith("c:") ? Infinity
  : holder === "c:player" ? 20 + 3 * (state.hero?.stats?.["Сила"] ?? 10) : LIMITS.carryNpc);

const find = (state, uid) => {
  const item = bag(state).items.find((i) => i.uid === uid);
  if (!item) throw new ToolError(`Нет предмета ${uid}`);
  return item;
};
const count = (qty, max) => {
  if (!Number.isInteger(qty) || qty < 1 || qty > max) throw new ToolError(`Количество: от 1 до ${max}`);
  return qty;
};
function place(state, typeId, qty, holder) {
  const inv = bag(state);
  const max = typeOf(state, typeId).stack;
  for (const stack of itemsOf(state, holder)) {
    if (qty && stack.type === typeId && !stack.equipped && stack.qty < max) {
      const add = Math.min(qty, max - stack.qty);
      stack.qty += add;
      qty -= add;
    }
  }
  let last = itemsOf(state, holder).find((i) => i.type === typeId);
  while (qty > 0) {
    last = { uid: `i${++inv.seq}`, type: typeId, qty: Math.min(qty, max), holder };
    inv.items.push(last);
    qty -= last.qty;
  }
  return last;
}
function fits(state, typeId, qty, holder) {
  const type = typeOf(state, typeId);
  if (weightOf(state, holder) + qty * type.weight > capacityOf(state, holder) + 1e-9) throw new ToolError(`${type.name}: не унести столько`);
  if (bag(state).items.length + Math.ceil(qty / type.stack) > LIMITS.items) throw new ToolError("Слишком много предметов в мире");
}

/** Появление нового предмета: только известного типа. */
export function addItem(state, typeId, holder, qty = 1) {
  if (!typeOf(state, typeId)) throw new ToolError(`Неизвестный тип предмета: ${typeId}`);
  count(qty, 999);
  fits(state, typeId, qty, holderOf(holder));
  return place(state, typeId, qty, holderOf(holder));
}

/** Передать, положить в ящик или достать: всё или ничего. */
export function moveItem(state, uid, to, qty) {
  const item = find(state, uid);
  const target = holderOf(to);
  const amount = count(qty ?? item.qty, item.qty);
  if (target === item.holder) throw new ToolError("Предмет уже там");
  fits(state, item.type, amount, target);
  item.qty -= amount;
  if (!item.qty) bag(state).items.splice(bag(state).items.indexOf(item), 1);
  return place(state, item.type, amount, target);
}

export function removeItem(state, uid, qty = 1) {
  const item = find(state, uid);
  item.qty -= count(qty, item.qty);
  if (!item.qty) bag(state).items.splice(bag(state).items.indexOf(item), 1);
}

export function splitStack(state, uid, qty) {
  const item = find(state, uid);
  count(qty, item.qty - 1);
  const part = { uid: `i${++bag(state).seq}`, type: item.type, qty, holder: item.holder };
  item.qty -= qty;
  bag(state).items.push(part);
  return part;
}
export function mergeStacks(state, fromUid, toUid) {
  const from = find(state, fromUid), to = find(state, toUid);
  if (from === to || from.type !== to.type || from.holder !== to.holder || from.equipped || to.equipped) throw new ToolError("Эти стеки нельзя объединить");
  if (from.qty + to.qty > typeOf(state, to.type).stack) throw new ToolError("Не помещается в один стек");
  to.qty += from.qty;
  bag(state).items.splice(bag(state).items.indexOf(from), 1);
  return to;
}

export function equipItem(state, uid, on = true) {
  const item = find(state, uid);
  const type = typeOf(state, item.type);
  if (!type.slot || !item.holder.startsWith("c:")) throw new ToolError(`${type.name}: нельзя надеть`);
  if (on) for (const other of equipped(state, item.holder)) if (typeOf(state, other.type).slot === type.slot) delete other.equipped;
  if (on) item.equipped = true; else delete item.equipped;
  return item;
}

/** Съесть или выпить. addEffect передаётся снаружи: предметы не знают о правилах. */
export function useItem(state, uid, entity, addEffect) {
  const item = find(state, uid);
  const type = typeOf(state, item.type);
  if (!type.use) throw new ToolError(`${type.name}: нечего использовать`);
  const healed = type.use.heal && entity ? heal(entity, type.use.heal).healed : 0;
  if (type.use.effect) addEffect?.(type.use.effect);
  removeItem(state, uid, 1);
  return { name: type.name, healed, effect: type.use.effect ?? "" };
}

export function describeItems(state, holder) {
  return itemsOf(state, holder).map((i) => `${typeOf(state, i.type).name}${i.qty > 1 ? ` ×${i.qty}` : ""}${i.equipped ? " (надето)" : ""} [${i.uid}]`).join(", ");
}
