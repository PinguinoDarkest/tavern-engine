import { loadState, saveState } from "./storage.js";
import { requestCompletion } from "./chat.js";
import { createState, newMessageId, migrateMessage, normalizeState } from "./game-state.js";
import { element, avatarImage, renderBlock } from "./dialogue-renderer.js";
import { parseDialogue } from "./dialogue-parser.js";
import { startTurn, attachMessage, detachMessage, findTurn, setTurnStatus, STATUS_LABELS } from "./turns.js";
import { findCharacter, resolveSpeaker, addNpc, suggestId, cleanName, NEUTRAL_COLOR } from "./character-registry.js";
import { prepareAvatar, saveAvatar, deleteAvatar } from "./avatar-manager.js";
import { runTurn, executeTool, summarize, statusText, isStop } from "./tool-handler.js";
import { TEST_SCENE } from "./test-scene.js";
import { describeTime, getHealth } from "./game-tools.js";
import { runPipeline } from "./pipeline/pipeline.js";
import { renderScene } from "./scene-panel.js";
import { takeSnapshot, canUndo, undoTurn } from "./undo.js";
import { connectionPanel } from "./connection.js";
import { stageIndicator, stagesView, trimStages, usageLine, renderRoles, renderCast, renderPlot, renderNotes, stateEditor, npcNotes } from "./pipeline/ui.js";
import { cardCatalog, setPresent, portraitImage } from "./pipeline/card-editor.js";
import { resetNpcs, npcState, cardFor, recall } from "./pipeline/world.js";
import { applyHero } from "./hero.js";
import { distributeTokens } from "./budget.js";
import { heroDialog } from "./hero-ui.js";
import { rename } from "./names.js";
import { normalizeWorld } from "./pipeline/clock.js";
import { dropCast, withCast } from "./campaign/npcs.js";
import { newId } from "./campaign/ids.js";
import { defaultMap } from "./world/map.js";
import { normalizeInventory } from "./world/items.js";
import { mergeCards } from "./pipeline/cards.js";

const $ = (id) => document.getElementById(id);
const state = loadState();
let unloading = false;
let stopRequested = null;
let abortController = null;
let models = [];
let canon = { cards: [], rules: [] }; // таблица + свои правки
let baseCards = [];
let userCards = [];
const indicator = stageIndicator();

function setStatus(text) { $("footer-status").textContent = text; }
function persist() {
  trimStages(state.messages);
  if (!saveState(state)) setStatus("Не удалось сохранить: хранилище браузера переполнено или недоступно");
}
function details(title, text, open = false) {
  const node = element("details");
  node.open = open;
  node.append(element("summary", "", title), element("pre", "", text));
  return node;
}
function scrollDown() { $("messages").scrollTop = $("messages").scrollHeight; }

function renderBlocks(blocks) {
  const nodes = [];
  let fold = null;
  for (const block of blocks) {
    const node = renderBlock(block, state.characters);
    if (!block.bg) { fold = null; nodes.push(node); continue; }
    if (!fold) {
      fold = element("details", "tavern-bg");
      fold.open = state.foldBackground === false;
      fold.append(element("summary", "", "Фон таверны"));
      nodes.push(fold);
    }
    fold.append(node);
  }
  for (const node of nodes) { // в свёрнутом заголовке видно, кто там шумит
    if (node.className !== "tavern-bg") continue;
    const names = [...node.querySelectorAll(".callout-name")].map((n) => n.textContent);
    const song = node.textContent.includes("♪");
    node.firstChild.textContent = ["Фон таверны", song && "♪ песня", [...new Set(names)].join(", ")].filter(Boolean).join(" · ");
  }
  return nodes;
}

