// Этап 9.7а1: контракты журнала, слияние знаний, перенос старой памяти и очистка.
import test from "node:test";
import assert from "node:assert/strict";
import { createState, normalizeState } from "../public/js/game-state.js";
import { emptyMemory, addEvent, addKnowledge, normalizeMemory, migrateLegacy, prune, protectedRecords } from "../public/js/pipeline/knowledge.js";

const copy = (v) => JSON.parse(JSON.stringify(v));
const event = (memory, extra = {}) => addEvent(memory, { type: "action", source: "npc", parts: { full: "Гримм берёт кошель." }, ...extra });
const own = (memory, holderId, e, extra = {}) => addKnowledge(memory, { holderId, eventId: e.id, originId: holderId, channels: ["saw"], knows: { actor: true, action: true }, level: "action", certainty: "witnessed", hops: 0, ...extra });
const told = (memory, holderId, e, extra = {}) => addKnowledge(memory, { holderId, eventId: e.id, originId: "agata", fromId: "agata", channels: ["told"], knows: { actor: true }, certainty: "told", hops: 1, ...extra });

const oldSave = () => {
  const state = createState();
  delete state.memory;
  state.npcs.agata_krum = {
    present: true, memories: ["Игрок вошёл.", "Посетители гремят кружками.", "Посетители гремят кружками.", "Игрок нагрубил."],
    longTerm: [{ text: "Давний долг.", time: 5, weight: 4 }, { text: "Игрок нагрубил.", time: 90, weight: 3, turnId: "t1" }]
  };
  return copy(state);
};

test("новое сохранение: пустой корректный state.memory", () => {
  assert.deepEqual(createState().memory, emptyMemory());
  assert.deepEqual(normalizeState(copy(createState())).memory, emptyMemory());
});

test("старое сохранение переносится без потерь, старая память не трогается; повтор не даёт дублей", () => {
  const state = normalizeState(oldSave());
  assert.deepEqual(state.memory, emptyMemory()); // при загрузке а1 ничего не переносит сама
  const before = copy(state.npcs);
  const { added, problems } = migrateLegacy(state);
  assert.deepEqual(problems, []);
  assert.equal(added, 5);
  assert.deepEqual(state.npcs, before);
  const texts = state.memory.knowledge.filter((k) => k.holderId === "agata_krum")
    .sort((a, b) => a.learnedSeq - b.learnedSeq).map((k) => state.memory.events.find((e) => e.id === k.eventId).parts.full);
  assert.deepEqual(texts, ["Давний долг.", ...before.agata_krum.memories]);
  assert.equal(state.memory.knowledge.at(-1).weight, 3);
  const once = copy(state.memory);
  assert.equal(migrateLegacy(state).added, 0);
  assert.deepEqual(state.memory, once);
  const reloaded = normalizeState(copy(state));
  assert.equal(migrateLegacy(reloaded).added, 0);
  assert.deepEqual(reloaded.memory, once);
  assert.deepEqual(normalizeState(copy(reloaded)).memory, once);
});

test("повреждённый источник: ничего не переносится, migrated не ставится, после исправления перенос проходит", () => {
  const damaged = [
    { memories: ["цело", 7] }, { memories: ["цело", "  "] }, { memories: "строка" }, { memories: ["цело"], longTerm: [null] },
    { longTerm: { text: "не список" } }, { memories: ["я".repeat(700)] }, null
  ];
  for (const npc of damaged) {
    const state = createState();
    const journal = copy(state.memory);
    state.npcs = { ok: { memories: ["Исправный сосед."] }, a: npc };
    const source = copy(state.npcs);
    const result = migrateLegacy(state);
    assert.equal(result.added, 0);
    assert.ok(result.problems.length, JSON.stringify(npc));
    assert.equal(state.memory.migrated, false);
    assert.deepEqual(state.memory, journal);
    assert.deepEqual(state.npcs, source);
    state.npcs.a = { memories: ["цело"] };
    assert.equal(migrateLegacy(state).added, 2);
    assert.equal(state.memory.migrated, true);
  }
});

