// Имитация LM Studio для тестов. Сценарий выбирается последней репликой игрока.
import http from "node:http";
import { roleOf, defaults } from "./fake-roles.mjs";

export const sse = (delta, extra = {}) => `data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`;
const call = (tool, args) => JSON.stringify({ type: "tool_call", tool, args });

export function createMock() {
  const log = { requests: [], aborted: 0 };
  const server = http.createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    log.requests.push(data);
    const users = data.messages.filter((m) => m.role === "user").map((m) => m.content);
    // Реплики без ответа склеиваются — сценарий берём из последней.
    const latest = users.at(-1) ?? "";
    const last = latest.includes('"tool_result"') ? latest : latest.split("\n\n").at(-1);
    const afterTool = last.includes('"tool_result"');

    // Конвейер 0.5: запрос с JSON-схемой. Задержка даёт увидеть индикатор этапа.
    if (data.response_format) {
      const schema = data.response_format.json_schema.schema;
      const role = roleOf(schema);
      const hit = role === "interpreter" && /манекен/i.test(last);
      const value = hit
        ? { ...defaults.interpreter(), summary: "Гильдан бьёт манекен.", target_id: "dummy", needs_check: true, harm: "medium" }
        : defaults[role]({ schema });
      await new Promise((r) => setTimeout(r, /долгий/.test(last) ? 4000 : 400));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) }, finish_reason: "stop" }], usage: { total_tokens: 120 } }));
    }
    if (last.includes("сценарий:ошибка")) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "model not loaded" } }));
    }
    if (!data.stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Ответ без потока." }, finish_reason: "stop" }] }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const finish = () => res.end(sse({}, { finish_reason: "stop" }) + "data: [DONE]\n\n");
    // Режем на куски по 7 байт — в том числе посреди UTF-8 и "\r\n".
    const send = async (text) => {
      const bytes = Buffer.from(text);
      for (let i = 0; i < bytes.length; i += 7) {
        res.write(bytes.subarray(i, i + 7));
        await new Promise((r) => setImmediate(r));
      }
    };
    const say = async (...pieces) => { for (const p of pieces) await send(sse({ content: p })); finish(); };

    if (afterTool && !last.includes("сценарий:вечный") && !users.some((u) => u.includes("сценарий:вечный"))) {
      return say("Дверь поддаётся с треском.");
    }
    if (users.some((u) => u.includes("сценарий:вечный"))) return say(call("roll_dice", { formula: "1d6" }));
    if (last.includes("сценарий:диалог")) {
      return say([
        "Агата **ставит кастрюлю** на стол и *сердито* вытирает руки полотенцем.",
        "", ':::npc name="Агата Крум" id="agata_krum"', "— Гильдан, ужин сам себя не приготовит!", "— И ~~не мешай~~ помоги:", "", "- лук", "- репа", ":::",
        "", ':::npc name="Зизи Шмыг" id="zizi_shmyg"', "— А я знаю кое-что _интересное_!", "> «Подслушано у бочки»", ":::",
        "", "Из угла подаёт голос незнакомец.", ':::npc name="Боб Бочка" id="bob_bochka"', '— <img src=x onerror="window.pwned=1"><script>window.pwned=1</script>', ":::",
        "", ':::npc name="Кто-то"', "— Разметка без ID и без закрытия."
      ].join("\n"));
    }
    if (last.includes("сценарий:дверь")) {
      return say("Гильдан пытается выбить дверь. Сделаем проверку силы.\n", ...call("roll_check", { actor: "Гильдан", characteristic: "Сила", modifier: "+3", dc: "15" }).match(/.{1,5}/g), "\nУспех!");
    }
    if (last.includes("сценарий:урон")) return say(`Ловушка!\n${call("apply_damage", { target: "Гильдан", amount: 5 })}`);
    if (last.includes("сценарий:пример")) return say(`Вот пример:\n\`\`\`json\n${call("apply_damage", { target: "Гильдан", amount: 5 })}\n\`\`\``);
    if (last.includes("сценарий:reasoning")) {
      await send(sse({ reasoning_content: "Думаю. " }) + sse({ reasoning: "Ещё думаю." }));
      return say("Готовый ответ.");
    }
    if (last.includes("сценарий:пустой")) return finish();
    if (last.includes("сценарий:формат")) { await send(`data: {"output_text":"<b>странный</b> ответ"}\n\n`); return res.end("data: [DONE]\n\n"); }
    if (last.includes("сценарий:обрыв")) { await send(sse({ content: "Начало фра" })); return setTimeout(() => res.destroy(), 30); }
    if (last.includes("сценарий:долгий")) {
      res.on("close", () => { if (!res.writableEnded) log.aborted++; });
      return void res.write(sse({ content: "Долгий рассказ начинается" }));
    }
    await send(`: ping\r\n\r\ndata: ${JSON.stringify({ choices: [{ delta: { content: "Обычный " } }] })}\r\n\r\n`);
    // Последний фрагмент без перевода строки в конце.
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "ответ: {\"a\": 1}" }, finish_reason: "stop" }] })}`);
  });
  return { server, log };
}

if (process.argv[1]?.endsWith("mock-lmstudio.mjs")) {
  createMock().server.listen(Number(process.env.MOCK_PORT) || 1234, "127.0.0.1", () => console.log("Mock LM Studio запущен"));
}
