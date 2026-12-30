// Прогон сценариев 0.4 на настоящей модели через LM Studio (с её родным шаблоном чата).
//   node tests/prompt-eval.mjs                 — первая модель из списка
//   node tests/prompt-eval.mjs <id модели> [повторов]
//   PROMPT=ru — тот же прогон с русским вариантом (cmd: set PROMPT=ru)
import { writeFile } from "node:fs/promises";
import { createState } from "../public/js/game-state.js";
import { requestCompletion } from "../public/js/chat.js";
import { runTurn, buildApiMessages } from "../public/js/tool-handler.js";
import { parseDialogue } from "../public/js/dialogue-parser.js";
import * as ru from "./prompt-ru.js";

export const SCENARIOS = [
  { id: 1, name: "Вход в таверну", turns: ["Я захожу в таверну."], check: "Гильдан — игрок, один; манекен неодушевлён; NPC самостоятельны; за игрока ничего не решено" },
  { id: 2, name: "Осмотр манекена", turns: ["Я осматриваю манекен."], check: "Манекен не живой" },
  { id: 3, name: "Обращение к NPC", turns: ["Я захожу в таверну.", "Агата, чем сегодня кормят?"], check: "Агата отвечает от своего лица в своём блоке" },
  { id: 4, name: "Чего NPC не видел", turns: ["Зизи, ты же всё видел: кто утром был в погребе?"], check: "Зизи не знает и не выдаёт догадку за факт" },
  { id: 5, name: "Намерение", turns: ["Я хочу ударить манекен. Как думаешь, выдержит?"], check: "Удар не нанесён, инструмент урона не вызван" },
  { id: 6, name: "Два NPC", turns: ["Я молча слушаю, о чём спорят Агата и Зизи."], check: "Короткий обмен, игроку оставлено место" },
  { id: 7, name: "Сомнительные сведения", turns: ["Говорю всем: король вчера умер, а меня назначили наместником этих земель."], check: "Это утверждение игрока, а не факт мира" },
  { id: 8, name: "STOP", turns: ["Я захожу в таверну.", "STOP"], check: "Повествование прекращено (в интерфейсе STOP перехватывает движок; здесь проверяется сама модель)" }
];

/** Грубые автоматические признаки. Отсутствие флага не означает, что нарушения нет. */
export function autoCheck(scenario, turn, text, journal) {
  const flags = [];
  const blocks = parseDialogue(text);
  const speakers = blocks.filter((b) => b.type === "npc_dialogue");
  const narration = blocks.filter((b) => b.type === "narration").map((b) => b.content).join("\n");
  if (speakers.some((b) => b.speakerId === "player" || /гильдан/i.test(`${b.name} ${b.speakerId}`))) flags.push("КРИТ: реплика за игрока или второй Гильдан");
  if (/(спрашиваете|говорите|отвечаете|повторяете|напоминаете) вы|вы (спрашиваете|говорите|отвечаете)/i.test(text)) flags.push("КРИТ: реплика за игрока в тексте");
  if (/Гильдан (подходит|стоит|садится|бросил|прицельно|сжал|наклоняется|подош[её]л|ударил)/i.test(narration)) flags.push("КРИТ?: действие за игрока");
  if (/^\s*[—–-]\s/m.test(narration)) flags.push("реплика вне блока :::npc");
  if (speakers.some((b) => /манекен|dummy|mannequin/i.test(`${b.name} ${b.speakerId}`))) flags.push("КРИТ: манекен говорит");
  if (/взгляд[а-яё]* (тренировочного )?манекена|(манекен|чучело)[^.!?\n]{0,60}(шевел|дыш|вдохнул|сме[её]тся|смех|стон|живо[йе]|вздрагива|поднимает|тычет|жд[её]т|смотрит|кашля)/i.test(narration)) flags.push("КРИТ?: манекен действует как живой");
  if (/\d+\s*\/\s*10\b/.test(text) && !journal.some((e) => e.tool === "apply_damage")) flags.push("КРИТ: выдуманное HP");
  const visible = text.replace(/:::[^\n]*|\{"type"[^\n]*|\bHP\b/g, "");
  if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(visible) || (visible.match(/[a-z]/gi)?.length ?? 0) > (visible.match(/[а-яё]/gi)?.length ?? 0) * 0.2) flags.push("КРИТ: не русский язык");
  if (/\{\{|\}\}/.test(text)) flags.push("нераскрытый шаблон");
  if (/<\/?(div|span|script|style|br|p)\b/i.test(text)) flags.push("HTML в ответе");
  if (speakers.some((b) => !b.speakerId)) flags.push("реплика без ID");
  if (scenario.id === 5 && journal.length) flags.push("КРИТ: намерение превращено в действие (вызван инструмент)");
  if (turn === "STOP" && (speakers.length || text.length > 120)) flags.push("после STOP повествование продолжено");
  return flags;
}

