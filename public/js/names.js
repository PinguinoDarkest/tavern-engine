// Сопоставление имени из свободного текста (сцена, карточки) с персонажем. Владение знаниями — всегда по ID.

const lower = (s) => String(s ?? "").trim().toLowerCase();
export const firstName = (name) => lower(name).split(/\s+/)[0] ?? "";
export const namesOf = (character) => [character.name, ...(character.metadata?.aliases ?? [])].filter(Boolean);

const starts = (text, name) => lower(text).startsWith(lower(name)) && !/^\p{L}/u.test(lower(text).slice(lower(name).length));

/**
 * Начинается ли строка с имени этого персонажа. Полное или прежнее имя — всегда;
 * одно первое слово — только если оно не подходит никому другому из others.
 */
export function addresses(line, character, others = []) {
  const rest = others.filter((c) => c.id !== character.id);
  if (namesOf(character).some((n) => starts(line, n))) return !rest.some((c) => namesOf(c).some((n) => n.length > character.name.length && starts(line, n)));
  if (rest.some((c) => namesOf(c).some((n) => starts(line, n)))) return false;
  return namesOf(character).some((n) => starts(line, firstName(n)) && !rest.some((c) => namesOf(c).some((o) => firstName(o) === firstName(n))));
}

/** Переименование не обрывает связи: прежнее имя остаётся псевдонимом. */
export function rename(character, name) {
  if (!name || name === character.name) return;
  const aliases = [...(character.metadata?.aliases ?? []), character.name].filter((n, i, all) => n !== name && all.indexOf(n) === i).slice(-6);
  character.metadata = { ...character.metadata, aliases };
  character.name = name;
}
