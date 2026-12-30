import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { exportData, parseImport } from "../public/js/card-io.js";
import { takeSnapshot, undoTurn, canUndo } from "../public/js/undo.js";
import { createState, normalizeState } from "../public/js/game-state.js";
import { startTurn, attachMessage, setTurnStatus } from "../public/js/turns.js";
import { npcState } from "../public/js/pipeline/world.js";
import { addNote } from "../public/js/pipeline/notes.js";

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");

test("экспорт и импорт карточек без потерь; чужие файлы и служебные id отклоняются", () => {
  const card = { id: "test", name: "Тест", race: "Гном", color: "#112233" };
  const portrait = "data:image/png;base64,AAAA";
  const back = parseImport(JSON.stringify(exportData([card], { test: portrait })), "a.json");
  assert.deepEqual(back.cards, [card]);
  assert.equal(back.portraits.test, portrait);
  assert.throws(() => parseImport("{", "a.json"), /JSON/);
  assert.throws(() => parseImport('{"cards":[]}', "a.json"), /нет карточек/);
  const bad = parseImport('{"cards":[{"id":"player","name":"X"},{"id":"ok","name":"Y","portrait":"http://x"}]}', "a.json");
  assert.deepEqual([bad.cards.length, bad.skipped, bad.portraits], [1, 1, {}]);
});

test("набор новых NPC: md и json совпадают, id не пересекаются с таблицей", async () => {
  const md = parseImport(await read("packs/new-npcs.md"), "new-npcs.md");
  const json = parseImport(await read("packs/new-npcs.json"), "new-npcs.json");
  assert.equal(md.cards.length, 6);
  assert.deepEqual(md.cards, json.cards);
  const base = JSON.parse(await read("public/data/npcs.json")).cards;
  assert.ok(md.cards.every((c) => !base.some((b) => b.id === c.id)));
  assert.equal(parseImport(await read("packs/new-npcs-links.json"), "l.json").cards.length, 10);
});

test("откат хода возвращает мир, но сохраняет заметку, добавленную вручную", () => {
  const state = createState();
  const turn = startTurn(state);
  state.undo = takeSnapshot(state, turn.id);
  const user = { id: "u", role: "user", content: "Бью стол.", blocks: [] };
  attachMessage(turn, user);
  state.messages.push(user);
  state.game.timeMinutes += 5;
  npcState(state, "agata_krum").mood = "злая";
  state.plot = "новый";
  addNote(state, { text: "Ручная", priority: 5, owners: ["general"], manual: true });
  setTurnStatus(state, turn, "completed");
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.ok(canUndo(saved));
  assert.equal(undoTurn(saved), "Бью стол.");
  assert.equal(saved.game.timeMinutes, 8 * 60);
  assert.equal(npcState(saved, "agata_krum").mood, "");
  assert.deepEqual([saved.plot, saved.messages.length, saved.turns.length, saved.currentTurn], ["", 0, 0, 1]);
  assert.deepEqual(saved.notes.map((n) => n.text), ["Ручная"]);
  assert.equal(undoTurn(saved), null);
});
