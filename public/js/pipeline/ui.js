// Интерфейс конвейера: настройки ролей, индикатор этапа, журнал этапов, участники сцены.

import { element } from "../dialogue-renderer.js";
import { findCharacter } from "../character-registry.js";
import { ROLES } from "./roles.js";
import { distributeTokens, budgetWarnings } from "../budget.js";
import { parseSchedule, formatSchedule, pendingList, cancelEvent, stopTask } from "./clock.js";
import { npcState, STATE_FIELDS } from "./world.js";
import { renderCampaign } from "../campaign/ui.js";
import { renderWorld } from "../world/ui.js";
import { GENERAL, MASTER, LIMITS as NOTES, byPriority, addNote, isShared } from "./notes.js";

const DOTS = 4;
const STAGE_KEEP = 10;

/** «Изучаю заявку.» → «....» по точке в секунду, пока идёт запрос. */
export function stageIndicator() {
  let timer = null;
  let node = null;
  let label = "";
  let dots = 1;
  const draw = () => { if (node) node.textContent = `${label}${".".repeat(dots)}`; };
  return {
    show(article, text) {
      if (text !== label) { label = text; dots = 1; }
      node = article.querySelector(".stage") ?? element("div", "stage");
      article.append(node);
      draw();
      timer ??= setInterval(() => { dots = (dots % DOTS) + 1; draw(); }, 1000);
    },
    stop() {
      clearInterval(timer);
      timer = null;
      node?.remove();
      node = null;
      label = "";
    }
  };
}

/** Нагрузка на модель за ход одной строкой: для журнала этапов и выгрузки диалога. */
export function usageLine(item) {
  const { usage } = item;
  const calls = (item.stages ?? []).filter((s) => s.stage !== "check");
  const seconds = ((usage?.ms ?? calls.reduce((sum, s) => sum + (s.ms ?? 0), 0)) / 1000).toFixed(1);
  if (!usage) return `запросов ${calls.length} · ${seconds} с`;
  const name = (role) => ROLES[role]?.title ?? "Мастер (моно)";
  return [
    `запросов ${usage.used} из ${usage.limit}${usage.outside ? ` (+ Летописец ${usage.outside})` : ""}`,
    `${seconds} с`,
    usage.retries && `повторов ${usage.retries}`,
    usage.refused.length && `не хватило лимита: ${usage.refused.map(name).join(", ")}`,
    Object.entries(usage.byRole).map(([role, n]) => `${name(role)} ${n}`).join(", ")
  ].filter(Boolean).join(" · ");
}

export function stagesView(item) {
  const calls = item.stages.filter((s) => s.stage !== "check");
  const tokens = calls.reduce((sum, s) => sum + (s.tokens ?? 0), 0);
  const root = element("details", "stages");
  root.append(element("summary", "", `Этапы хода: ${usageLine(item)}${tokens ? ` · ${tokens} ток.` : ""}`));
  // содержимое строится только при открытии: журнал большой, а перерисовок много
  root.addEventListener("toggle", () => {
    if (!root.open || root.childElementCount > 1) return;
    for (const stage of item.stages) {
      const node = element("details");
      const info = [stage.attempt > 1 && `попытка ${stage.attempt}`, stage.requests > 1 && `запросов ${stage.requests}`, stage.by && `вызвал: ${stage.by}`, stage.ms !== undefined && `${(stage.ms / 1000).toFixed(1)} с`, stage.tokens && `${stage.tokens} ток.`, stage.error && `ошибка: ${stage.error}`];
      node.append(element("summary", "", [stage.label, ...info].filter(Boolean).join(" · ")));
      for (const [title, value] of [["Запрос", stage.request], ["Размышления", stage.reasoning], ["Сырой ответ", stage.raw], ["Результат", stage.parsed], ["Примечание", stage.note]]) {
        if (value) node.append(element("div", "stage-title", title), element("pre", "", value));
      }
      root.append(node);
    }
  });
  return root;
}

/** Журнал этапов хранится только для последних ходов, чтобы не переполнить браузер. */
export function trimStages(messages) {
  messages.filter((m) => m.stages?.length).slice(0, -STAGE_KEEP).forEach((m) => { delete m.stages; });
}

