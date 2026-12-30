// Программная проверка повествования. Ничего не переписывает сама — только находит нарушения.

// \b в JavaScript не видит границ русских слов, поэтому границы заданы через \p{L}.
const END = "(?!\\p{L})";
const START = "(?<!\\p{L})";
const SAY = "(?:говоришь|говорите|спрашиваешь|спрашиваете|отвечаешь|отвечаете|думаешь|решаешь)";
const SPEECH_OF_PLAYER = new RegExp(`—\\s*${SAY}${END}|${START}ты\\s+${SAY}${END}`, "iu");
const FOREIGN = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]|\b[A-Za-z]{3,}(?:\s+[A-Za-z]{2,})*\b/;
const NUMBERS = /\d+\s*(?:HP|хп)(?!\p{L})|\bDC\s*\d+|\b\d*d\d+\b/iu;
export const DASH_LINE = /^\s*[—–]\s*|^\s*-\s+/;

const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** beats: [{id, speech?, required}], texts: Map(id -> строка). Возвращает [{beat, issue}]. */
export function checkNarration(beats, texts) {
  const problems = [];
  const add = (beat, issue) => problems.push({ beat, issue });
  for (const beat of beats) {
    const text = texts.get(beat.id) ?? "";
    if (!text.trim()) { if (beat.required) add(beat.id, "нет описания для этого блока"); continue; }
    if (text.includes(":::") || text.includes('"type"')) add(beat.id, "в тексте разметка или команда");
    if (text.split("\n").some((l) => DASH_LINE.test(l))) add(beat.id, "в повествовании прямая речь с тире");
    if (beat.speech && norm(beat.speech).length > 8 && norm(text).includes(norm(beat.speech))) add(beat.id, "реплика NPC повторена в повествовании");
    if (SPEECH_OF_PLAYER.test(text)) add(beat.id, "написаны слова, мысли или решения игрока");
    if (FOREIGN.test(text)) add(beat.id, "текст не на русском языке");
    if (NUMBERS.test(text)) add(beat.id, "в повествовании цифры механики");
  }
  return problems;
}
