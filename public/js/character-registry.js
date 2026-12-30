// Единый реестр персонажей: кто говорит, каким цветом и с каким портретом.
// Это не карточки NPC — только то, что нужно для отображения и идентификации.

export const NEUTRAL_COLOR = "#B8AD98";
export const PLACEHOLDERS = {
  player: "assets/avatars/player-placeholder.png",
  master: "assets/avatars/master-placeholder.png",
  npc: "assets/avatars/npc-placeholder.png"
};

const ID = /^[a-z0-9_-]{1,64}$/;
export const isValidId = (id) => typeof id === "string" && ID.test(id);
export const isValidColor = (color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color);
export const cleanName = (name) => String(name ?? "").replace(/["\[\]\r\n]+/g, " ").trim().slice(0, 60);

export function avatarPath(type, id) {
  if (type === "player") return "assets/avatars/player.png";
  if (type === "master") return "assets/avatars/master.png";
  return isValidId(id) ? `assets/avatars/npcs/${id}.png` : PLACEHOLDERS.npc;
}

function record(id, name, type, color) {
  return { id, name, type, avatar: avatarPath(type, id), color, metadata: {} };
}

export function defaultCharacters() {
  return [
    record("player", "Гильдан", "player", "#9DB2C4"),
    record("master", "Мастер", "master", "#DFC18A"),
    record("agata_krum", "Агата Крум", "npc", "#C69B58"),
    record("zizi_shmyg", "Зизи Шмыг", "npc", "#8FB08A")
  ];
}

/** Чинит сохранённый реестр: неверные записи отбрасываются, игрок и мастер есть всегда. */
export function normalizeCharacters(saved) {
  const defaults = defaultCharacters();
  if (!Array.isArray(saved)) return defaults;
  const out = new Map();
  for (const item of saved) {
    if (!item || !isValidId(item.id) || out.has(item.id)) continue;
    const type = item.id === "player" || item.id === "master" ? item.id : "npc";
    out.set(item.id, {
      id: item.id,
      name: cleanName(item.name) || item.id,
      type,
      avatar: avatarPath(type, item.id),
      color: isValidColor(item.color) ? item.color : null,
      metadata: item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata) ? item.metadata : {},
      ...(Number.isFinite(item.avatarVersion) ? { avatarVersion: item.avatarVersion } : {})
    });
  }
  for (const item of defaults.slice(0, 2)) if (!out.has(item.id)) out.set(item.id, item);
  return [...out.values()];
}

export const findCharacter = (characters, id) => characters.find((c) => c.id === id) ?? null;

export function addNpc(characters, { id, name, color }) {
  if (!isValidId(id)) throw new Error("ID: латинские буквы в нижнем регистре, цифры, _ и -");
  if (findCharacter(characters, id)) throw new Error(`ID «${id}» уже занят`);
  if (!cleanName(name)) throw new Error("Укажите имя");
  const item = record(id, cleanName(name), "npc", isValidColor(color) ? color : null);
  characters.push(item);
  return item;
}

/** Всё для отрисовки говорящего. Неизвестный ID — нейтральный цвет и имя из разметки. */
export function resolveSpeaker(characters, speakerId, fallbackName = "") {
  const known = speakerId ? findCharacter(characters, speakerId) : null;
  const type = known?.type ?? "npc";
  const path = known?.avatar ?? avatarPath("npc", speakerId);
  return {
    known: Boolean(known),
    type,
    name: known?.name ?? (cleanName(fallbackName) || speakerId || "Неизвестный персонаж"),
    color: isValidColor(known?.color) ? known.color : NEUTRAL_COLOR,
    avatar: known?.avatarVersion ? `${path}?v=${known.avatarVersion}` : path,
    placeholder: PLACEHOLDERS[type]
  };
}

const TRANSLIT = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" };
export const suggestId = (name) => [...String(name).toLowerCase()].map((c) => TRANSLIT[c] ?? c).join("")
  .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
