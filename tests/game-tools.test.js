import test from "node:test";
import assert from "node:assert/strict";
import { rollDice, parseDice, rollCheck, applyDamage, heal, getHealth, advanceTime, describeTime, randomDie } from "../public/js/game-tools.js";

const fixed = (...values) => () => values.shift();

test("формулы из ТЗ", () => {
  assert.equal(rollDice("1d20", fixed(7)).total, 7);
  assert.equal(rollDice("2d6", fixed(3, 4)).total, 7);
  assert.equal(rollDice("1d20+5", fixed(7)).total, 12);
  const minus = rollDice("2d6-2", fixed(6, 1));
  assert.deepEqual([minus.rolls, minus.modifiers, minus.total, minus.formula], [[6, 1], [-2], 5, "2d6-2"]);
});

test("преимущество и помеха", () => {
  assert.equal(rollDice("2d20kh1", fixed(4, 17)).total, 17);
  assert.equal(rollDice("2d20kl1", fixed(4, 17)).total, 4);
  assert.deepEqual(rollDice("2d20kh1", fixed(4, 17)).rolls, [4, 17]);
});

test("неверные формулы отклоняются", () => {
  for (const bad of ["", "d1", "0d6", "101d6", "1d20kh2", "1d20;alert(1)", "abc", "1d2000", 5]) {
    assert.throws(() => parseDice(bad), undefined, String(bad));
  }
});

test("случайные значения в пределах и покрывают все грани", () => {
  const seen = new Set();
  for (let i = 0; i < 5000; i++) {
    const v = randomDie(20);
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 20);
    seen.add(v);
  }
  assert.equal(seen.size, 20);
});

test("проверка: d20 + характеристика - 10 и готовый модификатор", () => {
  const byScore = rollCheck({ score: 14, dc: 15 }, { rng: fixed(11) });
  assert.deepEqual([byScore.total, byScore.success], [15, true]);
  assert.match(byScore.breakdown, /11 \+ 14 - 10 = 15 против DC 15 — УСПЕХ/);
  const low = rollCheck({ modifier: -2, dc: 10 }, { rng: fixed(11) });
  assert.deepEqual([low.total, low.success], [9, false]);
  assert.equal(rollCheck({ modifier: 0, dc: 10, mode: "advantage" }, { rng: fixed(2, 19) }).total, 19);
  assert.equal(rollCheck({ modifier: 0, dc: 10, mode: "disadvantage" }, { rng: fixed(2, 19) }).total, 2);
});

test("проверка: подключаемый источник характеристик и ошибки", () => {
  const r = rollCheck({ characteristic: "Сила", dc: 10 }, { rng: fixed(5), resolveCharacteristic: () => 16 });
  assert.equal(r.total, 11);
  assert.throws(() => rollCheck({ dc: 10 }));
  assert.throws(() => rollCheck({ modifier: 1, score: 12, dc: 10 }));
  assert.throws(() => rollCheck({ modifier: 1, dc: 10, mode: "x" }));
});

test("урон, лечение, без сознания и смерть", () => {
  const e = { id: "t", name: "Тест", hp: 10, maxHp: 10, dead: false };
  assert.equal(applyDamage(e, 4).hp, 6);
  assert.equal(heal(e, 100).hp, 10);
  assert.equal(applyDamage(e, 15).status, "unconscious");
  assert.equal(heal(e, 3).status, "conscious");
  assert.equal(applyDamage(e, 13).status, "dead"); // излишек 10 >= maxHp
  assert.equal(getHealth(e).hp, 0);
  assert.throws(() => heal(e, 1));
  assert.throws(() => applyDamage(e, -1));
});

test("игровое время и календарь", () => {
  const game = { timeMinutes: 23 * 60 + 30 };
  const r = advanceTime(game, { hours: 1 });
  assert.deepEqual([r.now.day, r.now.time], [2, "00:30"]);
  const d = describeTime(360 * 24 * 60);
  assert.deepEqual([d.day, d.dayOfMonth, d.month, d.year], [361, 1, 1, 2]);
  assert.throws(() => advanceTime(game, {}));
  assert.throws(() => advanceTime(game, { minutes: -5 }));
});
