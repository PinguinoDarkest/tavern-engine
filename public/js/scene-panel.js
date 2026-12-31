// Панель сцены, всегда на виду: место и время, кто здесь, здоровье и броски, заметки.

import { element } from "./dialogue-renderer.js";
import { describeTime, getHealth } from "./game-tools.js";
import { statusText } from "./tool-handler.js";
import { findCharacter } from "./character-registry.js";
import { npcState, presentNpcs } from "./pipeline/world.js";
import { byPriority, isShared } from "./pipeline/notes.js";
import { portraitImage, registryName } from "./pipeline/card-editor.js";

const NOTES_SHOWN = 5;
const ROLLS_SHOWN = 3;

function section(title, ...nodes) {
  const box = element("section", "scene-section");
  box.append(element("h4", "", title), ...nodes);
  return box;
}

/** Последние броски из ответов мастера. */
export function lastRolls(messages, limit = ROLLS_SHOWN) {
  return messages.flatMap((m) => (m.blocks ?? []).filter((b) => b.type === "tool_result")).slice(-limit).reverse();
}

export function renderScene(container, { state, openNpc, openCatalog, openNotes, openHero }) {
  const player = findCharacter(state.characters, "player");
  const me = element("button", "scene-person");
  me.type = "button";
  me.title = "Лист персонажа";
  const meText = element("span");
  meText.append(element("b", "", player.name), element("small", "", [state.hero?.race, state.hero?.job].filter(Boolean).join(" · ") || "Лист персонажа"));
  me.append(portraitImage("player", player.avatarVersion), meText);
  me.addEventListener("click", () => openHero());

  const now = describeTime(state.game.timeMinutes);
  const clock = element("div", "scene-clock");
  clock.append(element("strong", "", `День ${now.day} · ${now.time}`), element("span", "muted", document.getElementById("location-name").textContent));

  const people = element("ul", "scene-people");
  for (const npc of presentNpcs(state)) {
    const data = npcState(state, npc.id);
    const item = element("li");
    const row = element("button", "scene-person");
    row.type = "button";
    row.title = "Быстрый просмотр";
    const text = element("span");
    const name = element("b", "", npc.name);
    if (npc.color) name.style.color = npc.color;
    text.append(name, element("small", "", [data.mood, data.busy, data.place].filter(Boolean).join(" · ")));
    row.append(portraitImage(npc.id, npc.avatarVersion), text);
    row.addEventListener("click", () => openNpc(npc.id));
    item.append(row);
    people.append(item);
  }
  if (!people.childElementCount) people.append(element("li", "muted", "Никого"));
  const add = element("button", "button button-secondary full-width", "Картотека…");
  add.type = "button";
  add.addEventListener("click", () => openCatalog());

  const health = state.game.entities.filter((e) => e.kind !== "object").map((entity) => {
    const h = getHealth(entity);
    const row = element("div", "entity");
    const name = findCharacter(state.characters, entity.kind === "player" ? "player" : entity.id)?.name ?? registryName(h.name);
    row.append(element("span", "", name), element("span", "", `${h.hp}/${h.maxHp} HP${statusText(h.status)}`));
    return row;
  });
  const rolls = lastRolls(state.messages).map((block) => element("div", `tool-line${block.ok ? "" : " failed"}`, block.content));

  const notes = element("ul", "scene-notes");
  const shared = state.notes.filter(isShared);
  for (const note of byPriority(shared).slice(0, NOTES_SHOWN)) {
    const item = element("li");
    item.append(element("b", "", String(note.priority)), ` ${note.text}`);
    notes.append(item);
  }
  if (!notes.childElementCount) notes.append(element("li", "muted", "Пока пусто"));
  const more = element("button", "button button-quiet full-width", `Все заметки (${shared.length})`);
  more.type = "button";
  more.addEventListener("click", openNotes);

  container.replaceChildren(
    section("Сейчас", clock),
    section("Мой персонаж", me),
    section("В сцене", people, add),
    section("Здоровье и броски", ...health, ...rolls),
    section("Заметки", notes, more)
  );
}
