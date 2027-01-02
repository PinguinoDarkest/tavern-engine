// Лист персонажа игрока (чарник): короткие поля, шесть характеристик и максимум HP.

import { CHARACTERISTICS } from "./pipeline/schemas.js";

export const HERO_FIELDS = [["gender", "Пол", 20], ["age", "Возраст", 20], ["race", "Раса", 40], ["job", "Занятие", 60]];
export const HERO_TEXTS = [["appearance", "Внешность (это видят все)", 400], ["about", "О себе: прошлое, умения, цели, вещи (это знает только мастер)", 800]];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const int = (v, min, max, fallback) => (v !== "" && v !== null && Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : fallback);

export function normalizeHero(saved) {
  const src = isObject(saved) ? saved : {};
  const hero = {};
  for (const [key, , max] of [...HERO_FIELDS, ...HERO_TEXTS]) hero[key] = typeof src[key] === "string" ? src[key].slice(0, max) : "";
  hero.stats = Object.fromEntries(CHARACTERISTICS.map((name) => [name, int(src.stats?.[name], 1, 20, 10)]));
  hero.maxHp = int(src.maxHp, 1, 999, 20);
  return hero;
}

export const modifier = (score) => Math.floor((score - 10) / 2);
export const signed = (n) => (n >= 0 ? `+${n}` : String(n));

const filled = (hero) => [...HERO_FIELDS, ...HERO_TEXTS].some(([key]) => hero[key].trim()) || Object.values(hero.stats).some((v) => v !== 10);

/** Полный лист — для мастера игры, нарратора и режима «моно». Пустой лист ничего не добавляет. */
export function heroSheet(state, name) {
  const hero = state.hero;
  // прошлое из других кампаний знает только мастер
  const past = (state.story ?? []).filter((s) => s.campaign !== state.campaign?.id).slice(-6);
  if (!hero || (!filled(hero) && !past.length)) return "";
  const lines = [`Имя: ${name}`];
  for (const [key, title] of HERO_FIELDS) if (hero[key].trim()) lines.push(`${title}: ${hero[key].trim()}`);
  if (hero.appearance.trim()) lines.push(`Внешность: ${hero.appearance.trim()}`);
  if (hero.about.trim()) lines.push(`О себе (NPC этого не знают, пока не увидят или не услышат): ${hero.about.trim()}`);
  lines.push(`Характеристики (модификатор): ${CHARACTERISTICS.map((c) => `${c} ${hero.stats[c]} (${signed(modifier(hero.stats[c]))})`).join(", ")}`);
  if (past.length) lines.push(`Прошлое персонажа в других историях (здесь об этом никто не знает): ${past.map((s) => s.text).join(" ")}`);
  return lines.join("\n");
}

/** То, что NPC видят своими глазами: пол, раса, внешность. */
export function heroLooks(state) {
  const hero = state.hero;
  if (!hero) return "";
  return [hero.gender, hero.race, hero.appearance].map((v) => v.trim()).filter(Boolean).join(", ");
}

/** Переносит имя и максимум HP из листа на здоровье игрока. Полное здоровье остаётся полным. */
export function applyHero(state, name) {
  const entity = state.game.entities.find((e) => e.kind === "player");
  if (!entity) return;
  if (name) entity.name = name;
  const max = state.hero.maxHp;
  if (entity.maxHp === max) return;
  const full = entity.hp >= entity.maxHp;
  entity.maxHp = max;
  entity.hp = full && !entity.dead ? max : Math.min(entity.hp, max);
}
