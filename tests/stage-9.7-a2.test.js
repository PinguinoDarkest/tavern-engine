// Этап 9.7а2: границы восприятия и осведомлённости, bare, level, пересказ, выборка.
import test from "node:test";
import assert from "node:assert/strict";
import { emptyMemory, addEvent, addKnowledge, normalizeMemory } from "../public/js/pipeline/knowledge.js";
import { observe, retell, describe, recallEvents, safeBare, levelOf, bestRecord } from "../public/js/pipeline/awareness.js";

const NAMES = { grimm: "Гримм", agata: "Агата", zizi: "Зизи", marta: "Марта", torn: "Торн", player: "Гильдан" };
const nameOf = (id) => NAMES[id] ?? id;
const here = (...ids) => ({ present: ids });
const knowsOf = (memory, holder) => recallEvents(memory, holder, { nameOf }).map((e) => e.text);
const theft = (memory, options) => observe(memory,
  { type: "action", source: "npc", actorId: "grimm", targetIds: ["marta"], itemIds: ["i1"], parts: { full: "Гримм берёт кошель Марты." } },
  { deed: "take", names: ["Гримм", "Марта", "кошель"], ...options });
const say = (memory, who, words, options, mentions = []) => observe(memory,
  { type: "speech", source: "npc", actorId: who, parts: { full: `${NAMES[who]} говорит.`, words }, mentions, sound: { loudness: 3, kind: "voice" } }, options);

test("не был на месте — не знает: пришедший позже и ушедший раньше, шёпот, незамеченное действие", () => {
  const m = emptyMemory();
  theft(m, here("grimm", "agata"));
  say(m, "agata", "Тише.", { present: ["grimm", "agata", "zizi"], whisperTo: "grimm" });
  theft(m, { present: ["agata", "zizi"], unnoticed: true });
  say(m, "marta", "Где мой кошель?", here("marta", "zizi"));
  assert.deepEqual(knowsOf(m, "torn"), []);
  assert.deepEqual(knowsOf(m, "agata"), ["Гримм берёт кошель Марты.", "Агата говорит. «Тише.»"]);
  assert.deepEqual(knowsOf(m, "zizi"), ["Марта говорит. «Где мой кошель?»"]);
  assert.equal(knowsOf(m, "grimm").length, 3); // своё действие помнит, даже незамеченное
});

test("пас и атмосфера знаний не создают; legacy через observe не создаётся", () => {
  const m = emptyMemory();
  for (const type of ["pass", "atmosphere"]) {
    const { records } = observe(m, { type, source: "engine", parts: { full: "Тихо." } }, here("agata", "player"));
    assert.deepEqual(records, []);
    assert.throws(() => addKnowledge(m, { holderId: "agata", eventId: m.events.at(-1).id, originId: "agata", channels: ["saw"], certainty: "witnessed", hops: 0 }));
  }
  assert.throws(() => observe(m, { type: "legacy", parts: { full: "x" } }, here("agata")));
});

test("слова только в words; bare без имён, чисел и цитат, иначе null", () => {
  const m = emptyMemory();
  assert.throws(() => observe(m, { type: "speech", actorId: "agata", parts: { full: "Агата: «Вон!»", words: "«Вон!»" } }, here("agata")));
  assert.equal(theft(m, here("grimm")).event.parts.bare, "что-то берёт");
  assert.equal(safeBare("берёт кошелёк", { names: ["кошель"] }), null);
  assert.equal(safeBare("смотрит на Марту", { names: ["Марта"] }), null);
  assert.equal(safeBare("берёт 5 монет"), null);
  assert.equal(safeBare("говорит «уйди»"), null);
  assert.equal(safeBare("кричит вон отсюда", { words: "вон отсюда" }), null);
});

test("level по тому, что известно, и текст без цели и предмета у частичного свидетеля", () => {
  const m = emptyMemory();
  const { event } = theft(m, here("grimm"));
  const record = (knows, extra = {}) => ({ knows: { actor: false, action: false, target: false, item: false, words: false, ...knows }, certainty: "witnessed", level: "action", ...extra });
  assert.equal(levelOf(event, record({ actor: true, action: true, target: true, item: true }).knows), "full");
  assert.equal(levelOf(event, record({ actor: true, action: true, target: true }).knows), "action");
  assert.equal(levelOf(event, record({ actor: true }).knows), "something");
  assert.equal(levelOf(event, record({}).knows), "vague");
  const partial = [record({ action: true }), record({ actor: true, action: true, target: true }), record({ actor: true }), record({})].map((r) => describe(event, r, nameOf));
  assert.deepEqual(partial, ["кто-то что-то берёт", "Гримм что-то берёт", "Гримм: что-то происходит", "что-то происходит"]);
  for (const text of partial) assert.doesNotMatch(text, /Март|кошел/);
  const { event: quiet } = say(m, "agata", "Секрет.", here("agata"));
  assert.equal(describe(quiet, record({}), nameOf), "слышны голоса");
});