// Отрисовка строится из блоков; текст модели никогда не попадает в innerHTML.
function fillMessage(article, item, streaming = "") {
  const wasOpen = article.querySelector("details.reasoning")?.open ?? false;
  article.replaceChildren();
  const turn = findTurn(state, item.turnId);
  if (item.role !== "user") {
    const status = turn ? STATUS_LABELS[turn.status] : "";
    const label = item.role === "error" ? "ОШИБКА" : ["МАСТЕР", turn && `ХОД ${turn.number}`, status && status.toUpperCase()].filter(Boolean).join(" · ");
    article.append(element("div", "message-label", label));
  }
  if (item.reasoning) {
    const node = details("Размышления модели", item.reasoning, wasOpen);
    node.className = "reasoning";
    article.append(node);
  }
  const content = element("div", "message-content");
  const blocks = [...(item.blocks ?? []), ...(streaming ? parseDialogue(streaming, { streaming: true }) : [])];
  if (blocks.length) content.append(...renderBlocks(blocks));
  else content.textContent = item.pending ? (state.pipeline.enabled ? "" : "…") : item.content;
  article.append(content);
  for (const notice of item.notices ?? []) article.append(element("div", "notice", notice));
  if (item.role === "user" && isStop(item.content)) article.append(element("div", "notice", "Игра остановлена. Напишите, когда захотите продолжить."));
  // ответ не получен вовсе — статус хода показываем под репликой игрока
  else if (item.role === "user" && !abortController && turn && turn.status !== "completed" && turn.messageIds.at(-1) === item.id) {
    article.append(element("div", "notice", `Ход ${turn.number}: ответ мастера не получен (${STATUS_LABELS[turn.status]})`));
  }
  const oddMarkup = (item.blocks ?? []).some((b) => b.type === "npc_dialogue" && !findCharacter(state.characters, b.speakerId));
  if (item.role === "assistant" && oddMarkup) article.append(details("Исходный текст модели", item.content));
  if (item.stages?.length && !item.pending) article.append(stagesView(item));
  if (item.turnId && !item.pending && !abortController && canUndo(state)) {
    const last = state.messages.filter((m) => m.turnId === item.turnId);
    if (item.turnId === state.undo.turnId && last.at(-1) === item) article.append(turnActions(article, item));
  }
  if (item.diagnostic) article.append(details("Диагностика: сырой ответ модели", item.diagnostic, true));
}
function button(text, onClick, className = "button") {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

// ---------- Перегенерация и правка последнего хода ----------

function rollback() {
  const text = undoTurn(state);
  applyHero(state, findCharacter(state.characters, "player").name);
  persist();
  renderHistory();
  renderGame();
  renderCharacters();
  return text;
}
function editReply(article, item) {
  const area = element("textarea", "edit-reply");
  area.value = item.content;
  area.rows = Math.min(20, item.content.split("\n").length + 2);
  const actions = element("div", "turn-actions");
  actions.append(
    button("Сохранить", () => {
      const text = area.value.trim();
      if (!text) return;
      item.blocks = [...(item.blocks ?? []).filter((b) => b.type === "tool_result"), ...parseDialogue(text)];
      item.content = text;
      if (item.apiTurns?.length) item.apiTurns = [{ role: "assistant", content: text }];
      persist();
      fillMessage(article, item);
    }, "button button-primary"),
    button("Отмена", () => fillMessage(article, item))
  );
  article.querySelector(".message-content").replaceChildren(area, actions);
  area.focus();
}
function turnActions(article, item) {
  const actions = element("div", "turn-actions");
  actions.append(
    button("↻ Перегенерировать", () => { if (abortController) return; const text = rollback(); if (text) sendMessage(text); }, "button button-quiet"),
    button("✎ Изменить моё сообщение", () => {
      if (abortController || !confirm("Ход будет отменён, а ваш текст вернётся в поле ввода. Продолжить?")) return;
      $("user-input").value = rollback();
      $("user-input").focus();
    }, "button button-quiet")
  );
  if (item.role === "assistant") actions.append(button("✎ Править ответ", () => { if (!abortController) editReply(article, item); }, "button button-quiet"));
  return actions;
}

function renderMessage(item) {
  const article = element("article", `message ${item.role === "user" ? "message-user" : item.role === "error" ? "message-error" : "message-system"}`);
  fillMessage(article, item);
  $("messages").append(article);
  scrollDown();
  return article;
}
function addMessage(item, turn) {
  const message = item.role === "user" ? migrateMessage(item) : { id: newMessageId(), blocks: [], ...item };
  attachMessage(turn, message);
  state.messages.push(message);
  persist();
  return { message, article: renderMessage(message) };
}
function renderHistory() {
  $("messages").replaceChildren();
  if (!state.messages.length) {
    renderMessage({ role: "assistant", content: "Сессия готова. Напишите первое действие." });
  } else state.messages.forEach(renderMessage);
}

// ---------- Персонажи и портреты ----------

let avatarTarget = null;
let pendingAvatar = null;

function charactersChanged() {
  persist();
  renderCharacters();
  renderHistory();
  renderGame();
}
function characterRow(character) {
  const row = element("div", "character");
  const body = element("div", "character-body");
  const name = element("input");
  name.type = "text";
  name.value = character.name;
  name.maxLength = 60;
  name.setAttribute("aria-label", `Имя: ${character.id}`);
  name.addEventListener("change", () => {
    const value = cleanName(name.value) || character.name;
    rename(character, value);
    // HP игрока ведётся под тем же именем.
    if (character.type === "player") applyHero(state, value);
    charactersChanged();
  });
  const color = element("input");
  color.type = "color";
  color.value = character.color ?? NEUTRAL_COLOR;
  color.setAttribute("aria-label", `Цвет: ${character.id}`);
  color.addEventListener("change", () => { character.color = color.value; charactersChanged(); });
  const controls = element("div", "character-row");
  if (character.type !== "master") {
    controls.append(
      color,
      button("Портрет…", () => { avatarTarget = character; $("avatar-file").click(); }),
      button("Убрать портрет", async () => {
        if (!confirm(`Удалить портрет «${character.name}»?`)) return;
        try {
          await deleteAvatar(character);
          character.avatarVersion = Date.now();
    document.dispatchEvent(new CustomEvent("portrait-changed"));
          charactersChanged();
          $("avatar-status").textContent = "Портрет удалён, показана заглушка";
        } catch (error) { $("avatar-status").textContent = error.message; }
      })
    );
    if (character.type === "npc") controls.append(button("Удалить", () => {
      if (!confirm(`Убрать «${character.name}» из реестра? Реплики останутся в истории.`)) return;
      state.characters.splice(state.characters.indexOf(character), 1);
      charactersChanged();
    }, "button button-danger-outline"));
  }
  body.append(name, element("code", "", character.id), controls);
  if (character.type === "master") name.disabled = true;
  row.append(avatarImage(resolveSpeaker(state.characters, character.id)), body);
  return row;
}
const openCatalog = cardCatalog($("card-dialog"), {
  state,
  store: {
    base: () => baseCards,
    user: () => userCards,
    async save(cards) {
      const response = await fetch("/api/cards", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cards }) });
      if (!response.ok) throw new Error((await response.json()).error?.message ?? response.status);
      userCards = cards;
      canon.cards = mergeCards(baseCards, userCards);
    }
  },
  changed: () => charactersChanged(),
  busy: () => Boolean(abortController),
  upload(id) {
    avatarTarget = findCharacter(state.characters, id) ?? { id, type: "npc" };
    $("avatar-file").click();
  }
});
const hero = heroDialog($("hero-dialog"), {
  state,
  changed: () => charactersChanged(),
  busy: () => Boolean(abortController),
  upload() {
    avatarTarget = findCharacter(state.characters, "player");
    $("avatar-file").click();
  }
});
/** Быстрый просмотр того, кто сейчас в сцене. */
function openNpc(id) {
  const character = findCharacter(state.characters, id);
  const card = cardFor(withCast(canon, state), character);
  const data = npcState(state, id);
  const dialog = $("npc-dialog");
  const head = element("div", "card-header");
  const title = element("div");
  title.append(element("h4", "", character.name), element("p", "muted", [card.race, card.age && `возраст: ${card.age}`].filter(Boolean).join(" · ")), element("p", "", card.job ?? ""));
  head.append(portraitImage(id, character.avatarVersion, "card-face"), title);
  const block = (label, text) => (text ? [element("h4", "", label), element("p", "pre", text)] : []);
  const editor = stateEditor(state, id, data, () => { persist(); renderPanel(); });
  const actions = element("div", "card-actions");
  actions.append(
    button("Вся карточка", () => { dialog.close(); openCatalog(id); }, "button button-primary"),
    button("Убрать из сцены", () => {
      if (abortController) return;
      setPresent(state, card, false);
      dialog.close();
      charactersChanged();
    }),
    button("Закрыть", () => dialog.close())
  );
  dialog.replaceChildren(head, ...block("Характер", card.persona), ...block("Что помнит", recall(state, id, { long: 24 }).join("\n")), ...npcNotes(state, id, () => { persist(); renderNotesTab(); renderPanel(); }), editor, actions);
  dialog.showModal();
}
function renderPanel() {
  renderScene($("scene"), {
    state, openNpc, openCatalog, openHero: () => hero.open(),
    openNotes() {
      collapseSidebar(false);
      document.querySelector('.tab[data-tab="notes"]').click();
      $("scene-panel").classList.remove("open");
    }
  });
}
function renderCharacters() {
  renderPanel();
  renderCast($("cast"), state, canon, charactersChanged, openCatalog);
  renderPlot($("plot"), state, persist);
  $("character-list").replaceChildren(...state.characters.map(characterRow));
  const unknown = new Map();
  for (const message of state.messages) for (const block of message.blocks ?? []) {
    if (block.type === "npc_dialogue" && block.speakerId && !findCharacter(state.characters, block.speakerId)) unknown.set(block.speakerId, block.name);
  }
  $("unknown-speakers").replaceChildren();
  if (!unknown.size) return;
  $("unknown-speakers").append(element("h4", "", "Нет в реестре"));
  for (const [id, name] of unknown) {
    $("unknown-speakers").append(button(`Добавить: ${name || id} (${id})`, () => {
      addNpc(state.characters, { id, name: name || id });
      charactersChanged();
    }, "button full-width"));
  }
}

