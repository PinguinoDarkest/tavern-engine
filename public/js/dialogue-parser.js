// Разбор разметки :::npc в структурированные блоки и обратная сборка для модели.

import { findCharacter, isValidId, cleanName } from "./character-registry.js";

const OPEN = /^\s*:::\s*(npc|master)\b(.*)$/i;
const CLOSE = /^\s*:::(?!\s*(?:npc|master)\b)\s*(.*)$/i;
const ATTR = /\b(name|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|[“„«]([^”“»]*)[”“»]|([^\s"'“”„«»]+))/gi;

function parseOpening(rest) {
  const attrs = {};
  let end = 0;
  for (const match of rest.matchAll(ATTR)) {
    attrs[match[1].toLowerCase()] = (match[2] ?? match[3] ?? match[4] ?? match[5] ?? "").trim();
    end = match.index + match[0].length;
  }
  const rawId = (attrs.id ?? "").toLowerCase();
  return {
    speakerId: isValidId(rawId) ? rawId : null,
    name: cleanName(attrs.name),
    // реплика, написанная в той же строке, что и открытие
    inline: rest.slice(end).replace(/^[\s\]})>]+/, "")
  };
}

function dialogueBlock(head, lines) {
  let content = lines.join("\n").trim();
  if (head.name && content.startsWith(`${head.name}:`)) content = content.slice(head.name.length + 1).trim();
  if (head.master || head.speakerId === "master") return { type: "master_text", content };
  return { type: "npc_dialogue", speakerId: head.speakerId, name: head.name, content };
}

/**
 * Текст модели -> блоки narration / npc_dialogue. Ничего не выбрасывает, кроме
 * самих маркеров :::. Незакрытый блок заканчивается на пустой строке
 * (во время потока — продолжается до конца).
 */
export function parseDialogue(text, { streaming = false } = {}) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  // ещё не допечатанный маркер в последней строке не показываем
  if (streaming && /^\s*:{1,3}[^\n]*$/.test(lines.at(-1))) lines.pop();
  const blocks = [];
  let narration = [];
  let fenced = false;
  const flush = () => {
    const content = narration.join("\n").trim();
    if (content) blocks.push({ type: "narration", content });
    narration = [];
  };

  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) fenced = !fenced;
    const open = !fenced && lines[i].match(OPEN);
    if (!open) {
      const stray = !fenced && lines[i].match(CLOSE);
      if (!stray) narration.push(lines[i]);
      else if (stray[1]) narration.push(stray[1]);
      continue;
    }
    flush();
    const head = { ...parseOpening(open[2]), master: open[1].toLowerCase() === "master" };
    const body = head.inline ? [head.inline] : [];

    if (/:::\s*$/.test(head.inline)) { // всё в одну строку
      blocks.push(dialogueBlock(head, [head.inline.replace(/:::\s*$/, "")]));
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !OPEN.test(lines[end]) && !CLOSE.test(lines[end]) && !/:::\s*$/.test(lines[end])) end++;
    const closed = end < lines.length && !OPEN.test(lines[end]);

    if (closed) {
      body.push(...lines.slice(i + 1, end));
      const close = lines[end].match(CLOSE);
      if (close) { if (close[1]) narration.push(close[1]); }
      else body.push(lines[end].replace(/:::\s*$/, ""));
      i = end;
    } else {
      let j = i + 1;
      for (; j < end; j++) {
        if (!streaming && !lines[j].trim() && body.some((l) => l.trim())) break;
        body.push(lines[j]);
      }
      i = j - 1;
    }
    blocks.push(dialogueBlock(head, body));
  }
  flush();
  return blocks.filter((b) => b.type === "narration" || b.content);
}

/** Канонический вид блоков для истории модели: без HTML и технической разметки. */
export function serializeBlocks(blocks, characters = []) {
  return blocks.map((block) => {
    if (block.type === "narration") return block.content;
    if (block.type === "master_text") return `:::master\n${block.content}\n:::`;
    if (block.type !== "npc_dialogue") return "";
    const name = cleanName(findCharacter(characters, block.speakerId)?.name ?? block.name);
    const attrs = [name && `name="${name}"`, block.speakerId && `id="${block.speakerId}"`].filter(Boolean).join(" ");
    return `:::npc${attrs ? ` ${attrs}` : ""}\n${block.content}\n:::`;
  }).filter(Boolean).join("\n\n");
}

export const canonicalize = (text, characters) => serializeBlocks(parseDialogue(text), characters);

export function playerTurn(text, characters) {
  const name = cleanName(findCharacter(characters, "player")?.name) || "Игрок";
  return `[PLAYER: ${name}]\n\n${text}`;
}