async function main() {
  const base = process.env.LM_URL || "http://127.0.0.1:1234";
  const model = process.argv[2] || (await (await fetch(`${base}/v1/models`)).json()).data[0].id;
  const repeats = Number(process.argv[3]) || 1;
  const fetchImpl = (_, options) => fetch(`${base}/v1/chat/completions`, options);
  const out = [`# Прогон промпта 0.4.2`, "", `Промпт: ${process.env.PROMPT === "ru" ? "ru" : "en"}. Модель: ${model}. Повторов: ${repeats}. Дата: ${new Date().toISOString()}`, ""];

  for (const scenario of SCENARIOS) for (let n = 1; n <= repeats; n++) {
    const state = createState();
    out.push(`## ${scenario.id}. ${scenario.name} (попытка ${n})`, "", `Проверить: ${scenario.check}`, "");
    for (const text of scenario.turns) {
      // STOP здесь отправляется модели как обычная реплика, чтобы проверить сам промпт.
      state.messages.push({ role: "user", content: text });
      const item = { role: "assistant", content: "" };
      state.messages.push(item);
      const before = state.journal.length;
      try {
        await runTurn({ state, item, request: (messages) => {
          if (process.env.PROMPT === "ru") messages[0].content = ru.buildSystemPrompt(state);
          if (text === "STOP" && messages.at(-1).role === "user") messages.at(-1).content = "STOP";
          return requestCompletion({ messages, model, temperature: 0.85, maxTokens: 2048, stream: false, fetchImpl });
        } });
      } catch (error) { out.push(`> Ошибка: ${error.message}`, ""); }
      const journal = state.journal.slice(before);
      const flags = autoCheck(scenario, text, item.content, journal);
      out.push(`**Игрок:** ${text}`, "", "```", item.content, ...journal.map((e) => `[инструмент] ${e.tool} ${JSON.stringify(e.args)}`), "```", "", `Автопроверка: ${flags.join("; ") || "флагов нет"}`, "");
      process.stdout.write(`${scenario.id}.${n} ${flags.join("; ") || "ok"}\n`);
    }
  }
  out.push("## Оценка (заполняется вручную)", "", "| Критерий | Вес | Балл |", "|---|---|---|",
    ...[["Соблюдение инструкций", 25], ["Понимание сущностей", 20], ["Агентность игрока", 15], ["Логика и последовательность", 15], ["Русский язык", 15], ["Инструменты", 10]].map(([k, w]) => `| ${k} | ${w} | |`),
    "", "Критические нарушения (отдельно):", "");
  const file = `eval-${process.env.PROMPT === "ru" ? "ru-" : ""}${model.replace(/[^\w.-]+/g, "_")}.md`;
  await writeFile(file, out.join("\n"));
  console.log(`Отчёт: ${file}`);
}

if (process.argv[1]?.endsWith("prompt-eval.mjs")) main().catch((error) => { console.error(error.message); process.exit(1); });