$("avatar-file").addEventListener("change", async () => {
  const file = $("avatar-file").files[0];
  $("avatar-file").value = "";
  if (!file || !avatarTarget) return;
  try {
    pendingAvatar = await prepareAvatar(file);
    $("avatar-preview").src = pendingAvatar.dataUrl;
    $("avatar-status").textContent = "";
    $("avatar-dialog").showModal();
  } catch (error) { $("avatar-status").textContent = error.message; }
});
$("avatar-cancel").addEventListener("click", () => $("avatar-dialog").close());
$("avatar-save").addEventListener("click", async () => {
  try {
    await saveAvatar(avatarTarget, pendingAvatar.blob);
    avatarTarget.avatarVersion = Date.now();
    charactersChanged();
    hero.refresh();
    $("avatar-status").textContent = "Портрет сохранён";
  } catch (error) { $("avatar-status").textContent = error.message; }
  $("avatar-dialog").close();
});
$("npc-name").addEventListener("input", () => { $("npc-id").value = suggestId($("npc-name").value); });
$("npc-form").addEventListener("submit", (event) => {
  event.preventDefault();
  try {
    addNpc(state.characters, { id: $("npc-id").value, name: $("npc-name").value, color: $("npc-color").value });
    $("npc-form").reset();
    charactersChanged();
    $("avatar-status").textContent = "Персонаж добавлен";
  } catch (error) { $("avatar-status").textContent = error.message; }
});
const masterFallback = () => { $("master-avatar").src = "/assets/avatars/master-placeholder.png"; };
if ($("master-avatar").complete && !$("master-avatar").naturalWidth) masterFallback();
else $("master-avatar").addEventListener("error", masterFallback, { once: true });