function check(text, checked, onChange) {
  const label = element("label", "check");
  const input = element("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  label.append(input, ` ${text}`);
  return label;
}

function numberField(text, value, { min, max, step = 1 }, onChange) {
  const field = element("div", "field");
  const input = element("input");
  Object.assign(input, { type: "number", min, max, step, value });
  input.addEventListener("change", () => {
    const next = Math.max(min, Math.min(max, Number(input.value)));
    if (Number.isFinite(next)) onChange(next);
    input.value = Number.isFinite(next) ? next : value;
  });
  field.append(element("label", "", text), input);
  return field;
}

export function renderRoles(container, state, models, changed) {
  const settings = state.pipeline;
  const nodes = [
    check("Летописец: заметки (+1 запрос раз в несколько сообщений)", settings.chronicler, (v) => { settings.chronicler = v; changed(); }),
    numberField("Летописец: раз в столько сообщений (не раньше пятого)", settings.notesEvery, { min: 1, max: 10 }, (v) => { settings.notesEvery = v; changed(); }),
    check("Мастер игры: ведёт сюжет (+1 запрос)", settings.master, (v) => { settings.master = v; changed(); }),
    check("Мастер может вводить и выводить NPC", settings.masterMoves, (v) => { settings.masterMoves = v; changed(); }),
    check("Фоновая жизнь: разговоры, песни, посетители (+1 запрос)", settings.background, (v) => { settings.background = v; changed(); }),
    check("Проверка повествования моделью (+1 запрос)", settings.verifier, (v) => { settings.verifier = v; changed(); }),
    numberField("Ждать ответ модели, секунд", settings.limits.timeoutSec, { min: 30, max: 1800 }, (v) => { settings.limits.timeoutSec = v; changed(); }),
    numberField("Жёсткий лимит запросов за ход (без Летописца)", settings.limits.llmCalls, { min: 5, max: 20 }, (v) => { settings.limits.llmCalls = v; changed(); }),
    numberField("Первичных реакций NPC за ход", settings.limits.actors, { min: 1, max: 6 }, (v) => { settings.limits.actors = v; changed(); }),
    numberField("Глубина цепочки ответов между NPC", settings.limits.replyDepth, { min: 0, max: 4 }, (v) => { settings.limits.replyDepth = v; changed(); }),
    numberField("Повторов при ошибке формата", settings.limits.retries, { min: 0, max: 2 }, (v) => { settings.limits.retries = v; changed(); })
  ];
  for (const [name, def] of Object.entries(ROLES)) {
    const role = settings.roles[name];
    const box = element("details", "role");
    box.append(element("summary", "", def.title));
    const field = element("div", "field");
    const select = element("select");
    for (const id of ["", ...new Set([...models.map((m) => m.id), role.model].filter(Boolean))]) {
      const option = element("option", "", id || "Та же, что в чате");
      option.value = id;
      select.append(option);
    }
    select.value = role.model;
    select.addEventListener("change", () => { role.model = select.value; changed(); });
    field.append(element("label", "", "Модель"), select);
    const note = element("p", "muted");
    const describe = () => {
      note.textContent = [
        role.manual ? "Лимит задан вручную: авторасчёт по контексту его не меняет." : "Лимит считается по контексту модели.",
        settings.context ? ` На запрос этой роли остаётся около ${Math.max(0, settings.context - role.maxTokens)} токенов.` : "",
        budgetWarnings(state).includes(name) ? " ⚠ Ответ занимает больше половины контекста." : ""
      ].join("");
    };
    describe();
    box.append(
      field,
      check("/think (без галочки — /no_think)", role.think, (v) => { role.think = v; changed(); }),
      numberField("Температура", role.temperature, { min: 0, max: 2, step: 0.05 }, (v) => { role.temperature = v; changed(); }),
      numberField("Максимум токенов ответа", role.maxTokens, { min: 64, max: 16384, step: 64 }, (v) => { role.maxTokens = v; role.manual = true; changed(); describe(); }),
      note
    );
    nodes.push(box);
  }
  if (settings.context) {
    const reset = element("button", "button button-secondary full-width", "Вернуть авторасчёт лимитов");
    reset.type = "button";
    reset.addEventListener("click", () => {
      for (const role of Object.values(settings.roles)) delete role.manual;
      if (settings.context) distributeTokens(state, settings.context);
      changed();
      renderRoles(container, state, models, changed);
    });
    nodes.push(reset);
  }
  container.replaceChildren(...nodes);
}

/** Изменяемые данные NPC: видно, что накопилось за игру, и можно поправить. */
/** Личные заметки одного NPC: то, что знает он, но не все. */
export function npcNotes(state, id, changed) {
  const notes = byPriority(state.notes.filter((n) => n.owners.includes(id)));
  if (!notes.length) return [];
  const list = element("ul", "scene-notes");
  for (const note of notes) {
    const item = element("li");
    const remove = element("button", "button button-quiet", "✕");
    remove.type = "button";
    remove.title = "Удалить заметку";
    remove.addEventListener("click", () => { state.notes.splice(state.notes.indexOf(note), 1); item.remove(); changed(); });
    item.append(element("b", "", String(note.priority)), ` ${note.text} `, remove);
    list.append(item);
  }
  return [element("h4", "", "Заметки"), list];
}

export function stateEditor(state, id, data, changed) {
  const box = element("details", "role");
  box.append(element("summary", "", "Состояние и отношения"));
  const input = (title, value, onChange) => {
    const field = element("div", "field");
    const node = element("input");
    Object.assign(node, { type: "text", maxLength: 80, value: value ?? "" });
    node.addEventListener("change", () => { onChange(node.value.trim()); changed(); });
    field.append(element("label", "", title), node);
    box.append(field);
  };
  for (const [key, title] of STATE_FIELDS) input(title, data[key], (v) => { data[key] = v; });
  const plan = element("textarea");
  Object.assign(plan, { rows: 4, value: formatSchedule(data.schedule), placeholder: "08:00-12:00 | зал | разливает пиво\n23:00-07:00 | комната | спит" });
  plan.addEventListener("change", () => { data.schedule = parseSchedule(plan.value); plan.value = formatSchedule(data.schedule); delete data.holdUntil; changed(); });
  const planField = element("div", "field");
  planField.append(element("label", "", "Расписание: время | место | занятие («зал» — здесь, с игроком)"), plan);
  box.append(planField);
  for (const other of state.characters.filter((c) => c.id !== id && (c.type === "player" || npcState(state, c.id).present))) {
    const target = other.type === "player" ? "player" : other.id;
    input(`Отношение к «${other.name}» (пусто — нейтрально)`, data.relations?.[target], (v) => {
      data.relations ??= {};
      if (v) data.relations[target] = v; else delete data.relations[target];
    });
  }
  return box;
}

/** Вкладка «Персонажи»: вход в картотеку. */
export function renderCast(container, state, canon, changed, openCatalog) {
  const open = element("button", "button button-primary full-width", `Картотека персонажей (${canon.cards.length})`);
  open.type = "button";
  open.addEventListener("click", () => openCatalog());
  container.replaceChildren(open, element("p", "muted", "Кто сейчас в сцене — на левой панели."));
}

/** Вкладка «Мастер»: куда мастер ведёт сюжет. */
export function renderPlot(container, state, changed) {
  const plot = element("details", "role");
  const area = element("textarea");
  Object.assign(area, { rows: 6, maxLength: 1200, value: state.plot, placeholder: "Мастер заполнит сам. Можно подсказать, куда вести сюжет." });
  area.addEventListener("change", () => { state.plot = area.value.trim(); changed(); });
  plot.append(element("summary", "", "Сюжет мастера (спойлеры)"), area);
  plot.open = container.querySelector("details")?.open ?? false;
  const now = element("textarea");
  Object.assign(now, { rows: 4, maxLength: 700, value: state.current, placeholder: "Пока действует стартовая сцена из вкладки «Промпт». Дальше это поле ведёт мастер." });
  now.addEventListener("change", () => { state.current = now.value.trim(); changed(); });
  const field = element("div", "field");
  field.append(element("label", "", "Что происходит сейчас"), now);
  const laws = element("textarea");
  Object.assign(laws, { rows: 4, maxLength: 2000, value: state.worldRules, placeholder: "То, что верно всегда: магии нет, оружие сдают у входа… Стартовая сцена из «Промпта» — только начало." });
  laws.addEventListener("change", () => { state.worldRules = laws.value.trim(); changed(); });
  const lawsField = element("div", "field");
  lawsField.append(element("label", "", "Постоянные правила мира"), laws);
  const pending = element("ul", "scene-notes");
  for (const entry of pendingList(state)) {
    const item = element("li", "", `${entry.text} `);
    const cancel = element("button", "button button-quiet", "✕");
    cancel.type = "button";
    cancel.title = "Отменить";
    cancel.addEventListener("click", () => { (entry.kind === "task" ? stopTask : cancelEvent)(state, entry.id); changed(); renderPlot(container, state, changed); });
    item.append(cancel);
    pending.append(item);
  }
  const world = element("div");
  if (state.map) renderWorld(world, state, changed);
  const saves = element("div");
  if (state.cast) renderCampaign(saves, state, changed);
  container.replaceChildren(world, saves, lawsField, field, plot, ...(pending.childElementCount ? [element("h4", "", "Дела и ожидаемые события"), pending] : []));
}

const ownerName = (state, id) => ({ [GENERAL]: "все", [MASTER]: "только мастер" })[id] ?? findCharacter(state.characters, id)?.name ?? id;

/** Список заметок по убыванию важности, ручное добавление, правка важности и удаление. */
export function renderNotes(container, state, changed) {
  const pick = element("select");
  for (const [value, text] of [["recent", "последние по обновлению"], ["priority", "самые важные"]]) {
    const option = element("option", "", text);
    option.value = value;
    pick.append(option);
  }
  pick.value = state.pipeline.notesPick;
  pick.addEventListener("change", () => { state.pipeline.notesPick = pick.value; changed(); });
  const pickField = element("div", "field");
  pickField.append(element("label", "", `Какие ${NOTES.general} общих и ${NOTES.npc} своих давать ролям`), pick);

  const form = element("form");
  const text = element("input");
  Object.assign(text, { type: "text", maxLength: NOTES.text, required: true, placeholder: "Факт" });
  const owner = element("select");
  for (const id of [GENERAL, MASTER, ...state.characters.filter((c) => c.type === "npc").map((c) => c.id)]) {
    const option = element("option", "", `Знают: ${ownerName(state, id)}`);
    option.value = id;
    owner.append(option);
  }
  const priority = element("input");
  Object.assign(priority, { type: "number", min: 1, max: 10, value: 5, title: "Важность 1–10" });
  form.append(text, owner, priority, element("button", "button button-secondary full-width", "Добавить заметку"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    addNote(state, { text: text.value, priority: priority.value, owners: [owner.value], manual: true });
    changed();
  });

  const list = element("ol", "journal");
  for (const note of byPriority(state.notes.filter(isShared))) {
    const item = element("li");
    const level = element("input", "note-priority");
    Object.assign(level, { type: "number", min: 1, max: 10, value: note.priority, title: "Важность" });
    level.addEventListener("change", () => { note.priority = Math.max(1, Math.min(10, Math.round(Number(level.value)) || 1)); changed(); });
    const remove = element("button", "button button-danger-outline", "Удалить");
    remove.type = "button";
    remove.addEventListener("click", () => { state.notes.splice(state.notes.indexOf(note), 1); changed(); });
    const row = element("div", "character-row");
    row.append(level, element("time", "", `знают: ${note.owners.map((o) => ownerName(state, o)).join(", ")}`), remove);
    item.append(element("div", "", note.text), row);
    list.append(item);
  }
  container.replaceChildren(pickField, form, list, element("p", "muted", "Личные заметки NPC — в окне этого персонажа (панель сцены или картотека)."));
}
