// Время мира: длительность действий, очередь событий, расписания и задачи NPC.
// Модель только называет длительность из списка и предлагает задачи; считает и применяет всё движок,
// без запросов к модели. Единый источник времени — state.game.timeMinutes (минуты).

import { findCharacter } from "../character-registry.js";
import { describeTime } from "../game-tools.js";
import { npcState } from "./world.js";
import { nodeByName, route, HOME } from "../world/map.js";

export const DURATIONS = { instant: 1, short: 2, talk: 5, task: 30, long: 120, night: 480 };
export const durationOf = (claim) => {
  const name = claim.kind === "speech" && ["long", "night"].includes(claim.duration) ? "task" : claim.duration; // реплика не длится часами
  return DURATIONS[name] ?? DURATIONS.talk;
};

const DAY = 1440;
export const LIMITS = { events: 60, tasks: 30, slots: 12, text: 200, ahead: 30 * DAY };
const HALL = /^(в )?зал[еу]?$/i;
const clip = (s, n = LIMITS.text) => String(s ?? "").trim().slice(0, n);

export function normalizeWorld(saved) {
  const data = saved && typeof saved === "object" ? saved : {};
  const list = (items, ok, max) => (Array.isArray(items) ? items : []).filter((x) => x && typeof x.id === "string" && ok(x)).slice(-max);
  return {
    seq: Number.isInteger(data.seq) ? data.seq : 0,
    events: list(data.events, (e) => Number.isFinite(e.at) && typeof e.text === "string", LIMITS.events),
    tasks: list(data.tasks, (t) => typeof t.npc === "string" && Number.isFinite(t.end), LIMITS.tasks)
  };
}
const world = (state) => (state.world ??= normalizeWorld());

/** Отложенное событие. type: "announce" — что-то происходит; "task" — заканчивается задача. */
export function scheduleEvent(state, { at, text, type = "announce", npc = null, task = null, source = "мастер" }) {
  const w = world(state);
  if (!Number.isFinite(at) || at > state.game.timeMinutes + LIMITS.ahead || !clip(text)) return null;
  const event = { id: `e${++w.seq}`, seq: w.seq, at: Math.max(at, state.game.timeMinutes), type, npc, task, text: clip(text), source, status: "pending" };
  w.events.push(event);
  // переполнение: уходят сначала уже выполненные
  while (w.events.length > LIMITS.events) w.events.splice(Math.max(0, w.events.findIndex((e) => e.status !== "pending")), 1);
  return event;
}

export function cancelEvent(state, id) {
  const event = world(state).events.find((e) => e.id === id && e.status === "pending");
  if (!event) return false;
  event.status = "cancelled";
  return true;
}

export const activeTask = (state, npcId) => world(state).tasks.find((t) => t.npc === npcId && t.status === "running") ?? null;

/** Занять NPC делом на время. Пока дело идёт, расписание и фоновая болтовня его не уводят. */
export function assignTask(state, { npc, what, minutes, source = "мастер" }) {
  const w = world(state);
  const length = Math.max(1, Math.min(DAY, Math.round(Number(minutes)) || 0));
  if (!findCharacter(state.characters, npc) || !clip(what, 80) || activeTask(state, npc)) return null;
  const now = state.game.timeMinutes;
  const task = { id: `t${++w.seq}`, npc, what: clip(what, 80), start: now, end: now + length, status: "running", source };
  w.tasks.push(task);
  while (w.tasks.length > LIMITS.tasks) w.tasks.splice(Math.max(0, w.tasks.findIndex((t) => t.status !== "running")), 1);
  npcState(state, npc).busy = task.what;
  scheduleEvent(state, { at: task.end, type: "task", npc, task: task.id, text: `Закончено: ${task.what}.`, source });
  return task;
}

/** Прервать или отменить задачу: сама она уже не завершится. */
export function stopTask(state, id, status = "cancelled") {
  const task = world(state).tasks.find((t) => t.id === id && t.status === "running");
  if (!task) return false;
  task.status = status;
  for (const e of world(state).events) if (e.task === id && e.status === "pending") e.status = "cancelled";
  const data = npcState(state, task.npc);
  if (data.busy === task.what) data.busy = "";
  return true;
}

// ---------- расписания ----------