function renderNotesTab() {
  renderNotes($("notes"), state, () => { persist(); renderNotesTab(); renderPanel(); });
}
function renderGame() {
  renderNotesTab();
  renderPanel();
  const now = describeTime(state.game.timeMinutes);
  $("game-date").textContent = `День ${now.day} · ${now.time}`;
  $("game-weather").textContent = now.date;
  $("clock").textContent = `День ${now.day}, ${now.time} · ${now.date}`;
  $("entities").replaceChildren(...state.game.entities.map((entity) => {
    const health = getHealth(entity);
    const row = element("div", "entity");
    row.append(element("span", "", health.name), element("span", "", `${health.hp}/${health.maxHp} HP${statusText(health.status)}`));
    return row;
  }));
  $("journal").replaceChildren(...[...state.journal].reverse().map((entry) => {
    const item = element("li", entry.ok ? "" : "failed");
    item.append(
      element("time", "", `${new Date(entry.at).toLocaleTimeString("ru-RU")} · ${entry.source} · ${entry.durationMs} мс`),
      element("div", "", "")
    );
    item.lastChild.append(element("b", "", entry.tool));
    item.append(element("div", "", summarize({ tool: entry.tool, ok: entry.ok, result: entry.result, error: entry.error })));
    item.append(details("Запрос, аргументы, результат",
      `Запрос: ${entry.request}\n\nАргументы: ${JSON.stringify(entry.args, null, 2)}\n\n` +
      (entry.ok ? `Результат: ${JSON.stringify(entry.result, null, 2)}` : `Ошибка: ${entry.error}`)));
    return item;
  }));
}
function syncSettings() {
  $("temperature").value = state.temperature;
  $("temperature-value").value = Number(state.temperature).toFixed(2);
  $("max-tokens").value = state.maxTokens;
  $("system-prompt").value = state.systemPrompt;
  $("session-name").value = state.title;
  $("session-title").textContent = state.title;
  $("stream-toggle").checked = state.stream;
  $("tools-enabled").checked = state.toolSettings.enabled;
  $("max-calls").value = state.toolSettings.maxCalls;
}
function renderSettings() {
  renderRoles($("roles"), state, models, persist);
  const pipeline = state.pipeline.enabled;
  $("mode").value = pipeline ? "pipeline" : "mono";
  $("context-size").value = state.pipeline.context || 0;
  $("mono-settings").hidden = pipeline;
  $("roles-fieldset").hidden = !pipeline;
}
function setBusy(busy) {
  $("send-button").disabled = busy;
  $("stop-generation").disabled = !busy;
  for (const id of ["mode", "context-size", "plot-fieldset", "roles-fieldset", "notes-fieldset", "characters-fieldset", "new-session", "clear-chat", "clear-journal", "tools-enabled", "max-calls"]) $(id).disabled = busy;
}
function fillModels() {
  const filter = $("model-filter").value.trim().toLowerCase();
  const shown = models.filter((m) => !filter || m.id.toLowerCase().includes(filter));
  const list = shown.length ? shown.map((m) => new Option(m.id, m.id)) : [new Option("Нет моделей", "")];
  $("model-select").replaceChildren(...list);
  if (shown.some((m) => m.id === state.model)) $("model-select").value = state.model;
}
async function refreshModels() {
  $("model-status").textContent = "Проверяем подключение…";
  const offline = (text, status) => {
    $("connection-indicator").className = "connection offline";
    $("connection-indicator").replaceChildren(element("i"), ` ${text}`);
    setStatus(status);
  };
  try {
    const data = await (await fetch("/api/health")).json();
    models = data.models || [];
    $("footer-note").textContent = data.provider === "lmstudio" ? "Все данные остаются на этом ПК" : `Текст игры отправляется в ${data.title}`;
    fillModels();
    if (models.length) {
      // модели ролей от прошлого провайдера больше не подходят
      for (const role of Object.values(state.pipeline.roles)) if (role.model && !models.some((m) => m.id === role.model)) role.model = "";
      $("model-status").textContent = `Найдено моделей: ${models.length}`;
      $("connection-indicator").className = "connection online";
      $("connection-indicator").replaceChildren(element("i"), ` ${data.title} подключён`);
      setStatus("Модель доступна");
      renderSettings();
      persist();
    } else {
      $("model-status").textContent = data.error || "Модели не найдены. Загрузите модель и запустите Local Server.";
      offline("Нет модели", "Ожидание модели");
    }
  } catch (error) {
    $("model-status").textContent = `Ошибка проверки: ${error.message}`;
    offline("Сервер недоступен", "Нет связи с сервером");
  }
}
function stopGame(text) {
  const turn = startTurn(state);
  setTurnStatus(state, turn, "interrupted");
  addMessage({ role: "user", content: text }, turn);
  $("user-input").value = "";
  setStatus("Игра остановлена");
}

