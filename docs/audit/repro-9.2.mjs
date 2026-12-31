// Воспроизведение дефектов аудита 9.2.1 на имитации модели.
// Запуск: node docs/audit/repro-9.2.mjs
// "ПОДТВЕРЖДЕНО" означает, что нежелательное поведение есть в текущем коде.
import { readFile } from "node:fs/promises";
import { createState } from "../../public/js/game-state.js";
import { startTurn, attachMessage } from "../../public/js/turns.js";
import { runPipeline } from "../../public/js/pipeline/pipeline.js";
import { npcState, presentNpcs } from "../../public/js/pipeline/world.js";
import { runTurn } from "../../public/js/tool-handler.js";
import { roleOf, defaults } from "../../tests/fake-roles.mjs";

const canon = JSON.parse(await readFile(new URL("../../public/data/npcs.json", import.meta.url), "utf8"));
const AGATA = "agata_krum", ZIZI = "zizi_shmyg";

async function play(state, text, overrides = {}) {
  const turn = startTurn(state);
  const n = state.messages.length;
  const user = { id: `u${n}`, role: "user", content: text, blocks: [] };
  const item = { id: `a${n}`, role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); state.messages.push(user);
  attachMessage(turn, item); state.messages.push(item);
  const calls = [];
  let error;
  try {
    await runPipeline({ state, item, turn, canon, request: async (call) => {
      const role = roleOf(call.schema);
      calls.push({ role, user: call.messages[1].content });
      return { content: JSON.stringify((overrides[role] ?? defaults[role])(call)) };
    } });
  } catch (e) { error = e; }
  return { item, turn, calls, error };
}
const fresh = (cfg = {}) => {
  const state = createState();
  Object.assign(state.pipeline, { chronicler: false, background: false, master: false }, cfg);
  return state;
};
const actor = (map) => (call) => {
  const name = call.messages[1].content.match(/## Твоя карточка\n([^\n]*)/)?.[1] ?? "";
  const key = name.includes("Агата") ? AGATA : name.includes("Зизи") ? ZIZI : "other";
  return { ...defaults.actor(), ...(map[key] ?? {}) };
};
const speech = (target = "none", extra = {}) => () => ({ ...defaults.interpreter(), kind: "speech", target_id: target, ...extra });
const both = () => ({ reactions: [{ npc_id: AGATA, order: 1, task: "" }, { npc_id: ZIZI, order: 2, task: "" }] });
const memory = (state, id) => npcState(state, id).memories.join(" | ");
const report = (id, title, bad, detail = "") => console.log(`${bad ? "ПОДТВЕРЖДЕНО" : "не воспроизвелось"}  ${id}  ${title}${detail ? `\n    ${detail}` : ""}`);

{ // D1
  const s = fresh();
  await play(s, "Всем привет.", { interpreter: speech(), director: both,
    actor: actor({ [AGATA]: { action: "Уходит на кухню.", speech: "", leaves_room: true }, [ZIZI]: { speech: "КЛАД_ПОД_ПОЛОМ" } }) });
  report("D1", "ушедший по своей воле NPC помнит сказанное после ухода", memory(s, AGATA).includes("КЛАД_ПОД_ПОЛОМ"));
}
{ // D2
  const s = fresh({ master: true });
  await play(s, "Всем привет.", { interpreter: speech(), master: () => ({ ...defaults.master(), leave: [{ npc_id: AGATA, how: "Агата уходит." }] }),
    actor: actor({ [ZIZI]: { speech: "КЛАД_ПОД_ПОЛОМ" } }) });
  report("D2", "уведённый мастером NPC помнит реплики, прозвучавшие без него", memory(s, AGATA).includes("КЛАД_ПОД_ПОЛОМ"));
}
{ // D3
  const s = fresh({ master: true });
  const r = await play(s, "Что-то тихо.", { master: () => ({ ...defaults.master(), enter: [{ npc_id: "leya", how: "Входит Лея." }] }),
    actor: actor({ other: { speech: "МОЯ_РЕПЛИКА" } }) });
  report("D3", "вошедший за этот ход NPC не помнит то, что сам сказал и услышал",
    presentNpcs(s).some((c) => c.id === "leya") && !memory(s, "leya").includes("МОЯ_РЕПЛИКА") && !r.item.presentIds.includes("leya"),
    `память Леи: ${memory(s, "leya")}`);
}
{ // D4
  const s = fresh();
  const r = await play(s, "Шепчу Агате: встретимся ночью.", { interpreter: speech(AGATA, { hidden: true }) });
  report("D4", "шёпот конкретному NPC не слышит никто, включая адресата",
    !r.calls.some((c) => c.role === "actor") && !memory(s, AGATA).includes("ночью"));
}
{ // D5
  const s = fresh();
  await play(s, "Мастер, что скрывает Агата?", { interpreter: () => ({ ...defaults.interpreter(), kind: "question" }), answer: () => ({ answer: "ТАЙНА_МАСТЕРА" }) });
  const r = await play(s, "Зизи, налей.", { interpreter: speech(ZIZI) });
  report("D5", "ответ мастера вне игры попадает NPC в «Недавно при тебе»", r.calls.some((c) => c.role === "actor" && c.user.includes("ТАЙНА_МАСТЕРА")));
}
{ // D6
  const s = fresh({ master: true });
  const time = s.game.timeMinutes;
  const turn = startTurn(s);
  const user = { id: "u", role: "user", content: "Ну?", blocks: [] }, item = { id: "a", role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); s.messages.push(user); attachMessage(turn, item); s.messages.push(item);
  try {
    await runPipeline({ state: s, item, turn, canon, request: async (call) => {
      const role = roleOf(call.schema);
      if (role === "narrator") throw new Error("провайдер 500");
      const make = role === "master" ? () => ({ ...defaults.master(), plot: "НОВЫЙ_СЮЖЕТ", event: "Гремит гром.", leave: [{ npc_id: AGATA, how: "Агата уходит." }] }) : defaults[role];
      return { content: JSON.stringify(make(call)) };
    } });
  } catch { /* ожидаемо */ }
  report("D6", "после ошибки на позднем этапе мир остаётся изменённым наполовину",
    turn.status === "error" && s.plot === "НОВЫЙ_СЮЖЕТ" && !npcState(s, AGATA).present,
    `статус=${turn.status}, сюжет изменён=${s.plot === "НОВЫЙ_СЮЖЕТ"}, Агата ушла=${!npcState(s, AGATA).present}, время сдвинуто=${s.game.timeMinutes !== time}, память Зизи пуста=${!memory(s, ZIZI)}`);
}
{ // D7
  const s = fresh({ background: true });
  const r = await play(s, "Агата, привет.", { interpreter: speech(AGATA), background: () => { throw new Error("провайдер 500"); } });
  report("D7", "сбой провайдера на необязательной роли (фон) проваливает весь ход", r.turn.status === "error", `статус=${r.turn.status}`);
}
{ // D8
  const s = fresh({ master: true });
  await play(s, "Ну?", { master: () => ({ ...defaults.master(), leave: [{ npc_id: AGATA, how: "Агата уходит." }], enter: [{ npc_id: "leya", how: "Входит Лея." }] }) });
  report("D8", "входы и выходы в конвейере не пишутся в журнал", !s.journal.some((j) => /npc_(enter|leave)/.test(j.tool)));
}
{ // D9
  const s = fresh();
  npcState(s, ZIZI).present = false;
  const r = await play(s, "Молча смотрю в окно.");
  report("D9", "неадресованному NPC не разрешено промолчать", r.calls.some((c) => c.role === "actor" && !c.user.includes("Реагировать не обязательно")));
}
{ // D10
  const s = fresh();
  const r = await play(s, "Всем привет.", { interpreter: speech(), director: both });
  const item = r.item;
  report("D10", "в журнале ходов нет глубины цепочки и инициатора вызова", !item.stages.some((st) => "depth" in st || "by" in st));
}
{ // D11
  const s = createState();
  s.pipeline.enabled = false;
  const turn = startTurn(s);
  const user = { id: "u", role: "user", content: "Агата, я авантюрист.", blocks: [] }, item = { id: "a", role: "assistant", content: "", blocks: [] };
  attachMessage(turn, user); s.messages.push(user); attachMessage(turn, item); s.messages.push(item);
  await runTurn({ state: s, item, turn, request: async () => ({ content: "Агата кивает.", reasoning: "" }) });
  report("D11", "моно-режим не ведёт память NPC и не даёт материала летописцу", !memory(s, AGATA) && !item.record && !item.presentIds);
}