test("неудачный перенос не трогает уже имеющиеся записи журнала", () => {
  const state = createState();
  own(state.memory, "a", event(state.memory));
  const journal = copy(state.memory);
  state.npcs = { a: { memories: [1] } };
  migrateLegacy(state);
  assert.deepEqual(state.memory, journal);
});

test("укороченная при сохранении долгая запись не превращается в дубль", () => {
  const long = `${"я".repeat(600)}…`;
  const state = createState();
  state.npcs = { agata_krum: { present: true, memories: [long], longTerm: [{ text: long, time: 1, weight: 3 }] } };
  const loaded = normalizeState(copy(state));
  assert.equal(migrateLegacy(loaded).added, 1);
  assert.equal(loaded.memory.events[0].parts.full, long);
  assert.equal(loaded.memory.knowledge[0].weight, 3);
});

test("повреждённые записи и ссылки не роняют загрузку и видны в диагностике", () => {
  const memory = emptyMemory();
  const e = event(memory);
  own(memory, "a", e);
  const saved = copy(memory);
  saved.events.push(null, { id: "x", type: "нет" }, { ...saved.events[0] }, { id: "ev9", seq: 9, type: "speech", parts: { full: "Речь." }, causedBy: ["ev404"], mentions: ["ev404", e.id], replyTo: "ev404" });
  saved.knowledge.push(5, { ...saved.knowledge[0], eventId: "ev404" }, { ...saved.knowledge[0], holderId: "b" }, { ...saved.knowledge[0] });
  const first = normalizeMemory(saved);
  assert.equal(first.memory.events.length, 2);
  assert.equal(first.memory.knowledge.length, 1);
  assert.deepEqual(first.memory.events[1].mentions, [e.id]);
  assert.equal(first.memory.events[1].replyTo, null);
  assert.ok(first.problems.length >= 9);
  assert.ok(first.memory.rejected.length);
  const second = normalizeMemory(copy(first.memory));
  assert.deepEqual(second.memory, first.memory); // повторная загрузка ничего не меняет
  assert.deepEqual(second.problems, []);
  for (const broken of [null, 3, "x", [], { events: {}, knowledge: 1 }]) assert.doesNotThrow(() => normalizeMemory(broken));
});

test("один первоисточник — одна запись: короткий путь сохраняется, при равенстве первый, достоверность не растёт", () => {
  const memory = emptyMemory();
  const e = event(memory);
  const talk = (who) => event(memory, { type: "speech", parts: { full: `${who} рассказывает.` } }).id;
  const [v1, v2, v3, v4] = ["Б", "В", "Г", "Д"].map(talk);
  told(memory, "x", e, { fromId: "b", viaEventId: v1, hops: 2, certainty: "rumor" });
  const same = told(memory, "x", e, { fromId: "c", viaEventId: v2, hops: 2, certainty: "told", knows: { item: true } });
  assert.deepEqual([same.fromId, same.viaEventId, same.hops, same.certainty], ["b", v1, 2, "rumor"]);
  assert.ok(same.knows.item && same.knows.actor);
  told(memory, "x", e, { fromId: "d", viaEventId: v3, hops: 3 });
  assert.equal(same.fromId, "b");
  told(memory, "x", e, { fromId: "agata", viaEventId: v4, hops: 1 });
  assert.deepEqual([same.fromId, same.viaEventId, same.hops, same.certainty], ["agata", v4, 1, "rumor"]);
  assert.equal(memory.knowledge.length, 1);
});

test("своё восприятие объединяет каналы и не смешивается с рассказом", () => {
  const memory = emptyMemory();
  const e = event(memory);
  const rumor = told(memory, "x", e, { certainty: "rumor" });
  own(memory, "x", e);
  const mine = own(memory, "x", e, { channels: ["heard"], knows: { words: true } });
  assert.deepEqual(mine.channels, ["saw", "heard"]);
  assert.equal(memory.knowledge.length, 2);
  assert.equal(rumor.certainty, "rumor");
  assert.throws(() => own(memory, "x", e, { certainty: "told" }));
  assert.throws(() => told(memory, "agata", e)); // своя история вернулась
  assert.throws(() => told(memory, "y", e, { certainty: "witnessed" }));
});