async function sendMessage(text) {
  const model = $("model-select").value;
  if (!model) {
    renderMessage({ role: "error", content: "Модель не выбрана. Проверьте подключение на вкладке «Подключение»." });
    return;
  }
  const previous = state.undo?.turnId;
  delete state.undo;
  const snapshot = takeSnapshot(state, null);
  const turn = startTurn(state);
  snapshot.turnId = turn.id;
  state.undo = snapshot;
  if (previous) renderHistory(); // у прошлого хода убираются кнопки
  abortController = new AbortController(); // до отрисовки: статус «не получен» ещё не показывается
  addMessage({ role: "user", content: text }, turn);
  $("user-input").value = "";
  const { signal } = abortController;
  setBusy(true);
  const { message: item, article } = addMessage({ role: "assistant", content: "", pending: true }, turn);
  let journalSize = -1;
  let lastSave = 0;
  try {
    setStatus("Модель генерирует ответ…");
    if (state.pipeline.enabled) {
      await runPipeline({
        state, item, turn, canon,
        request: (call) => requestCompletion({ ...call, model: call.model || model, signal: AbortSignal.any([signal, call.signal]), stream: false }),
        onStage(stage) {
          setStatus(`${stage}…`);
          indicator.show(article, stage);
          scrollDown();
        },
        onChange() {
          fillMessage(article, item);
          renderGame();
          renderCharacters(); // мастер мог кого-то ввести или увести
          persist();
          scrollDown();
        }
      });
    } else await runTurn({
      state, item, turn,
      toolOptions: {
        findCard: (key) => withCast(canon, state).cards.find((c) => c.id.toLowerCase() === key || c.name.toLowerCase() === key || c.name.toLowerCase().split(" ")[0] === key)
      },
      request: (messages, onUpdate) => requestCompletion({
        messages, model, signal, onUpdate,
        temperature: Number(state.temperature),
        maxTokens: Number(state.maxTokens),
        stream: state.stream
      }),
      onChange(streaming) {
        fillMessage(article, item, streaming);
        scrollDown();
        if (journalSize !== state.journal.length) {
          journalSize = state.journal.length;
          renderGame();
          lastSave = 0; // действие инструмента сохраняем сразу
        }
        if (Date.now() - lastSave > 1000) { persist(); lastSave = Date.now(); }
      }
    });
    setStatus("Ответ получен");
  } catch (error) {
    if (unloading) return; // остаётся pending — после загрузки будет пометка о прерывании
    if (error.name === "AbortError") {
      item.notices.push("Генерация остановлена");
      setStatus("Генерация остановлена");
    } else {
      if (error.diagnostic) item.diagnostic = error.diagnostic;
      item.notices.push(`Ошибка: ${error.message}`);
      setStatus("Ошибка генерации");
    }
  } finally {
    if (unloading) { persist(); return; }
    indicator.stop();
    delete item.pending;
    abortController = null;
    setBusy(false);
    fillMessage(article, item);
    // Совсем пустой ответ не остаётся в истории — только сообщение об ошибке на экране.
    if (!item.content.trim() && !item.blocks.length && !item.stages?.length) {
      state.messages.splice(state.messages.indexOf(item), 1);
      detachMessage(turn, item);
      article.className = "message message-error";
      article.firstChild.textContent = "ОШИБКА";
    }
    renderGame();
    renderCharacters();
    persist();
    if (item.turnId && state.messages.includes(item)) fillMessage(article, item);
    scrollDown();
    if (stopRequested) { stopGame(stopRequested); stopRequested = null; }
  }
}

