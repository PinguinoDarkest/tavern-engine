import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseDialogue, serializeBlocks } from "../public/js/dialogue-parser.js";
import { parseMarkdown } from "../public/js/markdown.js";
import { defaultCharacters, resolveSpeaker, addNpc, normalizeCharacters, suggestId, NEUTRAL_COLOR } from "../public/js/character-registry.js";
import { centerCrop } from "../public/js/avatar-manager.js";
import { createState, normalizeState } from "../public/js/game-state.js";
import { loadState } from "../public/js/storage.js";
import { buildApiMessages, runTurn } from "../public/js/tool-handler.js";

const npc = (id, name, text) => `:::npc name="${name}" id="${id}"\n${text}\n:::`;
const agata = npc("agata_krum", "Агата Крум", "— Ужин сам себя не приготовит!");
const zizi = npc("zizi_shmyg", "Зизи Шмыг", "— А я знаю!");
const kinds = (blocks) => blocks.map((b) => (b.type === "narration" ? "n" : b.speakerId ?? "?"));

test("повествование, одна и несколько реплик, несколько NPC", () => {
  assert.deepEqual(kinds(parseDialogue("Просто текст.\n\nЕщё абзац.")), ["n"]);
  assert.deepEqual(kinds(parseDialogue(agata)), ["agata_krum"]);
  assert.deepEqual(kinds(parseDialogue(`${agata}\n${agata}`)), ["agata_krum", "agata_krum"]);
  assert.deepEqual(kinds(parseDialogue(`Агата хмурится.\n\n${agata}\n\nТут влезает Зизи.\n${zizi}\nТишина.`)), ["n", "agata_krum", "n", "zizi_shmyg", "n"]);
  assert.equal(parseDialogue(npc("a", "A", "раз\n\nдва"))[0].content, "раз\n\nдва");
});

test("кривая разметка не теряет текст", () => {
  const open = parseDialogue(':::npc name="Агата Крум" id="agata_krum"\n— Стой!\n\nОна уходит.');
  assert.deepEqual([kinds(open), open[0].content, open[1].content], [["agata_krum", "n"], "— Стой!", "Она уходит."]);
  assert.deepEqual(kinds(parseDialogue(':::npc id="agata_krum"\nа\n:::npc id="zizi_shmyg"\nб')), ["agata_krum", "zizi_shmyg"]);
  assert.equal(parseDialogue(':::npc name="X"\nа\n:::')[0].speakerId, null);
  assert.equal(parseDialogue(':::npc name="X" id="../../etc"\nа\n:::')[0].speakerId, null);
  assert.equal(parseDialogue(":::npc name=“Агата” id=agata_krum — Привет! :::")[0].content, "— Привет!");
  assert.equal(parseDialogue(':::npc name="A" id="a"\nтекст:::')[0].content, "текст");
  assert.deepEqual(parseDialogue("Текст\n:::\nдальше").map((b) => b.content), ["Текст\nдальше"]);
  assert.equal(parseDialogue("```\n:::npc id=\"a\"\n```")[0].type, "narration");
  assert.equal(parseDialogue(npc("a", "Агата", "Агата: — Да."))[0].content, "— Да.");
});

test("во время потока маркеры не мелькают", () => {
  assert.deepEqual(parseDialogue("Тихо.\n:::n", { streaming: true }).map((b) => b.content), ["Тихо."]);
  assert.deepEqual(kinds(parseDialogue(':::npc id="a"\nраз\n\nдва\n::', { streaming: true })), ["a"]);
});

test("реестр: цвет, неизвестный ID, отсутствие цвета и портрета", () => {
  const list = defaultCharacters();
  assert.equal(resolveSpeaker(list, "agata_krum", "Другое имя").name, "Агата Крум");
  const stranger = resolveSpeaker(list, "bob", "Боб");
  assert.deepEqual([stranger.known, stranger.color, stranger.avatar, stranger.name], [false, NEUTRAL_COLOR, "assets/avatars/npcs/bob.png", "Боб"]);
  assert.equal(resolveSpeaker(list, null, "").avatar, "assets/avatars/npc-placeholder.png");
  addNpc(list, { id: "bob", name: "Боб" });
  assert.equal(resolveSpeaker(list, "bob").color, NEUTRAL_COLOR);
  assert.throws(() => addNpc(list, { id: "bob", name: "Боб" }));
  assert.throws(() => addNpc(list, { id: "player", name: "x" }));
  assert.throws(() => addNpc(list, { id: "Плохой", name: "x" }));
  const fixed = normalizeCharacters([{ id: "x", name: "X", color: "red", avatar: "http://evil/a.png" }]);
  assert.deepEqual([fixed[0].color, fixed[0].avatar, fixed.length], [null, "assets/avatars/npcs/x.png", 3]);
  assert.equal(suggestId("Зизи Шмыг"), "zizi_shmyg");
});

