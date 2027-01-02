// Действия игрока, меняющие мир: переход по карте и операции с вещами. Расчёты и проверки — только здесь.

import { ToolError, applyDamage, healthStatus, randomDie } from "../game-tools.js";
import { npcState } from "../pipeline/world.js";
import { route, rollTravelEvent, nodeById, passable, HOME } from "./map.js";
import { addItem, moveItem, equipItem, useItem, typeOf, itemsOf } from "./items.js";
import { addEffect, defenseOf, reduceDamage } from "./rules.js";

const player = (state) => state.game.entities.find((e) => e.kind === "player");

/** Игрок переходит в другое место: оставшиеся остаются там, кто уже был на месте — появляется в сцене. */
export function setHere(state, to) {
  const from = state.map.here;
  if (to === from) return;
  for (const character of state.characters.filter((c) => c.type === "npc")) {
    const data = npcState(state, character.id);
    if (data.present) data.loc = from;
    data.present = data.loc === to;
  }
  state.map.here = to;
  state.current = ""; // «что происходит сейчас» относилось к прежнему месту
}

/** Путь по открытым переходам с возможным событием. Если игрок свалился по дороге, дальше он не идёт. */
export function travel(state, to, { rng = randomDie, onStep = null } = {}) {
  const map = state.map;
  const target = nodeById(map, to);
  if (!target) throw new ToolError("Нет такого места");
  if (to === map.here) throw new ToolError("Вы уже здесь");
  const steps = route(map, map.here, to);
  if (!steps) throw new ToolError(`Пройти в «${target.name}» сейчас нельзя`);
  const event = rollTravelEvent(map, steps, rng);
  const facts = [];
  let walked = steps;
  if (event) {
    facts.push(event.text);
    const me = player(state);
    if (event.damage && me) applyDamage(me, reduceDamage(event.damage, defenseOf(state, "player")));
    if (event.effect) addEffect(state, "player", event.effect);
    if (event.item) try { addItem(state, event.item, "player", 1); } catch (error) { if (!(error instanceof ToolError)) throw error; }
    if (me && healthStatus(me) !== "conscious") walked = steps.slice(0, steps.findIndex((s) => s.to === event.at) + 1);
  }
  // переход могли закрыть уже во время пути — дальше него не пройти
  let at = map.here;
  const done = [];
  for (const step of walked) {
    onStep?.(step);
    if (!passable(map, at, step.to)) break;
    done.push(step);
    at = step.to;
  }
  walked = done;
  if (!walked.length) throw new ToolError(`Пройти в «${target.name}» сейчас нельзя`);
  const arrived = walked.at(-1).to;
  const names = walked.map((s) => nodeById(map, s.to).name);
  setHere(state, arrived);
  facts.unshift(`Путь: ${names.join(" → ")}.`);
  if (arrived !== to) facts.push(`Дойти до «${target.name}» не удалось.`);
  return { minutes: walked.reduce((sum, s) => sum + s.minutes, 0), facts, arrived };
}

/** Хранилища, стоящие в этом месте. */
export const boxesHere = (state) => Object.entries(state.inv.boxes).filter(([, b]) => b.loc === state.map.here).map(([id, b]) => ({ id, ...b }));

/** Что игрок может тронуть: свои вещи, то, что лежит здесь, и содержимое хранилищ рядом. */
export const reachable = (state) => [...itemsOf(state, "c:player"), ...itemsOf(state, `l:${state.map.here}`),
  ...boxesHere(state).flatMap((b) => itemsOf(state, `b:${b.id}`))];

export function itemAction(state, { action, item, target, qty }) {
  const found = reachable(state).find((i) => i.uid === item);
  if (!found) throw new ToolError("Такой вещи под рукой нет");
  const name = typeOf(state, found.type).name;
  const mine = found.holder === "c:player";
  if (action !== "take" && !mine) throw new ToolError(`${name}: сначала возьмите это`);
  switch (action) {
    case "take":
      if (mine) throw new ToolError(`${name}: уже у вас`);
      moveItem(state, item, "player", qty);
      return `Вы берёте: ${name}.`;
    case "drop":
      delete found.equipped;
      moveItem(state, item, `l:${state.map.here}`, qty);
      return `Вы оставляете здесь: ${name}.`;
    case "put": {
      const box = boxesHere(state).find((b) => b.id === target) ?? boxesHere(state)[0];
      if (!box) throw new ToolError("Положить некуда: здесь нет хранилища");
      delete found.equipped;
      moveItem(state, item, `b:${box.id}`, qty);
      return `Вы кладёте ${name} в «${box.name}».`;
    }
    case "give": {
      if (!target || !state.characters.some((c) => c.id === target && c.type === "npc") || !npcState(state, target).present) throw new ToolError("Отдавать некому");
      delete found.equipped;
      moveItem(state, item, target, qty ?? 1);
      return `Вы отдаёте ${name} — ${state.characters.find((c) => c.id === target).name}.`;
    }
    case "equip": equipItem(state, item, true); return `Надето: ${name}.`;
    case "unequip": equipItem(state, item, false); return `Снято: ${name}.`;
    case "use": {
      const result = useItem(state, item, player(state), (effect) => addEffect(state, "player", effect));
      return `Вы используете: ${result.name}.${result.healed ? ` Восстановлено здоровья: ${result.healed}.` : ""}${result.effect ? ` Вы — ${result.effect}.` : ""}`;
    }
    default: throw new ToolError(`Неизвестное действие с вещью: ${action}`);
  }
}