$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("user-input").value.trim();
  if (!text) return;
  // STOP выполняет движок: запрос модели не отправляется, идущая генерация прерывается.
  if (isStop(text)) {
    if (abortController) { abortController.abort(); $("user-input").value = ""; stopRequested = text; }
    else stopGame(text);
  } else if (!abortController) sendMessage(text);
});
$("user-input").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("composer").requestSubmit();
  }
});
$("stop-generation").addEventListener("click", () => abortController?.abort());
$("refresh-models").addEventListener("click", refreshModels);
$("temperature").addEventListener("input", () => {
  state.temperature = Number($("temperature").value);
  $("temperature-value").value = state.temperature.toFixed(2);
  persist();
});
$("max-tokens").addEventListener("change", () => {
  state.maxTokens = Math.max(128, Math.min(16384, Number($("max-tokens").value) || 2048));
  $("max-tokens").value = state.maxTokens;
  persist();
});
$("save-prompt").addEventListener("click", () => {
  state.systemPrompt = $("system-prompt").value;
  persist();
  setStatus("Системный промпт сохранён");
});
$("insert-scene").addEventListener("click", () => {
  if ($("system-prompt").value.trim() && !confirm("Заменить текст промпта тестовой сценой?")) return;
  state.systemPrompt = $("system-prompt").value = TEST_SCENE;
  persist();
  setStatus("Тестовая сцена вставлена");
});
$("rename-session").addEventListener("click", () => {
  state.title = $("session-name").value.trim() || "Новая сессия";
  $("session-title").textContent = state.title;
  persist();
  setStatus("Название сессии изменено");
});
$("clear-chat").addEventListener("click", () => {
  if (!confirm("Очистить историю текущей сессии?")) return;
  state.messages = [];
  state.turns = [];
  state.currentTurn = 1;
  resetNpcs(state);
  state.plot = "";
  state.current = "";
  delete state.undo;
  delete state.replay;
  state.world = normalizeWorld();
  dropCast(state);
  state.story = [];
  state.map = defaultMap();
  state.inv = normalizeInventory();
  state.notes = state.notes.filter((n) => n.manual); // добавленные вручную остаются
  persist();
  renderHistory();
  renderCharacters();
  renderGame();
  setStatus("История очищена");
});
$("new-session").addEventListener("click", () => {
  if ((state.messages.length || state.journal.length) && !confirm("Создать новую сессию? История, здоровье, время, журнал и заметки летописца будут сброшены. Ваши заметки останутся.")) return;
  const fresh = createState();
  state.campaign = { id: newId("c"), applied: [] }; // новая кампания; герой остаётся тем же
  Object.assign(state, { title: fresh.title, messages: [], game: fresh.game, journal: [], turns: [], currentTurn: 1 });
  // состав сцены остаётся выбранным, память и настроения — с чистого листа
  resetNpcs(state);
  applyHero(state, findCharacter(state.characters, "player").name);
  state.plot = "";
  state.current = "";
  delete state.undo;
  delete state.replay;
  state.world = normalizeWorld();
  dropCast(state);
  state.story = [];
  state.map = defaultMap();
  state.inv = normalizeInventory();
  state.notes = state.notes.filter((n) => n.manual); // добавленные вручную остаются
  syncSettings();
  renderHistory();
  renderGame();
  renderCharacters();
  persist();
  setStatus("Новая сессия");
});
$("export-chat").addEventListener("click", () => {
  const lines = [`# ${state.title}`, ""];
  for (const message of state.messages) {
    const body = (message.blocks ?? []).map((block) => {
      if (block.type === "tool_result") return `> ${block.content}`;
      if (block.type === "master_text") return `*${block.content}*`;
      if (block.type === "npc_dialogue") return `**${resolveSpeaker(state.characters, block.speakerId, block.name).name}:** ${block.content}`;
      return block.content;
    }).join("\n\n") || message.content;
    const who = message.role === "user" ? resolveSpeaker(state.characters, "player").name : "Мастер";
    lines.push(`## ${who}`, "", body, "");
    if (message.usage) lines.push(`> ${usageLine(message)}`, "");
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `${state.title.replace(/[^\p{L}\p{N}_-]+/gu, "_") || "session"}.md`; a.click();
  URL.revokeObjectURL(url);
});
document.querySelectorAll(".tab").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((item) => item.classList.toggle("active", item === button));
  document.querySelectorAll(".tab-pane").forEach((pane) => pane.classList.toggle("active", pane.id === `tab-${button.dataset.tab}`));
}));
function collapseSidebar(collapsed) {
  $("sidebar").classList.toggle("collapsed", collapsed);
  $("expand-sidebar").classList.toggle("visible", collapsed);
}
$("collapse-sidebar").addEventListener("click", () => collapseSidebar(true));
$("expand-sidebar").addEventListener("click", () => collapseSidebar(false));