const minuteOfDay = (text) => {
  const [, h, m] = /^(\d{1,2}):(\d{2})$/.exec(text) ?? [];
  return h === undefined || h > 24 || m > 59 ? null : (Number(h) * 60 + Number(m)) % DAY;
};
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** Строки «08:00-12:00 | зал | разливает пиво». Негодные строки отбрасываются. */
export function parseSchedule(text) {
  return String(text ?? "").split("\n").map((line) => {
    const [time = "", place = "", activity = ""] = line.split("|").map((s) => s.trim());
    const [from, to] = time.split(/[-–—]/).map((s) => minuteOfDay(s.trim()));
    return from === null || to === null || to === undefined || from === to || !place
      ? null : { from, to, place: clip(place, 80), activity: clip(activity, 80) };
  }).filter(Boolean).slice(0, LIMITS.slots);
}
export const formatSchedule = (slots = []) => slots.map((s) => `${hhmm(s.from)}-${hhmm(s.to)} | ${s.place}${s.activity ? ` | ${s.activity}` : ""}`).join("\n");

/** Занятие по расписанию в эту минуту; интервал может переходить через полночь. Первый подходящий. */
export function slotAt(slots, time) {
  const m = time % DAY;
  return (slots ?? []).find((s) => (s.from < s.to ? m >= s.from && m < s.to : m >= s.from || m < s.to)) ?? null;
}

// ---------- продвижение мира ----------

/**
 * Догоняет мир до текущего времени: события по порядку, затем расписания. Повторный вызов ничего не делает.
 * canMove(id) — можно ли сейчас увести или привести NPC; move(id, present, reason) выполняет переход.
 * Возвращает то, что случилось: { text, ids } — ids свидетелей.
 */
export function advanceWorld(state, { move = null, keep = [] } = {}) {
  const w = world(state);
  const now = state.game.timeMinutes;
  const happened = [];
  const room = () => state.characters.filter((c) => c.type === "npc" && npcState(state, c.id).present).map((c) => c.id);
  const due = () => w.events.filter((e) => e.status === "pending" && e.at <= now).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
  for (let event = due(); event; event = due()) {
    event.status = "done"; // отмечается до выполнения: повторный запуск невозможен
    const npc = event.npc ? findCharacter(state.characters, event.npc) : null;
    if (event.npc && (!npc || npcState(state, event.npc).present === undefined)) { event.status = "cancelled"; continue; }
    if (event.type === "task") {
      const task = w.tasks.find((t) => t.id === event.task && t.status === "running");
      if (!task) { event.status = "cancelled"; continue; }
      task.status = "done";
      const data = npcState(state, task.npc);
      if (data.busy === task.what) data.busy = "";
      happened.push({ text: `${npc.name}: закончено дело «${task.what}».`, ids: data.present ? room() : [task.npc] });
    } else {
      happened.push({ text: event.text, ids: room() });
    }
  }
  for (const character of state.characters.filter((c) => c.type === "npc")) {
    const data = npcState(state, character.id);
    const slot = slotAt(data.schedule, now);
    const down = state.game.entities.some((e) => e.id === character.id && e.hp <= 0);
    if (!slot || down || activeTask(state, character.id) || (data.holdUntil ?? 0) > now) continue;
    const map = state.map;
    const node = map ? nodeByName(map, slot.place) : null;
    // куда ведёт расписание: узел карты; незнакомое название — «где-то вне сцены»
    const target = node?.id ?? (HALL.test(slot.place) ? HOME : null);
    const here = map ? target === map.here : HALL.test(slot.place);
    const from = data.present ? map?.here : data.loc;
    if (map && target && from && from !== target && !route(map, from, target)) continue; // пути нет — остаётся где был
    if (data.present !== here) {
      if (!move || keep.includes(character.id)) continue;
      const before = room();
      if (!move(character.id, here, slot.activity || (here ? "пришло время" : slot.place))) continue;
      happened.push({
        text: here ? `${character.name} появляется ${!map || map.here === HOME ? "в зале" : "здесь"}.` : `${character.name} уходит: ${slot.place}.`,
        ids: here ? room() : before
      });
    }
    if (target) data.loc = target;
    else delete data.loc;
    data.place = here ? "" : slot.place;
    data.busy = slot.activity;
  }
  return happened;
}

export function pendingList(state) {
  const at = (min) => { const t = describeTime(min); return `день ${t.day}, ${t.time}`; };
  return [
    ...world(state).tasks.filter((t) => t.status === "running")
      .map((t) => ({ id: t.id, kind: "task", text: `${findCharacter(state.characters, t.npc)?.name ?? t.npc}: ${t.what} — до ${at(t.end)}` })),
    ...world(state).events.filter((e) => e.status === "pending" && e.type === "announce").sort((a, b) => a.at - b.at || a.seq - b.seq)
      .map((e) => ({ id: e.id, kind: "event", text: `${at(e.at)}: ${e.text}` }))
  ];
}