test("сказанное не становится фактом: разговор и то, о чём говорят, — разные события", () => {
  const memory = emptyMemory();
  const claim = event(memory, { type: "speech", actorId: "grimm", parts: { full: "Гримм говорит, что Марта украла кошель.", words: "Марта украла кошель." } });
  own(memory, "x", claim, { channels: ["heard"] });
  assert.equal(memory.events.length, 1);
  assert.deepEqual(memory.knowledge.map((k) => k.eventId), [claim.id]);
  assert.deepEqual(claim.mentions, []);
});

test("пас никому не раздаётся, legacy не пересказывается", () => {
  const memory = emptyMemory();
  const pass = event(memory, { type: "pass", parts: { full: "Пас." } });
  assert.throws(() => own(memory, "x", pass));
  const old = event(memory, { type: "legacy", parts: { full: "Старое." } });
  assert.throws(() => told(memory, "x", old));
});

test("legacy: только канал legacy и только владелец, и при записи, и при загрузке", () => {
  const memory = emptyMemory();
  const old = event(memory, { type: "legacy", parts: { full: "Старое." } });
  for (const channels of [["legacy", "saw"], ["saw", "legacy"], ["legacy", "чужой"], ["saw"], ["told"]]) {
    assert.throws(() => own(memory, "a", old, { channels }), JSON.stringify(channels));
  }
  own(memory, "a", old, { channels: ["legacy"] });
  assert.throws(() => own(memory, "b", old, { channels: ["legacy"] }));
  const ordinary = event(memory);
  assert.throws(() => own(memory, "a", ordinary, { channels: ["saw", "legacy"] }));
  const saved = copy(memory);
  saved.knowledge.push({ ...saved.knowledge[0], channels: ["legacy", "saw"] }, { ...saved.knowledge[0], holderId: "b", originId: "b" });
  const loaded = normalizeMemory(saved);
  assert.equal(loaded.memory.knowledge.length, 1);
  assert.equal(loaded.problems.length, 2);
});

test("переполнение: защищённое событие остаётся, ссылки на удалённые очищаются", () => {
  const memory = emptyMemory();
  const first = event(memory, { parts: { full: "Важное." } });
  own(memory, "a", first, { weight: 5 });
  own(memory, "b", first, { weight: 1 });
  const gossip = event(memory, { type: "speech", parts: { full: "Разговор." } });
  const subject = event(memory);
  const heard = told(memory, "a", subject, { viaEventId: gossip.id, weight: 5 });
  const ref = event(memory, { causedBy: [gossip.id], mentions: [gossip.id], replyTo: gossip.id });
  own(memory, "a", ref);
  for (let i = 0; i < 40; i++) {
    const e = event(memory);
    own(memory, "a", e);
    own(memory, "b", e);
  }
  const recentRef = own(memory, "a", ref);
  assert.equal(heard.viaEventId, gossip.id);
  assert.ok(recentRef);
  const guarded = [...protectedRecords(memory)].map((r) => r.eventId);
  const { removed, over } = prune(memory, { limit: 5 });
  const left = new Set(memory.events.map((e) => e.id));
  assert.ok(removed > 0);
  assert.equal(over, memory.events.length - 5); // мягкий лимит
  assert.ok(left.has(first.id));
  assert.ok(!left.has(gossip.id) && left.has(subject.id));
  assert.equal(heard.viaEventId, null);
  assert.deepEqual([heard.originId, heard.fromId, heard.hops], ["agata", "agata", 1]); // происхождение остаётся
  assert.ok(guarded.every((id) => left.has(id)));
  assert.ok(memory.knowledge.every((k) => left.has(k.eventId) && (!k.viaEventId || left.has(k.viaEventId))));
  assert.ok(memory.events.every((e) => [...e.causedBy, ...e.mentions, e.replyTo].every((id) => !id || left.has(id))));
  assert.equal(memory.knowledge.filter((k) => k.eventId === first.id).length, 2); // и неважная запись другого цела
  assert.deepEqual(normalizeMemory(copy(memory)).problems, []);
});