$("context-size").addEventListener("change", () => {
  if (Number($("context-size").value) > 0) $("context-size").value = distributeTokens(state, $("context-size").value);
  else state.pipeline.context = 0;
  syncSettings();
  renderSettings();
  persist();
});
$("mode").addEventListener("change", () => {
  state.pipeline.enabled = $("mode").value === "pipeline";
  renderSettings();
  persist();
});
$("stream-toggle").addEventListener("change", () => { state.stream = $("stream-toggle").checked; persist(); });
$("tools-enabled").addEventListener("change", () => { state.toolSettings.enabled = $("tools-enabled").checked; persist(); });
$("max-calls").addEventListener("change", () => {
  state.toolSettings.maxCalls = Math.max(1, Math.min(10, Math.round(Number($("max-calls").value)) || 5));
  $("max-calls").value = state.toolSettings.maxCalls;
  persist();
});
$("roll-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const result = executeTool(state, { tool: "roll_dice", args: { formula: $("roll-formula").value } }, { source: "игрок" });
  setStatus(summarize(result));
  renderGame();
  persist();
});
$("clear-journal").addEventListener("click", () => {
  if (!confirm("Очистить журнал инструментов?")) return;
  state.journal = [];
  renderGame();
  persist();
});
window.addEventListener("beforeunload", () => { unloading = true; });
window.addEventListener("pagehide", () => { unloading = true; persist(); });
window.addEventListener("pageshow", () => { unloading = false; });

