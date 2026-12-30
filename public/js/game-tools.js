// Игровые вычисления. Всё считает JavaScript, модель только просит.
// Модуль не знает ни о DOM, ни о модели.

export class ToolError extends Error {}

const LIMITS = { dice: 100, sides: 1000, modifier: 1000, amount: 100000 };

/** Равномерное целое 1..sides (crypto + отбраковка, без смещения). */
export function randomDie(sides) {
  const limit = Math.floor(0x100000000 / sides) * sides;
  const buf = new Uint32Array(1);
  do globalThis.crypto.getRandomValues(buf); while (buf[0] >= limit);
  return (buf[0] % sides) + 1;
}

export function parseDice(formula) {
  if (typeof formula !== "string") throw new ToolError("Формула должна быть строкой");
  const clean = formula.replace(/\s+/g, "").toLowerCase();
  const match = clean.match(/^(\d{0,3})d(\d{1,4})(?:k([hl])(\d{1,3}))?((?:[+-]\d{1,4})*)$/);
  if (!match) throw new ToolError(`Непонятная формула кубиков: «${formula.slice(0, 40)}»`);
  const count = match[1] === "" ? 1 : Number(match[1]);
  const sides = Number(match[2]);
  const keepType = match[3] ?? null;
  const keepCount = keepType ? Number(match[4]) : count;
  const modifiers = (match[5].match(/[+-]\d+/g) ?? []).map(Number);
  if (count < 1 || count > LIMITS.dice) throw new ToolError(`Число кубиков: от 1 до ${LIMITS.dice}`);
  if (sides < 2 || sides > LIMITS.sides) throw new ToolError(`Число граней: от 2 до ${LIMITS.sides}`);
  if (keepCount < 1 || keepCount > count) throw new ToolError("Оставить можно от 1 до числа брошенных кубиков");
  return { formula: clean, count, sides, keepType, keepCount, modifiers };
}

export function rollDice(formula, rng = randomDie) {
  const spec = parseDice(formula);
  const rolls = Array.from({ length: spec.count }, () => rng(spec.sides));
  let kept = rolls;
  if (spec.keepType) {
    const sorted = [...rolls].sort((a, b) => (spec.keepType === "h" ? b - a : a - b));
    kept = sorted.slice(0, spec.keepCount);
  }
  const modifier = spec.modifiers.reduce((sum, m) => sum + m, 0);
  const total = kept.reduce((sum, r) => sum + r, 0) + modifier;
  return { formula: spec.formula, rolls, kept, modifiers: spec.modifiers, modifier, total };
}

const signed = (n) => (n < 0 ? `- ${-n}` : `+ ${n}`);

/**
 * Проверка характеристики: d20 + характеристика - 10 против DC.
 * Можно передать score (значение характеристики) ИЛИ готовый modifier.
 * resolveCharacteristic(actor, name) -> score | null — точка подключения
 * будущей системы персонажей.
 */
export function rollCheck(
  { characteristic = "", score, modifier, dc, mode = "normal", actor = "" },
  { rng = randomDie, resolveCharacteristic = () => null } = {}
) {
  if (!Number.isInteger(dc) || dc < 0 || dc > 100) throw new ToolError("DC: целое число от 0 до 100");
  if (!["normal", "advantage", "disadvantage"].includes(mode)) {
    throw new ToolError("mode: normal, advantage или disadvantage");
  }
  if (score !== undefined && modifier !== undefined) throw new ToolError("Укажите что-то одно: score или modifier");
  if (score === undefined && modifier === undefined) {
    const resolved = resolveCharacteristic(actor, characteristic);
    if (!Number.isInteger(resolved)) throw new ToolError("Не задано значение: передайте modifier или score");
    score = resolved;
  }
  if (score !== undefined) {
    if (!Number.isInteger(score) || score < 0 || score > 100) throw new ToolError("score: целое число от 0 до 100");
    modifier = score - 10;
  }
  if (!Number.isInteger(modifier) || Math.abs(modifier) > LIMITS.modifier) throw new ToolError("modifier: целое число");

  const formula = mode === "advantage" ? "2d20kh1" : mode === "disadvantage" ? "2d20kl1" : "1d20";
  const roll = rollDice(formula, rng);
  const die = roll.kept[0];
  const total = die + modifier;
  const success = total >= dc;
  const diceText = roll.rolls.length > 1 ? `[${roll.rolls.join(", ")}] → ${die}` : `${die}`;
  const modText = score !== undefined ? `+ ${score} - 10` : signed(modifier);
  return {
    actor, characteristic, mode, formula, rolls: roll.rolls, die, modifier,
    ...(score !== undefined ? { score } : {}),
    dc, total, success,
    breakdown: `${formula}: ${diceText} ${modText} = ${total} против DC ${dc} — ${success ? "УСПЕХ" : "ПРОВАЛ"}`
  };
}

