import test from "node:test";
import assert from "node:assert/strict";
import { createState, normalizeState } from "../public/js/game-state.js";
import { normalizeHero, modifier, heroSheet, heroLooks, applyHero } from "../public/js/hero.js";
import { resolveAction } from "../public/js/pipeline/resolve.js";
import { buildSystemPrompt } from "../public/js/prompt.js";

test("лист персонажа: значения по умолчанию и границы", () => {
  const hero = normalizeHero({ stats: { "Сила": 99, "Ловкость": "abc" }, maxHp: -5, race: 7 });
  assert.equal(hero.stats["Сила"], 20);
  assert.equal(hero.stats["Ловкость"], 10);
  assert.equal(hero.maxHp, 1);
  assert.equal(hero.race, "");
  assert.equal(modifier(8), -1);
  assert.equal(modifier(15), 2);
  // старая сессия без листа получает пустой
  assert.equal(normalizeState({ messages: [] }).hero.maxHp, 20);
});

test("пустой лист не попадает в промпт, заполненный попадает", () => {
  const state = createState();
  assert.equal(heroSheet(state, "Гильдан"), "");
  assert.doesNotMatch(buildSystemPrompt(state), /## Player character/);
  state.hero = normalizeHero({ race: "гном", about: "беглый счетовод", stats: { "Харизма": 16 } });
  assert.match(heroSheet(state, "Гильдан"), /Харизма 16 \(\+3\)/);
  assert.match(buildSystemPrompt(state), /беглый счетовод/);
  // NPC видят только внешнее
  assert.equal(heroLooks(state), "гном");
});

test("максимум HP из листа: полное здоровье остаётся полным, раны не лечатся", () => {
  const state = createState();
  const me = () => state.game.entities.find((e) => e.kind === "player");
  state.hero.maxHp = 30;
  applyHero(state, "Боб");
  assert.deepEqual([me().name, me().hp, me().maxHp], ["Боб", 30, 30]);
  me().hp = 12;
  state.hero.maxHp = 40;
  applyHero(state, "Боб");
  assert.deepEqual([me().hp, me().maxHp], [12, 40]);
  state.hero.maxHp = 5;
  applyHero(state, "Боб");
  assert.equal(me().hp, 5);
});

test("модификатор характеристики участвует в проверке", () => {
  const state = createState();
  const result = resolveAction(state, { actor: "Гильдан", needsCheck: true, characteristic: "Сила", difficulty: "средне", harm: "none", target: null, modifier: 4 });
  assert.match(result.lines[0].content, /\+ ?4/);
});
