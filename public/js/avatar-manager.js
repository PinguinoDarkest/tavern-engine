// Подготовка и хранение портретов: обрезка по центру, 512x512, PNG на диске проекта.

export const AVATAR_SIZE = 512;
const TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_SOURCE = 20 * 1024 * 1024;

export function centerCrop(width, height) {
  const size = Math.min(width, height);
  return { x: Math.floor((width - size) / 2), y: Math.floor((height - size) / 2), size };
}

export async function prepareAvatar(file) {
  if (!TYPES.includes(file.type)) throw new Error("Поддерживаются только PNG, JPG и WebP");
  if (file.size > MAX_SOURCE) throw new Error("Файл больше 20 МБ");
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error("Не удалось прочитать изображение — файл повреждён?"); }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = AVATAR_SIZE;
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  const crop = centerCrop(bitmap.width, bitmap.height);
  context.drawImage(bitmap, crop.x, crop.y, crop.size, crop.size, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  bitmap.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return { blob, dataUrl: canvas.toDataURL("image/png") };
}

const route = (character) => (character.type === "player" ? "/api/avatar/player" : `/api/avatar/npc/${character.id}`);

async function send(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error?.message ?? `Сервер ответил ${response.status}`);
  }
}

export const saveAvatar = (character, blob) => send(route(character), { method: "PUT", headers: { "Content-Type": "image/png" }, body: blob });
export const deleteAvatar = (character) => send(route(character), { method: "DELETE" });
