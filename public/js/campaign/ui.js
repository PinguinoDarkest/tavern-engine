// Вкладка «Мастер»: файлы персонажа и кампании, общий мир, придуманные NPC.

import { element } from "../dialogue-renderer.js";
import { exportCharacter, importCharacter, exportCampaign, importCampaign } from "./character.js";
import { loadLedger, publish, incoming, accept } from "./ledger.js";
import { archiveNpc } from "./npcs.js";

const button = (text, run) => {
  const node = element("button", "button button-quiet", text);
  node.type = "button";
  node.addEventListener("click", run);
  return node;
};

function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
  const a = element("a");
  a.href = url;
  a.download = `${name.replace(/[^\p{L}\p{N}_-]+/gu, "_") || "tavern"}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Выбор файла → проверка на копии → подтверждение → замена состояния и перезагрузка страницы. */
function importer(title, state, plan, changed) {
  const input = element("input");
  Object.assign(input, { type: "file", accept: ".json", hidden: true });
  input.addEventListener("change", async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    try {
      const { state: next, warnings } = plan(state, JSON.parse(await file.text()));
      if (!confirm(`${title}?\n${warnings.join("\n") || "Конфликтов нет."}`)) return;
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, next);
      changed();
      location.reload();
    } catch (error) {
      alert(`Не загружено: ${error.message}`);
    }
  });
  const box = element("span");
  box.append(button(title, () => input.click()), input);
  return box;
}

export function renderCampaign(container, state, changed) {
  const again = () => renderCampaign(container, state, changed);
  const files = element("div", "row");
  files.append(
    button("Сохранить персонажа", () => download(`персонаж_${exportCharacter(state).name}`, exportCharacter(state))),
    importer("Загрузить персонажа", state, importCharacter, changed),
    button("Сохранить кампанию", () => download(`кампания_${state.title}`, exportCampaign(state))),
    importer("Загрузить кампанию", state, importCampaign, changed)
  );

  const news = element("textarea");
  Object.assign(news, { rows: 2, maxLength: 300, placeholder: "Что стало известно за пределами этой кампании" });
  const share = element("div", "field");
  share.append(element("label", "", "Общий мир"), news,
    button("Пустить как слух", () => { if (publish(state, { text: news.value })) again(); }),
    button("Объявить фактом", () => { if (publish(state, { text: news.value, kind: "fact" })) again(); }));
  const inbox = element("ul", "scene-notes");
  for (const entry of incoming(state, loadLedger())) {
    const item = element("li", "", `${entry.kind === "fact" ? "Факт" : "Слух"} из «${entry.title}»: ${entry.text} `);
    item.append(button("Принять", () => { accept(state, entry); changed(); again(); }));
    inbox.append(item);
  }

  const cast = element("ul", "scene-notes");
  for (const card of Object.values(state.cast.cards)) {
    const gone = state.cast.archived.includes(card.id);
    const item = element("li", "", `${card.name}${card.job ? `, ${card.job}` : ""} (с: ${card.created})${gone ? " — в архиве" : ""} `);
    item.append(button(gone ? "Вернуть" : "В архив", () => { archiveNpc(state, card.id, !gone); changed(); again(); }));
    cast.append(item);
  }
  const auto = element("input");
  Object.assign(auto, { type: "checkbox", checked: state.pipeline.dynamicNpcs !== false });
  auto.addEventListener("change", () => { state.pipeline.dynamicNpcs = auto.checked; changed(); });
  const toggle = element("label", "check");
  toggle.append(auto, " Мастер может придумывать новых персонажей");

  container.replaceChildren(element("h4", "", "Кампания и персонаж"), files, share, inbox, toggle,
    ...(cast.childElementCount ? [element("h4", "", "Придуманные персонажи"), cast] : []));
}
