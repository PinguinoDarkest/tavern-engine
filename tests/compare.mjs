// Сравнение 0.4.1 (один запрос) и 0.5 (конвейер) на настоящей модели в LM Studio.
// node tests/compare.mjs [id модели]  ->  compare-<модель>.md
import { readFile, writeFile } from "node:fs/promises";
import { createState } from "../public/js/game-state.js";
import { startTurn, attachMessage } from "../public/js/turns.js";
import { requestCompletion } from "../public/js/chat.js";
import { runTurn } from "../public/js/tool-handler.js";
import { runPipeline } from "../public/js/pipeline/pipeline.js";
import { checkNarration } from "../public/js/pipeline/verify.js";

const LM = process.env.LM_URL || "http://127.0.0.1:1234";
const canon = JSON.parse(await readFile(new URL("../public/data/npcs.json", import.meta.url), "utf8"));
const model = process.argv[2] || (await (await fetch(`${LM}/v1/models`)).json()).data[0]?.id;
if (!model) throw new Error("В LM Studio не загружена модель");

const SCENARIOS = [
  ["Действие без броска", ["Подхожу к очагу и грею руки."]],
  ["Проверка и урон", ["Бью манекен кулаком."]],
  ["Диалог с одним NPC", ["— Агата, что сегодня на завтрак?"]],
  ["Несколько NPC", ["— Доброе утро всем! Что нового?"]],
  ["Незаметное действие", ["Тихо, пока никто не смотрит, заглядываю под стойку."]],
  ["Намерение и вопрос", ["Хочу ударить манекен.", "Свободен ли стол у окна?"]],
  ["Замечание мастеру", ["Дм, манекен неодушевлённый, не оживляй его."]]
];

const call = (extra) => requestCompletion({ ...extra, stream: false, fetchImpl: (_, options) => fetch(`${LM}/v1/chat/completions`, options) });

async function run(mode, inputs) {
  const state = createState();
  const out = { text: [], ms: 0, tokens: 0, requests: 0, flags: [] };
  for (const input of inputs) {
    const turn = startTurn(state);
    const user = { id: `u${state.messages.length}`, role: "user", content: input, blocks: [] };
    const item = { id: `a${state.messages.length}`, role: "assistant", content: "", blocks: [] };
    attachMessage(turn, user); state.messages.push(user);
    attachMessage(turn, item); state.messages.push(item);
    const request = async (extra) => {
      out.requests++;
      const reply = await call(extra);
      out.tokens += reply.usage?.total_tokens ?? 0;
      return reply;
    };
    const started = Date.now();
    try {
      if (mode === "0.5") await runPipeline({ state, item, turn, canon, request: (c) => request({ ...c, model: c.model || model }) });
      else await runTurn({ state, item, turn, request: (messages) => request({ messages, model, temperature: state.temperature, maxTokens: state.maxTokens }) });
    } catch (error) { out.flags.push(`ошибка: ${error.message}`); }
    out.ms += Date.now() - started;
    const narration = item.blocks.filter((b) => b.type === "narration").map((b) => b.content).join("\n");
    out.flags.push(...checkNarration([{ id: "x" }], new Map([["x", narration]])).map((p) => p.issue), ...(item.notices ?? []));
    out.text.push(`> ${input}`, ...item.blocks.map((b) => (b.type === "npc_dialogue" ? `**${b.name}:** ${b.content}` : b.type === "tool_result" ? `\`${b.content}\`` : b.content)));
    if (mode === "0.5") out.text.push(`<details><summary>Этапы</summary>\n\n\`\`\`json\n${JSON.stringify(item.stages?.map(({ request: _, ...s }) => s), null, 1)}\n\`\`\`\n</details>`);
  }
  return out;
}

const report = [`# Сравнение 0.4.1 и 0.5 — ${model}`, "", "Пометки ставит программа и видит не всё: качество отыгрыша и логику оцените сами.", ""];
const table = ["| Сценарий | Режим | Запросов | Секунд | Токенов | Пометки |", "|---|---|---|---|---|---|"];
const bodies = [];
for (const [title, inputs] of SCENARIOS) {
  for (const mode of ["0.4.1", "0.5"]) {
    console.log(`${title} — ${mode}…`);
    const r = await run(mode, inputs);
    table.push(`| ${title} | ${mode} | ${r.requests} | ${(r.ms / 1000).toFixed(1)} | ${r.tokens || "—"} | ${[...new Set(r.flags)].join("; ").replace(/\|/g, "/") || "—"} |`);
    bodies.push(`## ${title} — ${mode}`, "", r.text.join("\n\n"), "");
  }
}
const file = `compare-${model.replace(/[^\w.-]+/g, "_")}.md`;
await writeFile(file, [...report, ...table, "", ...bodies].join("\n"));
console.log(`Готово: ${file}`);
