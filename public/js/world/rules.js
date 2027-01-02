// Ядро правил: состояния, модификаторы, защита. Все числа — здесь, а не в промптах.
// Без предметов и состояний результат проверки не отличается от прежнего.

import { CHARACTERISTICS } from "../pipeline/schemas.js";
import { applyDamage, healthStatus } from "../game-tools.js";
import { modifier } from "../hero.js";
import { equipped, typeOf } from "./items.js";

/** checks — к проверкам; mode — преимущество или помеха; defense — к защите; hourly — урон в час. */
export const EFFECTS = {
  "отравлен": { checks: -2, hourly: 1, minutes: 240 },
  "напуган": { mode: "disadvantage", minutes: 30 },
  "пьян": { checks: -2, minutes: 180 },
  "вдохновлён": { checks: 2, minutes: 60 },
  "защищён": { defense: 2, minutes: 60 },
  "истекает кровью": { hourly: 3, minutes: 120 }
};
export const MAX_EFFECTS = 6;

const entityOf = (state, id) => state.game.entities.find((e) => e.id === id || (id === "player" && e.kind === "player"));
export const effectsOf = (state, id) => (entityOf(state, id)?.effects ?? []).filter((e) => e.until === null || e.until > state.game.timeMinutes);

/** Повторное наложение продлевает срок, а не складывает штраф дважды. */
export function addEffect(state, id, name, minutes) {
  const entity = entityOf(state, id);
  if (!entity || entity.kind === "object" || !Object.hasOwn(EFFECTS, name)) return null;
  // minutes: null — постоянное состояние, держится до removeEffect
  const until = minutes === null ? null : state.game.timeMinutes + Math.max(1, Math.min(1440 * 7, Math.round(minutes ?? EFFECTS[name].minutes)));
  entity.effects ??= [];
  const old = entity.effects.find((e) => e.name === name);
  if (old) old.until = old.until === null || until === null ? null : Math.max(old.until, until);
  else if (entity.effects.length < MAX_EFFECTS) entity.effects.push({ name, until, since: state.game.timeMinutes });
  return old ?? entity.effects.at(-1);
}
export function removeEffect(state, id, name) {
  const entity = entityOf(state, id);
  const before = entity?.effects?.length ?? 0;
  if (before) entity.effects = entity.effects.filter((e) => e.name !== name);
  return before !== (entity?.effects?.length ?? 0);
}

const gear = (state, id) => equipped(state, id === "player" ? "player" : id).map((item) => typeOf(state, item.type));

/** Всё, что меняет бросок: характеристика героя, надетое, состояния. Преимущество и помеха гасят друг друга. */
export function checkContext(state, actor, characteristic) {
  const stat = actor === "player" && CHARACTERISTICS.includes(characteristic) ? modifier(state.hero?.stats?.[characteristic] ?? 10) : 0;
  const parts = stat ? [[characteristic, stat]] : [];
  for (const type of gear(state, actor)) if (type.checks?.[characteristic]) parts.push([type.name, type.checks[characteristic]]);
  const modes = new Set();
  for (const { name } of effectsOf(state, actor)) {
    if (EFFECTS[name]?.checks) parts.push([name, EFFECTS[name].checks]);
    if (EFFECTS[name]?.mode) modes.add(EFFECTS[name].mode);
  }
  return {
    modifier: parts.reduce((sum, [, v]) => sum + v, 0), parts,
    mode: modes.size === 1 ? [...modes][0] : "normal"
  };
}

export const defenseOf = (state, id) => gear(state, id).reduce((sum, t) => sum + (t.defense ?? 0), 0)
  + effectsOf(state, id).reduce((sum, e) => sum + (EFFECTS[e.name]?.defense ?? 0), 0);
export const weaponOf = (state, id) => gear(state, id).find((t) => t.damage) ?? null;
/** Защита уменьшает урон, но удачное попадание всегда наносит хотя бы 1. */
export const reduceDamage = (amount, defense) => (amount <= 0 ? 0 : Math.max(1, amount - defense));

/** Урон от состояний за прошедшее время и снятие истёкших. Повторный вызов ничего не добавляет. */
export function tickEffects(state) {
  const now = state.game.timeMinutes;
  const happened = [];
  for (const entity of state.game.entities) {
    if (!entity.effects?.length) continue;
    for (const effect of entity.effects) {
      const hourly = EFFECTS[effect.name]?.hourly;
      if (!hourly || healthStatus(entity) === "dead") continue;
      const hours = Math.floor((Math.min(now, effect.until ?? now) - effect.since) / 60);
      if (hours < 1) continue;
      effect.since += hours * 60;
      applyDamage(entity, hours * hourly);
      happened.push({ id: entity.id, text: `${entity.name}: ${effect.name}, урон ${hours * hourly}.` });
    }
    entity.effects = entity.effects.filter((e) => e.until === null || e.until > now);
  }
  return happened;
}
