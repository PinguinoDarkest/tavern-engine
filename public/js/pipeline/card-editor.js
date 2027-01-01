// Картотека персонажей: список с поиском, просмотр, правка, импорт и экспорт. Только стандартные поля.

import { rename } from "../names.js";
import { element } from "../dialogue-renderer.js";
import { suggestId, findCharacter, addNpc, cleanName, PLACEHOLDERS } from "../character-registry.js";
import { CARD_FIELDS, cleanCard, mergeCards } from "./cards.js";
import { npcState } from "./world.js";
import { exportData, parseImport } from "../card-io.js";

export const registryName = (name) => cleanName(name.replace(/\s*\(.*?\)/g, ""));
const jobLine = (card) => String(card.job ?? "").split(/[.;\n]/)[0];

const button = (text, onClick, className = "button") => {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
};

export function portraitImage(id, version, className = "avatar") {
  const img = element("img", className);
  img.alt = "";
  img.loading = "lazy";
  img.addEventListener("error", () => { img.src = `/${PLACEHOLDERS.npc}`; }, { once: true });
  img.src = `/assets/avatars/npcs/${id}.png${version ? `?v=${version}` : ""}`;
  return img;
}

/** Добавляет персонажа карточки в реестр (если нужно) и ставит или убирает из сцены. */
export function setPresent(state, card, present) {
  if (!findCharacter(state.characters, card.id)) addNpc(state.characters, { id: card.id, name: registryName(card.name) || card.id, color: card.color });
  npcState(state, card.id).present = present;
}

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
  const a = element("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * dialog — <dialog>; store: { base(), user(), save(userCards) } — таблица, свои правки и запись на диск.
 * Возвращает функцию open(id?): без id открывается список, id === "" — новая карточка.
 */
export function cardCatalog(dialog, { state, store, changed, upload, busy }) {
  const all = () => mergeCards(store.base(), store.user());
  const version = (id) => findCharacter(state.characters, id)?.avatarVersion;
  let current = null; // id открытой карточки
  let editing = false;

  const search = element("input");
  Object.assign(search, { type: "search", placeholder: "Поиск: имя, раса, занятие…" });
  const filter = element("select");
  for (const [value, text] of [["all", "Все"], ["present", "В сцене"], ["own", "Свои и изменённые"]]) {
    const option = element("option", "", text);
    option.value = value;
    filter.append(option);
  }
  const count = element("p", "status-note");
  const list = element("ul", "catalog-list");
  const view = element("div", "catalog-view");
  const status = element("p", "status-note");
  const file = element("input");
  Object.assign(file, { type: "file", accept: ".json,.md,application/json", hidden: true });

  const head = element("div", "catalog-head");
  head.append(
    element("h3", "", "Картотека персонажей"),
    button("➕ Новый", () => open("")),
    button("Импорт…", () => file.click()),
    button("Экспорт всех", () => exportCards(all(), "tavern-cards.json")),
    button("Экспорт своих", () => exportCards(store.user(), "tavern-my-cards.json")),
    button("Закрыть", () => dialog.close())
  );
  const side = element("div", "catalog-side");
  side.append(search, filter, count, list);
  const body = element("div", "catalog-body");
  body.append(side, view);
  const back = button("← К списку", () => { current = null; editing = false; dialog.classList.remove("has-card"); refresh(); }, "button catalog-back");
  dialog.replaceChildren(head, status, back, body, file);

  async function exportCards(cards, name) {
    if (!cards.length) { status.textContent = "Экспортировать нечего: своих карточек пока нет"; return; }
    status.textContent = "Готовлю файл…";
    const portraits = {};
    for (const card of cards) {
      const response = await fetch(`/assets/avatars/npcs/${card.id}.png`, { cache: "no-store" }).catch(() => null);
      if (response?.status === 200) portraits[card.id] = await blobToDataUrl(await response.blob());
    }
    download(name, exportData(cards, portraits));
    status.textContent = `Выгружено карточек: ${cards.length}, портретов: ${Object.keys(portraits).length}`;
  }

  file.addEventListener("change", async () => {
    const source = file.files[0];
    file.value = "";
    if (!source) return;
    if (busy()) { status.textContent = "Дождитесь конца хода"; return; }
    try {
      const data = parseImport(await source.text(), source.name);
      const existing = new Set(all().map((c) => c.id));
      const clash = data.cards.filter((c) => existing.has(c.id));
      const replace = clash.length > 0 && confirm(`Уже есть ${clash.length}: ${clash.slice(0, 5).map((c) => c.name).join(", ")}${clash.length > 5 ? "…" : ""}.\nОК — заменить их, Отмена — добавить только новых.`);
      const cards = data.cards.filter((c) => replace || !existing.has(c.id));
      if (!cards.length) { status.textContent = "Новых карточек в файле нет"; return; }
      const ids = new Set(cards.map((c) => c.id));
      await store.save([...store.user().filter((c) => !ids.has(c.id)), ...cards]);
      let portraits = 0;
      for (const card of cards) {
        if (!data.portraits[card.id]) continue;
        const blob = await (await fetch(data.portraits[card.id])).blob();
        const response = await fetch(`/api/avatar/npc/${card.id}`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: blob });
        if (response.ok) {
          portraits++;
          const character = findCharacter(state.characters, card.id);
          if (character) character.avatarVersion = Date.now();
        }
      }
      cards.forEach(syncRegistry);
      changed();
      open(cards[0].id);
      status.textContent = `Импортировано: ${cards.length}${portraits ? `, портретов: ${portraits}` : ""}${data.skipped ? `, пропущено негодных: ${data.skipped}` : ""}. В сцену персонажи добавляются кнопкой на карточке.`;
    } catch (error) { status.textContent = `Импорт не удался: ${error.message}`; }
  });

  /** Имя и цвет в реестре следуют за карточкой. */
  function syncRegistry(card) {
    const character = findCharacter(state.characters, card.id);
    if (!character) return;
    rename(character, registryName(card.name));
    if (card.color) character.color = card.color;
    const entity = state.game.entities.find((e) => e.id === card.id);
    if (entity) entity.name = character.name;
  }

  function drawList() {
    const query = search.value.trim().toLowerCase();
    const own = new Set(store.user().map((c) => c.id));
    const cards = all()
      .filter((c) => filter.value === "all" || (filter.value === "own" ? own.has(c.id) : state.npcs[c.id]?.present && findCharacter(state.characters, c.id)))
      .filter((c) => !query || [c.name, c.race, c.job].join(" ").toLowerCase().includes(query))
      .sort((a, b) => a.name.localeCompare(b.name, "ru"));
    count.textContent = `Найдено: ${cards.length} из ${all().length}`;
    list.replaceChildren(...cards.map((card) => {
      const item = element("li");
      const row = button("", () => { current = card.id; editing = false; status.textContent = ""; refresh(); }, `catalog-item${card.id === current ? " active" : ""}`);
      const text = element("span");
      const present = state.npcs[card.id]?.present && findCharacter(state.characters, card.id);
      text.append(element("b", "", `${card.name}${present ? " ●" : ""}`), element("small", "", [card.race, jobLine(card)].filter(Boolean).join(" · ")));
      row.append(portraitImage(card.id, version(card.id)), text);
      item.append(row);
      return item;
    }));
  }

  function drawView() {
    const card = all().find((c) => c.id === current);
    if (editing) return drawForm(card);
    if (!card) { view.replaceChildren(element("p", "muted", "Выберите персонажа слева.")); return; }
    const present = Boolean(state.npcs[card.id]?.present && findCharacter(state.characters, card.id));
    const header = element("div", "card-header");
    const title = element("div", "card-main");
    const facts = element("dl", "card-facts");
    for (const [key, label] of CARD_FIELDS.slice(1, 5)) {
      const cell = element("div", key === "job" ? "wide" : "");
      cell.append(element("dt", "", label), element("dd", "", card[key] || "—"));
      facts.append(cell);
    }
    title.append(element("h4", "", card.name), facts);
    header.append(portraitImage(card.id, version(card.id), "card-face large"), title);
    const actions = element("div", "card-actions");
    const toggle = button(present ? "Убрать из сцены" : "Добавить в сцену", () => {
      if (busy()) { status.textContent = "Дождитесь конца хода"; return; }
      setPresent(state, card, !present);
      changed();
      refresh();
    }, "button button-primary");
    actions.append(toggle,
      button("Изменить", () => { editing = true; drawView(); }),
      button("Портрет…", () => upload(card.id)),
      button("Экспорт", () => exportCards([card], `${card.id}.json`)));
    const sections = CARD_FIELDS.filter(([key]) => !["name", "gender", "race", "age", "job"].includes(key) && card[key]).map(([key, label]) => {
      const node = element("details", "card-section");
      node.open = !["notes", "background"].includes(key);
      node.append(element("summary", "", key === "notes" ? `${label} (спойлеры)` : label.replace(/ \(.*\)$/, "")), element("p", "", card[key]));
      return node;
    });
    view.replaceChildren(header, actions, ...sections);
  }

  function drawForm(card) {
    const form = element("form", "card-form");
    const inputs = {};
    const main = element("div", "card-main card-grid");
    const head = element("div", "card-header");
    head.append(portraitImage(card?.id ?? "", card && version(card.id), "card-face large"), main);
    form.append(head);
    for (const [key, title, rows] of CARD_FIELDS) {
      const field = element("div", "field");
      const input = element(rows === 1 ? "input" : "textarea");
      if (rows === 1) input.type = "text"; else input.rows = rows;
      input.maxLength = 8000;
      if (key === "name") input.required = true;
      input.value = card?.[key] ?? "";
      inputs[key] = input;
      field.append(element("label", "", title), input);
      if (rows === 1) { if (key === "name" || key === "job") field.classList.add("wide"); main.append(field); }
      else form.append(field);
    }
    const color = element("input");
    color.type = "color";
    color.value = card?.color ?? "#b8ad98";
    const colorField = element("div", "field");
    colorField.append(element("label", "", "Цвет реплик"), color);
    const actions = element("div", "card-actions");
    const save = element("button", "button button-primary", "Сохранить");
    save.type = "submit";
    actions.append(save, button("Отмена", () => { editing = false; drawView(); }));
    if (card && store.user().some((c) => c.id === card.id)) {
      const inTable = store.base().some((c) => c.id === card.id);
      const revert = button(inTable ? "Вернуть как в таблице" : "Удалить карточку", async () => {
        if (!confirm(`${revert.textContent}?`)) return;
        try {
          await store.save(store.user().filter((c) => c.id !== card.id));
          const original = store.base().find((c) => c.id === card.id);
          if (original) syncRegistry(original);
          else {
            const index = state.characters.findIndex((c) => c.id === card.id);
            if (index !== -1) state.characters.splice(index, 1);
            current = null;
          }
          editing = false;
          changed();
          refresh();
        } catch (error) { status.textContent = `Не сохранено: ${error.message}`; }
      }, "button button-danger-outline");
      actions.append(revert);
    }
    form.append(colorField, actions);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy()) { status.textContent = "Дождитесь конца хода"; return; }
      let id = card?.id;
      if (!id) {
        const root = suggestId(inputs.name.value) || "npc";
        id = root;
        for (let n = 2; all().some((c) => c.id === id) || findCharacter(state.characters, id) || ["player", "master", "none", "general"].includes(id); n++) id = `${root.slice(0, 60)}_${n}`;
      }
      const next = cleanCard({ id, color: color.value, ...Object.fromEntries(CARD_FIELDS.map(([key]) => [key, inputs[key].value])) });
      if (!next) { status.textContent = "Укажите имя"; return; }
      try {
        await store.save([...store.user().filter((c) => c.id !== id), next]);
        if (!card) setPresent(state, next, true);
        syncRegistry(next);
        current = id;
        editing = false;
        changed();
        refresh();
        status.textContent = card ? "Сохранено" : "Персонаж создан и добавлен в сцену";
      } catch (error) { status.textContent = `Не сохранено: ${error.message}`; }
    });
    view.replaceChildren(form);
  }

  function refresh() {
    dialog.classList.toggle("has-card", editing || Boolean(current));
    drawList();
    drawView();
  }

  function open(id = null) {
    editing = id === "";
    current = id === "" ? null : id ?? current;
    status.textContent = "";
    if (id) { search.value = ""; filter.value = "all"; }
    refresh();
    if (!dialog.open) dialog.showModal();
  }

  search.addEventListener("input", drawList);
  filter.addEventListener("change", drawList);
  document.addEventListener("portrait-changed", () => { if (dialog.open && !editing) refresh(); });
  return open;
}