test("Markdown: всё из ТЗ; HTML остаётся текстом", () => {
  const tags = parseMarkdown("**ж** *к* ~~з~~\nстрока\n\n- а\n- б\n\n1. в\n\n> цитата");
  assert.deepEqual(tags.map((n) => n.tag), ["p", "ul", "ol", "blockquote"]);
  assert.deepEqual(tags[0].children.filter((c) => c.tag).map((c) => c.tag), ["strong", "em", "del", "br"]);
  const html = '<img src=x onerror="alert(1)"> [ссылка](javascript:alert(1))';
  assert.deepEqual(parseMarkdown(html), [{ tag: "p", children: [html] }]);
  assert.deepEqual(parseMarkdown("agata_krum и 2 * 3 * 4")[0].children, ["agata_krum и 2 * 3 * 4"]);
});

test("обрезка до квадрата", () => {
  assert.deepEqual(centerCrop(800, 600), { x: 100, y: 0, size: 600 });
  assert.deepEqual(centerCrop(300, 901), { x: 0, y: 300, size: 300 });
});

test("миграция сессии 0.2: блоки, старый ключ не трогается", () => {
  const old = { version: 2, messages: [
    { role: "user", content: "привет" },
    { role: "assistant", content: "Бросок.\n\nГотово.", parts: [{ type: "text", text: "Бросок." }, { type: "tool", text: "🎲 1", ok: true }, { type: "text", text: "Готово." }], apiTurns: [{ role: "assistant", content: "x" }] },
    { role: "assistant", content: "Обычный ответ" }
  ] };
  const map = new Map([["tavern-engine-state-v2", JSON.stringify(old)]]);
  const state = loadState({ getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) });
  assert.deepEqual(state.messages.map((m) => m.blocks.map((b) => b.type)), [["player_dialogue"], ["narration", "tool_result", "narration"], ["narration"]]);
  assert.ok(state.messages.every((m) => m.id && m.content && !m.parts));
  assert.equal(new Set(state.messages.map((m) => m.id)).size, 3);
  assert.equal(state.characters.length, 4);
  assert.equal(map.get("tavern-engine-state-v2"), JSON.stringify(old));
  assert.deepEqual(normalizeState(JSON.parse(JSON.stringify(state))).messages, state.messages);
});

test("перезагрузка посреди реплики восстанавливает блоки", () => {
  const state = normalizeState({ messages: [{ role: "assistant", content: agata, blocks: [], streaming: agata, pending: true }] });
  assert.deepEqual(kinds(state.messages[0].blocks), ["agata_krum"]);
});

test("история для модели: говорящие, инструменты, без HTML", async () => {
  const state = createState();
  state.messages.push({ role: "user", content: "Я просто хотел помочь." });
  const item = { role: "assistant", content: "" };
  state.messages.push(item);
  const replies = [`Бросок.\n:::npc id=agata_krum\n— Ну?\n:::\n{"type":"tool_call","tool":"get_time","args":{}}`, `${zizi}`];
  await runTurn({ state, item, request: async () => ({ content: replies.shift(), reasoning: "тайные мысли", toolCalls: [] }) });
  assert.deepEqual(item.blocks.map((b) => b.type), ["narration", "npc_dialogue", "tool_result", "npc_dialogue"]);
  state.messages.push({ role: "user", content: "Дальше" });
  const api = buildApiMessages(state);
  assert.deepEqual(api.map((m) => m.role), ["system", "user", "assistant", "user", "assistant", "user"]);
  assert.equal(api[1].content, "[PLAYER: Гильдан]\n\nЯ просто хотел помочь.");
  assert.ok(api[2].content.includes(npc("agata_krum", "Агата Крум", "— Ну?")));
  assert.match(api[2].content, /"tool_call"/);
  assert.match(api[3].content, /"tool_result"/);
  assert.equal(api[4].content, zizi);
  assert.match(api[0].content, /## Format[\s\S]*id="zizi_shmyg"/);
  assert.doesNotMatch(JSON.stringify(api.slice(1)), /<div|class=|тайные мысли|avatar/);
  assert.equal(serializeBlocks(parseDialogue(agata), state.characters), agata);
});

test("отрисовщик не использует innerHTML", async () => {
  for (const file of ["turns.js", "app.js", "dialogue-renderer.js", "markdown.js"]) {
    const code = await readFile(new URL(`../public/js/${file}`, import.meta.url), "utf8");
    const risky = code.replace(/\/\/.*$/gm, "").replace(/innerHTML = "<i><\/i> [^"<]*"/g, "");
    assert.doesNotMatch(risky, /innerHTML|insertAdjacentHTML|outerHTML|eval\(/, file);
  }
});