// ---------- Здоровье ----------

export const statusText = (s) =>
  ({ dead: " (мёртв)", unconscious: " (без сознания)", destroyed: " (разрушен)" })[s] ?? "";

export function healthStatus(entity) {
  if (entity.kind === "object") return entity.dead || entity.hp <= 0 ? "destroyed" : "intact";
  if (entity.dead) return "dead";
  return entity.hp <= 0 ? "unconscious" : "conscious";
}

export function getHealth(entity) {
  return { id: entity.id, name: entity.name, hp: entity.hp, maxHp: entity.maxHp, status: healthStatus(entity) };
}

function checkAmount(amount) {
  if (!Number.isInteger(amount) || amount < 0 || amount > LIMITS.amount) {
    throw new ToolError("amount: целое неотрицательное число");
  }
}

/** Упрощённое правило: 0 HP — без сознания; излишек урона >= maxHp — смерть. */
export function applyDamage(entity, amount) {
  checkAmount(amount);
  const before = entity.hp;
  if (!entity.dead) {
    if (amount - entity.hp >= entity.maxHp) entity.dead = true;
    entity.hp = Math.max(0, entity.hp - amount);
  }
  return { ...getHealth(entity), before, damage: amount };
}

export function heal(entity, amount) {
  checkAmount(amount);
  if (entity.dead) throw new ToolError(`${entity.name}: ${entity.kind === "object" ? "объект разрушен" : "мёртв"}, обычное лечение не действует`);
  const before = entity.hp;
  entity.hp = Math.min(entity.maxHp, entity.hp + amount);
  return { ...getHealth(entity), before, healed: entity.hp - before };
}

// ---------- Игровое время ----------
// Календарь: 12 месяцев по 30 дней. Время хранится как число игровых минут.

export const DAY = 24 * 60;

export function describeTime(totalMinutes) {
  const dayIndex = Math.floor(totalMinutes / DAY);
  const minuteOfDay = totalMinutes % DAY;
  const pad = (n) => String(n).padStart(2, "0");
  const day = dayIndex + 1;
  const dayOfMonth = (dayIndex % 30) + 1;
  const month = (Math.floor(dayIndex / 30) % 12) + 1;
  const year = Math.floor(dayIndex / 360) + 1;
  return {
    day, dayOfMonth, month, year,
    time: `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`,
    date: `${dayOfMonth}-й день ${month}-го месяца, год ${year}`,
    totalMinutes
  };
}

export function advanceTime(game, { minutes = 0, hours = 0 }) {
  for (const [name, value] of [["minutes", minutes], ["hours", hours]]) {
    if (!Number.isInteger(value) || value < 0) throw new ToolError(`${name}: целое неотрицательное число`);
  }
  const delta = minutes + hours * 60;
  if (delta <= 0) throw new ToolError("Укажите minutes или hours больше нуля");
  if (delta > 360 * DAY) throw new ToolError("Нельзя продвинуть время больше чем на год за раз");
  const before = describeTime(game.timeMinutes);
  game.timeMinutes += delta;
  return { advancedMinutes: delta, before, now: describeTime(game.timeMinutes) };
}
