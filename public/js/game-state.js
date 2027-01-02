// Состояние сессии: структура по умолчанию и приведение сохранённых данных к ней.

import { normalizeHero } from "./hero.js";
import { defaultCharacters, normalizeCharacters } from "./character-registry.js";
import { parseDialogue } from "./dialogue-parser.js";
import { normalizeNpcs } from "./pipeline/world.js";
import { normalizeNotes } from "./pipeline/notes.js";
import { emptyMemory, normalizeMemory } from "./pipeline/knowledge.js";
import { ROLES } from "./pipeline/roles.js";
import { TEST_SCENE } from "./test-scene.js";
import { restoreWorld } from "./undo.js";
import { normalizeWorld } from "./pipeline/clock.js";
import { discardTurn } from "./turn-guard.js";
import { defaultMap, normalizeMap, addPlace, nodeByName, HOME } from "./world/map.js";
import { normalizeCast } from "./campaign/npcs.js";
import { normalizeStory } from "./campaign/character.js";
import { newId } from "./campaign/ids.js";
import { normalizeInventory } from "./world/items.js";
import { TURN_STATUSES, addMissingTurns, attachMessage, currentTurnNumber } from "./turns.js";

export const SCHEMA_VERSION = 5;
export const JOURNAL_LIMIT = 200;

// Промпт по умолчанию из 0.1–0.3: его содержимое теперь в модулях prompt.js.
const OLD_PROMPT = "Ты — ведущий текстовой фэнтезийной RPG. Пиши атмосферно, сохраняй последовательность событий и не меняй состояние мира без игровых оснований.";
const entityKind = (e) => (["player", "object", "npc"].includes(e.kind) ? e.kind : e.id === "gildan" ? "player" : "object");

export function createGame() {
  return {
    timeMinutes: 8 * 60, // День 1, 08:00
    // Тестовые сущности — не боевая система.
    entities: [
      { id: "gildan", kind: "player", name: "Гильдан", hp: 20, maxHp: 20, dead: false },
      { id: "dummy", kind: "object", name: "Манекен", hp: 10, maxHp: 10, dead: false }
    ]
  };
}

const number = (v, fallback, min, max) => (Number.isFinite(v) && v >= min && v <= max ? v : fallback);

/** Настройки конвейера: всё неверное заменяется значениями по умолчанию. */
export function normalizePipeline(saved) {
  const data = saved && typeof saved === "object" ? saved : {};
  const roles = {};
  for (const [name, def] of Object.entries(ROLES)) {
    const role = data.roles?.[name] ?? {};
    roles[name] = {
      model: typeof role.model === "string" ? role.model : "",
      temperature: number(role.temperature, def.temperature, 0, 2),
      maxTokens: number(role.maxTokens, def.maxTokens, 64, 16384),
      think: role.think === true,
      ...(role.manual === true ? { manual: true } : {}) // лимит задан руками — авторасчёт его не трогает
    };
  }
  const limits = data.limits ?? {};
  return {
    enabled: data.enabled !== false,
    background: data.background !== false,
    master: data.master !== false,
    masterMoves: data.masterMoves !== false,
    chronicler: data.chronicler !== false,
    notesPick: data.notesPick === "priority" ? "priority" : "recent",
    dynamicNpcs: data.dynamicNpcs !== false,
    notesEvery: number(data.notesEvery, 5, 1, 10),
    verifier: data.verifier === true,
    roles,
    limits: {
      // до 9.7 значение по умолчанию было 10: сохранённая десятка без отметки rev — это оно, а не выбор игрока
      llmCalls: Math.max(5, number(!limits.rev && limits.llmCalls === 10 ? 12 : limits.llmCalls, 12, 1, 20)),
      rev: 2,
      actors: number(limits.actors, 3, 1, 6),
      replyDepth: number(limits.replyDepth ?? limits.extraReactions, 1, 0, 4),
      retries: number(limits.retries, 1, 0, 2),
      timeoutSec: number(limits.timeoutSec, 300, 1, 1800)
    }
  };
}