$("model-select").addEventListener("change", () => { state.model = $("model-select").value; persist(); });
$("model-filter").addEventListener("input", fillModels);
$("fold-background").checked = state.foldBackground !== false;
$("fold-background").addEventListener("change", () => { state.foldBackground = $("fold-background").checked; persist(); renderHistory(); });
$("toggle-scene").addEventListener("click", () => $("scene-panel").classList.toggle("open"));
$("toggle-tools").addEventListener("click", () => collapseSidebar(!$("sidebar").classList.contains("collapsed")));
$("save-session").addEventListener("click", async () => {
  const response = await fetch("/api/session", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state: { ...state, undo: undefined } }) });
  setStatus(response.ok ? "Сессия сохранена на компьютер" : "Не удалось сохранить сессию");
});
$("load-session").addEventListener("click", async () => {
  if (abortController) return;
  const response = await fetch("/api/session");
  const data = await response.json();
  if (!response.ok) { setStatus(data.error?.message ?? "Не удалось загрузить"); return; }
  if (!confirm("Заменить сессию в этом браузере той, что сохранена на компьютере?")) return;
  if (!saveState(normalizeState(data.state))) { setStatus("Не хватило места в браузере"); return; }
  unloading = true; // чтобы старое состояние не записалось поверх
  Object.assign(state, normalizeState(data.state));
  location.reload();
});
syncSettings();
renderHistory();
renderGame();
renderCharacters();
persist();
renderSettings();
if (window.matchMedia("(max-width: 1100px)").matches) collapseSidebar(true);
connectionPanel({ changed: refreshModels }).load().catch(refreshModels);
const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
Promise.all([getJson("/data/npcs.json"), getJson("/api/cards")])
  .then(([table, own]) => {
    baseCards = table.cards;
    userCards = own.cards;
    canon = { rules: table.rules, cards: mergeCards(baseCards, userCards) };
    renderCharacters();
  })
  .catch(() => setStatus("Карточки NPC не загружены — роли получат только имена"));
