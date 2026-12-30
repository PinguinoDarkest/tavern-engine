import test from "node:test";
import assert from "node:assert/strict";
import { createState, normalizeState } from "../public/js/game-state.js";
import { buildSystemPrompt, MODULES } from "../public/js/prompt.js";
import { buildApiMessages, isStop, executeTool } from "../public/js/tool-handler.js";

test("восемь модулей, один system, {{user}} раскрыт везде", () => {
  assert.equal(Object.keys(MODULES).length, 8);
  const state = createState();
  state.systemPrompt = "{{user}} должен трактирщику. {{ USER }}!";
  state.messages = [{ role: "user", content: "{{user}} входит." }, { role: "assistant", content: "Тихо." }];
  const api = buildApiMessages(state);
  assert.equal(api.filter((m) => m.role === "system").length, 1);
  assert.doesNotMatch(JSON.stringify(api), /\{\{|\}\}\s*(вход|должен)|\{\{char/i);
  assert.match(api[0].content, /Гильдан должен трактирщику. Гильдан!/);
  state.characters.find((c) => c.id === "player").name = "Мирра $&";
  assert.match(buildSystemPrompt(state), /Мирра \$& is the player's character/);
});

test("манекен передаётся как объект, а не персонаж", () => {
  const state = createState();
  const prompt = buildSystemPrompt(state);
  assert.match(prompt, /Inanimate game objects[^\n]*\n- Манекен: 10\/10 HP/);
  assert.doesNotMatch(prompt, /Персонажи: /);
  assert.doesNotMatch(prompt.split("Known NPCs")[1], /Манекен|Гильдан/);
  const result = executeTool(state, { tool: "apply_damage", args: { target: "Манекен", amount: 10 } });
  assert.equal(result.result.status, "destroyed");
  assert.match(buildSystemPrompt(state), /Манекен: 0\/10 HP \(разрушен\)/);
});

test("универсальные правила не содержат имён из тестовой сцены", () => {
  const rules = Object.values(MODULES).map((m) => m({ tools: true, maxCalls: 5 }) + m({ tools: false })).join("\n");
  assert.doesNotMatch(rules, /Гильдан|Агата|Зизи|Манекен|манекен|Qwen|DeepSeek|<\|/);
});

test("без инструментов в промпте нет команд", () => {
  const state = createState();
  state.toolSettings.enabled = false;
  assert.doesNotMatch(buildSystemPrompt(state), /tool_call/);
  assert.match(buildSystemPrompt(state), /Tools are off/);
});

test("STOP", () => {
  for (const yes of ["STOP", "stop", " Stop! ", "СТОП"]) assert.equal(isStop(yes), true, yes);
  for (const no of ["Стоп!", "стоп", "STOP, говорю я стражнику", "Я кричу: стоп"]) assert.equal(isStop(no), false, no);
  const state = createState();
  state.messages = [{ role: "user", content: "STOP" }, { role: "user", content: "Как дела?" }];
  const last = buildApiMessages(state).at(-1).content;
  assert.match(last, /отправил STOP[\s\S]*\[PLAYER: Гильдан\]\n\nКак дела\?/);
});

test("старый стандартный промпт заменяется, свой сохраняется", () => {
  const old = "Ты — ведущий текстовой фэнтезийной RPG. Пиши атмосферно, сохраняй последовательность событий и не меняй состояние мира без игровых оснований.";
  assert.match(normalizeState({ systemPrompt: old, messages: [] }).systemPrompt, /манекен/);
  assert.equal(normalizeState({ systemPrompt: old, messages: [{ role: "user", content: "а" }] }).systemPrompt, "");
  assert.equal(normalizeState({ systemPrompt: "моё", messages: [] }).systemPrompt, "моё");
  const state = normalizeState({ game: { entities: [{ id: "gildan", name: "Г", hp: 1, maxHp: 2 }, { id: "dummy", name: "М", hp: 1, maxHp: 2 }] } });
  assert.deepEqual(state.game.entities.map((e) => e.kind), ["player", "object"]);
});

test("критическое правило про русский язык — в начале и в конце", () => {
  const prompt = buildSystemPrompt(createState());
  assert.match(prompt, /^## CRITICAL\n1\. LANGUAGE:[^\n]*Russian/);
  assert.match(prompt, /Reply in Russian\.$/);
});

test("напоминание о формате добавляется только к отправляемому запросу", async () => {
  const { runTurn } = await import("../public/js/tool-handler.js");
  const state = createState();
  state.messages = [{ role: "user", content: "привет" }];
  const item = { role: "assistant", content: "" };
  state.messages.push(item);
  let sent;
  await runTurn({ state, item, request: async (messages) => { sent = messages; return { content: "Тихо.", reasoning: "", toolCalls: [] }; } });
  assert.match(sent.at(-1).content, /привет\n\[Engine note:[^\]]*Гильдан/);
  assert.doesNotMatch(JSON.stringify(state.messages), /Engine note/);
});