export function createState() {
  return {
    version: SCHEMA_VERSION,
    title: "Новая сессия",
    messages: [],
    systemPrompt: TEST_SCENE,
    temperature: 0.85,
    maxTokens: 2048,
    stream: true,
    toolSettings: { enabled: true, maxCalls: 5 },
    game: createGame(),
    characters: defaultCharacters(),
    pipeline: normalizePipeline(),
    npcs: {},
    memory: emptyMemory(), // 9.7а: журнал событий и знаний, пока не подключён к ходу
    notes: [],
    noteSeq: 0,
    plot: "",
    current: "",
    world: { seq: 0, events: [], tasks: [] },
    worldRules: "",
    map: defaultMap(),
    inv: normalizeInventory(),
    campaign: { id: newId("c"), applied: [] },
    heroId: newId("h"),
    story: [],
    cast: normalizeCast(),
    hero: normalizeHero(),
    model: "",
    foldBackground: true,
    journal: [],
    turns: [],
    currentTurn: 1
  };
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export const newMessageId = () => `message_${globalThis.crypto.randomUUID()}`;

const isString = (v) => typeof v === "string";
const BLOCK_TYPES = ["narration", "npc_dialogue", "player_dialogue", "master_text", "tool_result"];
const isBlock = (b) => isObject(b) && BLOCK_TYPES.includes(b.type) && isString(b.content);
const isApiTurn = (t) => isObject(t) && (t.role === "user" || t.role === "assistant") && isString(t.content);

/** Старые и частично повреждённые сообщения приводятся к формату с блоками. Источник не меняется. */
export function migrateMessage(message) {
  const out = { ...message, id: isString(message.id) && message.id ? message.id : newMessageId() };
  if (!["user", "assistant", "error"].includes(out.role)) out.role = "assistant";
  if (!isString(out.content)) out.content = "";
  if (!isString(out.turnId)) delete out.turnId;
  for (const key of ["reasoning", "diagnostic", "streaming"]) if (!isString(out[key])) delete out[key];
  if (out.notices !== undefined) out.notices = Array.isArray(out.notices) ? out.notices.filter(isString) : [];
  if (out.apiTurns !== undefined) {
    if (Array.isArray(out.apiTurns)) out.apiTurns = out.apiTurns.filter(isApiTurn);
    else delete out.apiTurns;
  }
  const blocks = Array.isArray(out.blocks) ? out.blocks.filter(isBlock) : null;
  // пустой или целиком негодный список блоков восстанавливается из исходного текста
  if (blocks && (blocks.length || !out.content.trim() || out.streaming)) out.blocks = blocks;
  else if (out.role === "user") out.blocks = [{ type: "player_dialogue", speakerId: "player", content: out.content }];
  else if (Array.isArray(out.parts) && out.parts.length) {
    out.blocks = out.parts.filter((p) => isObject(p) && isString(p.text)).flatMap((p) => (p.type === "tool"
      ? [{ type: "tool_result", content: p.text, ok: p.ok !== false }]
      : parseDialogue(p.text)));
  } else out.blocks = parseDialogue(out.content);
  delete out.parts;
  if (out.stages !== undefined) out.stages = Array.isArray(out.stages) ? out.stages.filter(isObject) : [];
  if (out.presentIds !== undefined) out.presentIds = Array.isArray(out.presentIds) ? out.presentIds.filter(isString) : [];
  if (out.record !== undefined && !(isObject(out.record) && Array.isArray(out.record.present))) delete out.record;
  if (out.streaming) { // страницу перезагрузили, пока реплика печаталась
    out.blocks = [...out.blocks, ...parseDialogue(out.streaming)];
    delete out.streaming;
  }
  return out;
}

const isEntity = (e) => isObject(e) && isString(e.id) && isString(e.name) && Number.isInteger(e.hp) && Number.isInteger(e.maxHp);
const isTurn = (t) => isObject(t) && isString(t.id) && Number.isInteger(t.number) && t.number > 0;

function normalizeMessages(saved) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(saved) ? saved : []) {
    if (!isObject(raw)) continue;
    const hasData = (isString(raw.content) && raw.content.trim()) || raw.apiTurns?.length || raw.parts?.length || raw.blocks?.length || raw.pending;
    if (!hasData) continue; // пустые ответы из-за ошибки 0.1
    const message = migrateMessage(raw);
    if (seen.has(message.id)) message.id = newMessageId();
    seen.add(message.id);
    out.push(message);
  }
  return out;
}

function normalizeTurns(saved, messages) {
  const seen = new Set();
  const turns = [];
  for (const raw of Array.isArray(saved) ? saved : []) {
    if (!isTurn(raw) || seen.has(raw.id)) continue;
    seen.add(raw.id);
    let status = TURN_STATUSES.includes(raw.status) ? raw.status : "interrupted";
    if (status === "pending" || status === "generating") status = "interrupted"; // после перезапуска никто не генерирует
    turns.push({
      id: raw.id, number: raw.number, status,
      startedAt: isString(raw.startedAt) ? raw.startedAt : null,
      completedAt: status === "completed" && isString(raw.completedAt) ? raw.completedAt : null,
      messageIds: []
    });
  }
  for (const message of messages) {
    const turn = turns.find((t) => t.id === message.turnId);
    if (turn) attachMessage(turn, message);
    else delete message.turnId;
  }
  addMissingTurns(turns, messages);
  return turns;
}

/**
 * Сохранения до 0.9.5 хранили место NPC только текстом. Отсутствующие получают узел на карте с тем же названием;
 * сам текст остаётся. Присутствующие стоят там же, где игрок.
 */
function placeNpcs(state) {
  for (const npc of Object.values(state.npcs)) {
    if (npc.present) { npc.loc = state.map.here; continue; }
    if (!npc.place) continue;
    const node = nodeByName(state.map, npc.place) ?? addPlace(state.map, { name: npc.place, from: HOME, source: "сохранение" }).node;
    if (node) npc.loc = node.id;
  }
}

