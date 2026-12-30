// Визуальное представление блоков. Только DOM API и textContent, без innerHTML.

import { renderMarkdown } from "./markdown.js";
import { resolveSpeaker } from "./character-registry.js";

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** <img>, который при отсутствии или повреждении файла меняется на заглушку. */
export function avatarImage(speaker, className = "avatar") {
  const img = element("img", className);
  img.alt = speaker.name;
  img.width = img.height = 48;
  img.addEventListener("error", () => { img.src = `/${speaker.placeholder}`; }, { once: true });
  img.src = `/${speaker.avatar}`;
  return img;
}

// Одиночное "- Привет" в реплике — это тире, а не список.
function speechDash(text) {
  return /^- /.test(text) && !/\n\s*- /.test(text) ? `— ${text.slice(2)}` : text;
}

export function callout(speaker, content, warning = "") {
  const box = element("div", `callout callout-${speaker.type}`);
  box.style.setProperty("--speaker", speaker.color);
  const body = element("div", "callout-body");
  body.append(element("div", "callout-name", speaker.name), renderMarkdown(speechDash(content)));
  if (warning) body.append(element("div", "notice", warning));
  if (speaker.known || speaker.type === "player") box.append(avatarImage(speaker));
  box.append(body);
  return box;
}

export function renderBlock(block, characters) {
  if (block.type === "narration") {
    const node = renderMarkdown(block.content);
    node.classList.add("narration");
    return node;
  }
  if (block.type === "tool_result") return element("div", `tool-line${block.ok ? "" : " failed"}`, block.content);
  if (block.type === "master_text") {
    const node = renderMarkdown(block.content);
    node.classList.add("master-text");
    return node;
  }
  if (block.type === "player_dialogue") return callout(resolveSpeaker(characters, "player"), block.content);
  const speaker = resolveSpeaker(characters, block.speakerId, block.name);
  const warning = speaker.type === "player" ? "Мастер написал реплику за игрока"
    : !block.speakerId ? "Реплика без корректного ID"
    : !speaker.known ? `Неизвестный ID: ${block.speakerId}` : "";
  return callout(speaker, block.content, warning);
}
