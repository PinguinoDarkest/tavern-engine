// Текст о месте игрока для промптов обоих режимов.

import { nodeById, exitsOf } from "./map.js";
import { describeItems } from "./items.js";
import { effectsOf } from "./rules.js";
import { boxesHere } from "./actions.js";

/** Где стоит игрок, куда отсюда можно пройти и что лежит рядом. */
export function locationText(state) {
  const here = nodeById(state.map, state.map.here);
  const exits = exitsOf(state.map, here.id).map((x) => `${x.node.name} (${x.minutes} мин)`).join(", ");
  const floor = describeItems(state, `l:${here.id}`);
  const boxes = boxesHere(state).map((b) => `${b.name}: ${describeItems(state, `b:${b.id}`) || "пусто"}`);
  const own = describeItems(state, "c:player");
  const effects = effectsOf(state, "player").map((e) => e.name).join(", ");
  return [
    `Игрок сейчас: ${here.name}.${here.description ? ` ${here.description}` : ""}`,
    here.points?.length && `Примечательное: ${here.points.join(", ")}.`,
    exits && `Отсюда можно пройти: ${exits}.`,
    floor && `Здесь лежит: ${floor}.`,
    boxes.length && `Хранилища: ${boxes.join("; ")}.`,
    own && `У игрока: ${own}.`,
    effects && `Состояния игрока: ${effects}.`
  ].filter(Boolean).join("\n");
}

