// Запрос роли должен влезать в контекст модели. Сокращается только то, без чего ход остаётся верным:
// сначала старая история, потом давние воспоминания, потом наименее важные заметки, в конце стартовый сюжет.
// Инструкция роли, правила, текущее состояние и ход игрока не трогаются никогда.

import { estimateTokens } from "./budget.js";

// [начало заголовка раздела, какой конец отрезать первым]
const TRIMMABLE = [
  ["Недавно", "head"], ["Уже было на фоне", "head"], ["Что ты помнишь", "head"],
  ["Твои заметки", "tail"], ["Общие заметки", "tail"], ["Заметки", "tail"], ["Стартовый сюжет", "tail"]
];

export function fitPrompt(user, room) {
  const parts = user.split(/\n\n(?=## )/);
  let size = estimateTokens(user);
  const cut = [];
  for (const [title, end] of TRIMMABLE) {
    if (size <= room) break;
    const i = parts.findIndex((p) => p.startsWith(`## ${title}`));
    if (i === -1) continue;
    // хвост раздела может нести ещё и непомеченный текст после пустой строки — он остаётся
    const [block, ...after] = parts[i].split("\n\n");
    const [head, ...lines] = block.split("\n");
    let removed = 0;
    while (lines.length && size > room) {
      const line = end === "head" ? lines.shift() : lines.pop();
      size -= (line.length + 1) / 2.5; // дробно: округление по строкам занижало бы остаток
      removed++;
    }
    if (!removed) continue;
    cut.push(`«${head.replace(/^## /, "")}» — ${lines.length ? `строк: ${removed}` : "целиком"}`);
    parts[i] = [lines.length ? [head, ...lines].join("\n") : "", ...after].filter(Boolean).join("\n\n");
  }
  return { text: parts.filter(Boolean).join("\n\n"), cut, over: size > room };
}
