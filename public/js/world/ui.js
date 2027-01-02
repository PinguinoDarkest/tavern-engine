// Вкладка «Мастер»: где игрок, пути отсюда, вещи и состояния. Всё меняется теми же функциями, что и в игре.

import { element } from "../dialogue-renderer.js";
import { ToolError } from "../game-tools.js";
import { nodeById } from "./map.js";
import { ITEM_TYPES, typeOf, addItem, removeItem, weightOf, capacityOf } from "./items.js";
import { itemAction, reachable } from "./actions.js";
import { effectsOf, removeEffect } from "./rules.js";

const button = (text, title, run) => {
  const node = element("button", "button button-quiet", text);
  Object.assign(node, { type: "button", title });
  node.addEventListener("click", run);
  return node;
};

export function renderWorld(container, state, changed) {
  const again = () => renderWorld(container, state, changed);
  const note = element("p", "muted");
  const act = (run) => () => {
    try { run(); } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      note.textContent = error.message;
      return;
    }
    changed();
    again();
  };
  const here = nodeById(state.map, state.map.here);

  const exits = element("ul", "scene-notes");
  for (const edge of state.map.edges.filter((e) => !e.hidden && (e.a === here.id || e.b === here.id))) {
    const other = nodeById(state.map, edge.a === here.id ? edge.b : edge.a);
    const item = element("li", "", `${other.name} — ${edge.minutes} мин${edge.closed ? " (закрыто)" : ""} `);
    item.append(button(edge.closed ? "Открыть" : "Закрыть", "Проход", act(() => { edge.closed = !edge.closed; })));
    exits.append(item);
  }

  const things = element("ul", "scene-notes");
  for (const stack of reachable(state)) {
    const type = typeOf(state, stack.type);
    const mine = stack.holder === "c:player";
    const where = mine ? (stack.equipped ? " (надето)" : "") : stack.holder.startsWith("b:") ? ` — ${state.inv.boxes[stack.holder.slice(2)].name}` : " — лежит здесь";
    const item = element("li", "", `${type.name}${stack.qty > 1 ? ` ×${stack.qty}` : ""}${where} `);
    const does = (text, action) => item.append(button(text, type.name, act(() => itemAction(state, { action, item: stack.uid }))));
    if (!mine) does("Взять", "take");
    else {
      if (type.use) does("Использовать", "use");
      if (type.slot) does(stack.equipped ? "Снять" : "Надеть", stack.equipped ? "unequip" : "equip");
      does("Оставить", "drop");
    }
    item.append(button("✕", "Убрать из игры", act(() => removeItem(state, stack.uid, stack.qty))));
    things.append(item);
  }

  const pick = element("select");
  for (const [id, type] of Object.entries({ ...ITEM_TYPES, ...state.inv.types })) {
    const option = element("option", "", type.name);
    option.value = id;
    pick.append(option);
  }
  const add = element("div", "field");
  add.append(element("label", "", "Выдать предмет игроку"), pick, button("Выдать", "Добавить в инвентарь", act(() => addItem(state, pick.value, "player", 1))));

  const effects = element("ul", "scene-notes");
  for (const effect of effectsOf(state, "player")) {
    const item = element("li", "", `${effect.name} `);
    item.append(button("✕", "Снять состояние", act(() => removeEffect(state, "player", effect.name))));
    effects.append(item);
  }

  const load = `${weightOf(state, "c:player").toFixed(1)} из ${capacityOf(state, "c:player")}`;
  container.replaceChildren(
    element("h4", "", `Вы здесь: ${here.name}`), exits,
    element("h4", "", `Вещи (ноша ${load})`), things, add,
    ...(effects.childElementCount ? [element("h4", "", "Состояния"), effects] : []),
    note
  );
}