/** Принимает сохранение любой версии и возвращает полное, проверенное состояние. */
export function normalizeState(saved) {
  const base = createState();
  if (!isObject(saved)) return base;
  const state = { ...base, ...saved, version: SCHEMA_VERSION };
  if (!isString(saved.systemPrompt) && saved.messages?.length) state.systemPrompt = "";
  for (const key of ["title", "systemPrompt"]) if (!isString(state[key])) state[key] = base[key];
  for (const key of ["temperature", "maxTokens"]) if (!Number.isFinite(state[key])) state[key] = base[key];
  state.stream = state.stream !== false;
  const tools = isObject(saved.toolSettings) ? saved.toolSettings : {};
  state.toolSettings = {
    enabled: tools.enabled !== false,
    maxCalls: Number.isInteger(tools.maxCalls) && tools.maxCalls >= 1 && tools.maxCalls <= 10 ? tools.maxCalls : base.toolSettings.maxCalls
  };
  state.game = { ...base.game, ...(isObject(saved.game) ? saved.game : {}) };
  if (!Number.isInteger(state.game.timeMinutes) || state.game.timeMinutes < 0) state.game.timeMinutes = base.game.timeMinutes;
  state.game.entities = Array.isArray(state.game.entities) ? state.game.entities.filter(isEntity) : [];
  if (!state.game.entities.length) state.game.entities = base.game.entities;
  state.game.entities = state.game.entities.map((e) => ({ ...e, kind: entityKind(e) }));
  state.characters = normalizeCharacters(saved.characters);
  state.pipeline = normalizePipeline(saved.pipeline);
  state.npcs = normalizeNpcs(saved.npcs);
  const { memory, problems } = normalizeMemory(saved.memory);
  state.memory = memory;
  if (problems.length) console.warn(`Журнал знаний: ${problems.length} записей с ошибками`, problems.slice(0, 10));
  state.map = normalizeMap(saved.map);
  state.inv = normalizeInventory(saved.inv);
  const campaign = isObject(saved.campaign) ? saved.campaign : {};
  state.campaign = {
    id: isString(campaign.id) && campaign.id ? campaign.id : base.campaign.id,
    applied: Array.isArray(campaign.applied) ? campaign.applied.filter(isString) : []
  };
  state.heroId = isString(saved.heroId) && saved.heroId ? saved.heroId : base.heroId;
  state.story = normalizeStory(saved.story);
  state.cast = normalizeCast(saved.cast);
  if (!saved.map) placeNpcs(state);
  state.notes = normalizeNotes(saved.notes);
  state.noteSeq = Number.isInteger(saved.noteSeq) ? saved.noteSeq : 0;
  state.hero = normalizeHero(saved.hero);
  state.worldRules = typeof saved.worldRules === "string" ? saved.worldRules.slice(0, 2000) : "";
  state.world = normalizeWorld(saved.world);
  state.current = typeof saved.current === "string" ? saved.current.slice(0, 700) : "";
  state.plot = typeof saved.plot === "string" ? saved.plot.slice(0, 1200) : "";
  state.journal = (Array.isArray(saved.journal) ? saved.journal : [])
    .filter((e) => isObject(e) && isString(e.tool) && (e.ok ? isObject(e.result) : true)).slice(-JOURNAL_LIMIT);
  if (!isObject(state.undo) || !isString(state.undo.turnId) || !isObject(state.undo.data) || !Array.isArray(state.undo.noted)) delete state.undo;
  if (isObject(saved.replay) && isString(saved.replay.text) && isObject(saved.replay.rolls)) state.replay = saved.replay;
  else delete state.replay;
  state.foldBackground = saved.foldBackground !== false;
  state.model = isString(saved.model) ? saved.model : "";
  state.messages = normalizeMessages(saved.messages);
  state.turns = normalizeTurns(saved.turns, state.messages);
  // Старый стандартный промпт: в начатой игре убираем, в пустой заменяем тестовой сценой.
  if (saved.systemPrompt === OLD_PROMPT) state.systemPrompt = state.messages.length ? "" : TEST_SCENE;
  state.currentTurn = currentTurnNumber(state.turns);
  for (const message of state.messages) {
    if (message.pending) { // страницу перезагрузили во время генерации
      delete message.pending;
      // незаконченный ход не применяется: мир возвращается к снимку перед ним
      if (message.turnId && state.undo?.turnId === message.turnId) {
        restoreWorld(state, state.undo.data);
        discardTurn(state, message);
      }
      message.notices = [...(message.notices ?? []), "Генерация прервана перезагрузкой страницы"];
    }
  }
  return state;
}

export function findEntity(game, key) {
  const needle = String(key).trim().toLowerCase();
  return game.entities.find((e) => e.id.toLowerCase() === needle || e.name.toLowerCase() === needle) ?? null;
}

export function addJournal(state, entry) {
  state.journal.push({ at: new Date().toISOString(), ...entry });
  if (state.journal.length > JOURNAL_LIMIT) state.journal.splice(0, state.journal.length - JOURNAL_LIMIT);
}
