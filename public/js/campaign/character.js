// Сохранения персонажа и кампании — два отдельных файла. Персонаж переносится между кампаниями,
// кампания хранит мир. Импорт сначала строит план на копии состояния и ничего не меняет при ошибке.

import { normalizeState, createState } from "../game-state.js";
import { normalizeHero, applyHero } from "../hero.js";
import { findCharacter, cleanName } from "../character-registry.js";
import { CHARACTERISTICS } from "../pipeline/schemas.js";
import { npcState } from "../pipeline/world.js";
import { typeOf, itemsOf, addItem, ITEM_TYPES } from "../world/items.js";
import { addEffect, effectsOf, EFFECTS } from "../world/rules.js";
import { newId } from "./ids.js";

export const VERSION = 1;
export const STORY_LIMIT = 40;
const player = (state) => state.game.entities.find((e) => e.kind === "player");
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

export const normalizeStory = (saved) => (Array.isArray(saved) ? saved : []).filter((s) => s && typeof s.text === "string")
  .slice(-STORY_LIMIT).map((s) => ({ text: s.text.slice(0, 300), campaign: text(s.campaign, 40), title: text(s.title, 80) }));

/** Личная хроника героя: то, что делал и видел он сам. */
export function addStory(state, line) {
  state.story.push({ text: line.slice(0, 300), campaign: state.campaign.id, title: state.title.slice(0, 80) });
  state.story.splice(0, state.story.length - STORY_LIMIT);
}

export function exportCharacter(state) {
  const me = player(state);
  const items = itemsOf(state, "c:player").map(({ type, qty, equipped }) => ({ type, qty, ...(equipped ? { equipped: true } : {}) }));
  return {
    format: "tavern-character", version: VERSION, id: state.heroId,
    name: findCharacter(state.characters, "player").name,
    hero: structuredClone(state.hero),
    health: { hp: me.hp, maxHp: me.maxHp, dead: me.dead },
    effects: effectsOf(state, "player").map((e) => ({ name: e.name, minutes: e.until === null ? null : e.until - state.game.timeMinutes })),
    items,
    types: Object.fromEntries(items.filter((i) => !ITEM_TYPES[i.type]).map((i) => [i.type, state.inv.types[i.type]])),
    story: structuredClone(state.story),
    relations: Object.entries(state.npcs).filter(([, n]) => n.relations?.player)
      .map(([id, n]) => ({ npcId: id, name: findCharacter(state.characters, id)?.name ?? id, value: n.relations.player }))
  };
}

/**
 * Правила конфликтов: лист и вещи героя заменяются данными файла (повторный импорт не плодит копий);
 * неизвестные типы вещей добавляются по описанию из файла, без описания пропускаются; занятый id типа
 * с другим названием получает новый; отношения переносятся только к NPC, которые есть в кампании;
 * прошлое из другой кампании остаётся личным и NPC его не знают.
 * Возвращает { state, warnings } — новое состояние; исходное не меняется.
 */
export function importCharacter(source, data) {
  if (data?.format !== "tavern-character" || typeof data.id !== "string" || !data.hero) throw new Error("Это не файл персонажа");
  if (!(data.version <= VERSION)) throw new Error("Файл персонажа из более новой версии");
  const state = structuredClone(source);
  const warnings = [];
  const extra = Object.keys(data.hero.stats ?? {}).filter((c) => !CHARACTERISTICS.includes(c));
  if (extra.length) warnings.push(`Незнакомые характеристики пропущены: ${extra.join(", ")}`);
  state.heroId = data.id.slice(0, 40);
  state.hero = normalizeHero(data.hero);
  const name = cleanName(data.name);
  if (name) findCharacter(state.characters, "player").name = name;
  applyHero(state, name);
  const me = player(state);
  if (Number.isInteger(data.health?.hp)) me.hp = Math.max(0, Math.min(me.maxHp, data.health.hp));
  me.dead = data.health?.dead === true;
  delete me.effects;
  for (const effect of data.effects ?? []) {
    if (!Object.hasOwn(EFFECTS, effect?.name)) warnings.push(`Неизвестное состояние пропущено: ${effect?.name}`);
    else addEffect(state, "player", effect.name, effect.minutes);
  }
  state.inv.items = state.inv.items.filter((i) => i.holder !== "c:player");
  for (const item of data.items ?? []) {
    let type = item.type;
    const own = data.types?.[type];
    const known = typeOf(state, type);
    if (own && known && !ITEM_TYPES[type] && known.name !== own.name) {
      let n = 2;
      while (typeOf(state, `${item.type}_${n}`) && typeOf(state, `${item.type}_${n}`).name !== own.name) n++;
      type = `${item.type}_${n}`;
    }
    if (!typeOf(state, type)) {
      if (!own?.name || !/^[a-z0-9_-]{1,40}$/.test(type)) { warnings.push(`Неизвестный предмет пропущен: ${item.type}`); continue; }
      state.inv.types[type] = { ...own, weight: Math.max(0, Number(own.weight) || 0), stack: Math.max(1, Number(own.stack) || 1) };
    }
    try {
      const added = addItem(state, type, "player", item.qty);
      if (item.equipped) added.equipped = true;
    } catch (error) {
      warnings.push(`${typeOf(state, type).name}: ${error.message}`);
    }
  }
  state.story = normalizeStory(data.story);
  for (const npc of Object.values(state.npcs)) delete npc.relations?.player;
  for (const relation of data.relations ?? []) {
    if (findCharacter(state.characters, relation.npcId)?.type === "npc") npcState(state, relation.npcId).relations.player = text(relation.value, 80);
    else warnings.push(`В этой кампании нет персонажа ${relation.name} — отношение не перенесено`);
  }
  delete state.undo;
  delete state.replay;
  return { state, warnings };
}

export function exportCampaign(state) {
  const copy = structuredClone(state);
  delete copy.undo;
  delete copy.replay;
  copy.hero = normalizeHero();
  copy.heroId = "";
  copy.story = [];
  copy.inv.items = copy.inv.items.filter((i) => i.holder !== "c:player");
  delete player(copy).effects;
  return { format: "tavern-campaign", version: VERSION, state: copy };
}

/** Загружает мир из файла и подключает к нему текущего героя по тем же правилам, что и импорт персонажа. */
export function importCampaign(current, data) {
  if (data?.format !== "tavern-campaign" || !data.state || !Array.isArray(data.state.messages)) throw new Error("Это не файл кампании");
  if (!(data.version <= VERSION)) throw new Error("Файл кампании из более новой версии");
  const world = normalizeState(data.state);
  if (!findCharacter(world.characters, "player")) world.characters = createState().characters;
  return importCharacter(world, exportCharacter(current));
}