test("пересказ: только расслышавшие, только то, что рассказчик знал; достоверность не растёт", () => {
  const m = emptyMemory();
  const { event } = theft(m, here("grimm", "agata"));
  const first = say(m, "agata", "Гримм обокрал Марту.", here("agata", "zizi"), [event.id]);
  retell(m, first.event.id);
  retell(m, first.event.id); // повтор не создаёт записей
  const zizi = m.knowledge.filter((k) => k.holderId === "zizi" && k.eventId === event.id);
  assert.equal(zizi.length, 1);
  assert.deepEqual([zizi[0].originId, zizi[0].fromId, zizi[0].viaEventId, zizi[0].hops, zizi[0].certainty], ["agata", "agata", first.event.id, 1, "told"]);
  assert.equal(recallEvents(m, "zizi", { nameOf }).at(-1).text, "Со слов (Агата): Гримм берёт кошель Марты.");

  const second = say(m, "zizi", "Слыхали про кошель?", here("zizi", "torn", "agata"), [event.id]);
  retell(m, second.event.id);
  const torn = bestRecord(m.knowledge.filter((k) => k.holderId === "torn" && k.eventId === event.id));
  assert.deepEqual([torn.originId, torn.fromId, torn.hops, torn.certainty], ["agata", "zizi", 2, "told"]);
  assert.equal(m.knowledge.filter((k) => k.holderId === "agata" && k.eventId === event.id).length, 1); // своя история вернулась
  assert.equal(m.knowledge.filter((k) => k.holderId === "marta" && k.eventId === event.id).length, 0);
});

test("нельзя рассказать то, чего не знал к моменту разговора", () => {
  const m = emptyMemory();
  const { event } = theft(m, here("grimm"));
  const early = say(m, "agata", "Что-то не так.", here("agata", "zizi"), [event.id, "ev999"]);
  assert.deepEqual(early.event.mentions, []);
  const speech = addEvent(m, { type: "speech", actorId: "agata", parts: { full: "Агата говорит.", words: "…" }, mentions: [event.id] });
  addKnowledge(m, { holderId: "zizi", eventId: speech.id, originId: "zizi", channels: ["heard"], knows: { words: true }, certainty: "witnessed", hops: 0 });
  addKnowledge(m, { holderId: "agata", eventId: event.id, originId: "agata", channels: ["saw"], knows: { action: true }, certainty: "witnessed", hops: 0 });
  assert.deepEqual(retell(m, speech.id), []); // узнала уже после разговора
});

test("слух остаётся слухом, своё наблюдение главнее рассказа; утверждение без события — только сказанное", () => {
  const m = emptyMemory();
  const { event } = theft(m, here("grimm", "marta"));
  addKnowledge(m, { holderId: "zizi", eventId: event.id, originId: "кто-то", fromId: "torn", channels: ["told"], knows: { actor: true, action: true }, certainty: "rumor", hops: 3 });
  const talk = say(m, "zizi", "Говорят, Гримм что-то стянул.", here("zizi", "agata"), [event.id]);
  retell(m, talk.event.id);
  const agata = () => recallEvents(m, "agata", { nameOf }).find((e) => e.eventId === event.id);
  assert.deepEqual([agata().certainty, agata().text], ["rumor", "Слух (Зизи): Гримм что-то берёт"]);
  addKnowledge(m, { holderId: "agata", eventId: event.id, originId: "agata", channels: ["saw"], knows: { actor: true, action: true, target: true, item: true }, level: "full", certainty: "witnessed", hops: 0 });
  assert.deepEqual([agata().certainty, agata().text], ["witnessed", "Гримм берёт кошель Марты."]);
  const count = m.events.length;
  say(m, "torn", "Марта сама всё пропила.", here("torn", "agata"));
  assert.equal(m.events.length, count + 1);
});

test("выборка: важное и недавнее, по одной версии; журнал проходит проверку загрузки", () => {
  const m = emptyMemory();
  observe(m, { type: "action", actorId: "grimm", targetIds: ["agata"], parts: { full: "Гримм бьёт Агату." } }, { present: ["agata", "grimm"], hurt: ["agata"] });
  for (let i = 0; i < 12; i++) say(m, "zizi", `Болтовня ${i}.`, here("zizi", "agata"));
  const got = recallEvents(m, "agata", { recent: 3, long: 2, nameOf });
  assert.equal(got.length, 4);
  assert.equal(got[0].text, "Гримм бьёт Агату.");
  assert.deepEqual(normalizeMemory(JSON.parse(JSON.stringify(m))).problems, []);
});
