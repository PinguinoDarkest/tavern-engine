// Карта как граф: места с постоянными ID и переходы между ними. Название можно менять, связи держатся на ID.

import { suggestId } from "../character-registry.js";

export const LIMITS = { nodes: 120, name: 60, description: 300, chance: 50 };
export const NODE_TYPES = ["таверна", "поселение", "дорога", "лес", "подземелье", "прочее"];
export const HOME = "zal";

const node = (id, name, type, description = "") => ({ id, name, type, description });
const edge = (a, b, minutes, extra = {}) => ({ a, b, minutes, ...extra });

export function defaultMap() {
  return {
    here: HOME,
    nodes: [
      node(HOME, "Зал таверны", "таверна"), node("kitchen", "Кухня", "таверна"), node("cellar", "Погреб", "подземелье"),
      node("rooms", "Комнаты наверху", "таверна"), node("yard", "Двор", "поселение"), node("village", "Деревенская площадь", "поселение"),
      node("road", "Тракт", "дорога"), node("forest", "Лес", "лес")
    ],
    edges: [
      edge(HOME, "kitchen", 1), edge("kitchen", "cellar", 1), edge(HOME, "rooms", 1), edge(HOME, "yard", 1),
      edge("yard", "village", 10), edge("village", "road", 15), edge("road", "forest", 30)
    ]
  };
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const nodeById = (map, id) => map.nodes.find((n) => n.id === id) ?? null;
export function nodeByName(map, name) {
  const key = norm(name);
  if (!key) return null;
  return map.nodes.find((n) => n.id === key || norm(n.name) === key)
    ?? (/^(в )?зал[еу]?$/.test(key) ? nodeById(map, HOME) : null);
}

export function normalizeMap(saved) {
  if (!saved || !Array.isArray(saved.nodes) || !saved.nodes.length) return defaultMap();
  const ids = new Set();
  const nodes = saved.nodes.filter((n) => n && /^[a-z0-9_-]{1,64}$/.test(n.id) && typeof n.name === "string" && !ids.has(n.id) && ids.add(n.id))
    .slice(0, LIMITS.nodes).map((n) => ({ ...n, type: NODE_TYPES.includes(n.type) ? n.type : "прочее", description: String(n.description ?? "").slice(0, LIMITS.description) }));
  if (!ids.has(HOME)) { nodes.unshift(defaultMap().nodes[0]); ids.add(HOME); }
  const edges = (Array.isArray(saved.edges) ? saved.edges : []).filter((e) => e && ids.has(e.a) && ids.has(e.b) && e.a !== e.b && e.minutes > 0);
  return { here: ids.has(saved.here) ? saved.here : HOME, nodes, edges };
}

const open = (e) => !e.closed && !e.hidden;
export const exitsOf = (map, id) => map.edges.filter((e) => open(e) && (e.a === id || e.b === id))
  .map((e) => ({ node: nodeById(map, e.a === id ? e.b : e.a), minutes: e.minutes }));

/** Переход открыт прямо сейчас (проверяется на каждом шаге пути). */
export const passable = (map, a, b) => exitsOf(map, a).some((x) => x.node.id === b);

/** Самый быстрый путь по открытым переходам: список шагов { to, minutes } или null. */
export function route(map, from, to) {
  const best = new Map([[from, { time: 0, path: [] }]]);
  const queue = [from];
  while (queue.length) {
    queue.sort((a, b) => best.get(a).time - best.get(b).time);
    const at = queue.shift();
    if (at === to) return best.get(at).path;
    for (const { node: next, minutes } of exitsOf(map, at)) {
      const time = best.get(at).time + minutes;
      if (best.has(next.id) && best.get(next.id).time <= time) continue;
      best.set(next.id, { time, path: [...best.get(at).path, { to: next.id, minutes }] });
      queue.push(next.id);
    }
  }
  return null;
}

/** Новое место от мастера или из старого текста. Одинаковое название (с точностью до регистра) не дублируется. */
export function addPlace(map, { name, type, description = "", points = [], from, minutes = 5, source = "мастер" }) {
  const title = String(name ?? "").replace(/["\[\]\r\n]+/g, " ").trim().slice(0, LIMITS.name);
  if (!title || !nodeById(map, from)) return { ok: false, error: "нет названия или исходного места" };
  const twin = nodeByName(map, title);
  if (twin) return { ok: false, node: twin, error: "такое место уже есть" };
  if (map.nodes.length >= LIMITS.nodes) return { ok: false, error: "карта заполнена" };
  const base = suggestId(title) || "place";
  let id = base;
  for (let i = 2; nodeById(map, id); i++) id = `${base}_${i}`.slice(0, 64);
  const added = { ...node(id, title, NODE_TYPES.includes(type) ? type : "прочее", String(description).slice(0, LIMITS.description)), source };
  const sights = (Array.isArray(points) ? points : []).map((p) => String(p).trim().slice(0, LIMITS.name)).filter(Boolean).slice(0, 5);
  if (sights.length) added.points = sights;
  map.nodes.push(added);
  map.edges.push(edge(from, id, Math.max(1, Math.min(240, Math.round(minutes) || 5))));
  return { ok: true, node: added };
}

// ---------- события в пути ----------

export const TRAVEL_EVENTS = {
  "дорога": [{ text: "Мимо проезжает гружёная телега." }, { text: "Путник просит указать дорогу." }, { text: "Под ногой вывернулся камень.", damage: 2 }, { text: "В пыли блестит монета.", item: "coin" }],
  "лес": [{ text: "Где-то рядом воет зверь.", effect: "напуган" }, { text: "Колючие кусты рвут одежду и кожу.", damage: 2 }, { text: "На пне забытый кем-то факел.", item: "torch" }, { text: "Тропу перебегает олень." }],
  "подземелье": [{ text: "С потолка срывается камень.", damage: 3 }, { text: "Сквозняк гасит свет на несколько мгновений." }, { text: "Крысы прыскают из-под ног." }],
  "поселение": [{ text: "Дети гоняют по улице обруч." }, { text: "Местный окликает и спрашивает новости." }, { text: "Злая собака провожает вас лаем." }]
};
const DANGER = { "лес": 1, "подземелье": 1, "дорога": 0.6, "поселение": 0.2 };

/** Не больше одного события за переход; шанс растёт с длительностью и опасностью. rng(100) — кубик движка. */
export function rollTravelEvent(map, steps, rng) {
  for (const step of steps) {
    const type = nodeById(map, step.to).type;
    const chance = Math.min(LIMITS.chance, Math.round((step.minutes * (DANGER[type] ?? 0))));
    if (!chance || rng(100) > chance) continue;
    const table = TRAVEL_EVENTS[type];
    return { ...table[rng(table.length) - 1], at: step.to };
  }
  return null;
}
