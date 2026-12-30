// node tools/import-cards.mjs путь/к/NPC_ai.md  ->  public/data/npcs.json
import { readFile, writeFile } from "node:fs/promises";
import { parseCards } from "../public/js/pipeline/cards.js";

const source = process.argv[2];
if (!source) { console.error("Укажите файл: node tools/import-cards.mjs NPC_ai.md"); process.exit(1); }
const data = parseCards(await readFile(source, "utf8"));
if (!data.cards.length) { console.error("Карточки не найдены: нужны блоки «## 1. Имя»."); process.exit(1); }
await writeFile(new URL("../public/data/npcs.json", import.meta.url), JSON.stringify(data, null, 1));
console.log(`Карточек: ${data.cards.length}, правил: ${data.rules.length}`);
