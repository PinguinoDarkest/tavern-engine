// Авторасчёт токенов: по размеру контекста модели задаются максимумы ответа каждой роли.
// Остальной контекст остаётся запросу. Ролям с /think даётся вдвое больше: рассуждения тоже тратят токены.

const SHARES = { // доля контекста, нижняя и верхняя граница
  interpreter: [0.035, 384, 800], master: [0.065, 640, 1600], director: [0.045, 448, 1200], actor: [0.05, 512, 1200],
  background: [0.06, 512, 1400], narrator: [0.1, 768, 3072], verifier: [0.04, 384, 1000], chronicler: [0.07, 640, 2000]
};
export const CONTEXT = { min: 4096, max: 1_000_000 };

const step = (n) => Math.round(n / 64) * 64;

export function distributeTokens(state, context) {
  const size = Math.max(CONTEXT.min, Math.min(CONTEXT.max, Math.round(Number(context)) || 0));
  state.pipeline.context = size;
  for (const [name, [share, low, high]] of Object.entries(SHARES)) {
    const role = state.pipeline.roles[name];
    if (!role || role.manual) continue;
    const base = Math.max(low, Math.min(high, size * share));
    role.maxTokens = step(Math.min(size / 4, base * (role.think ? 2 : 1)));
  }
  state.maxTokens = step(Math.max(768, Math.min(4096, size * 0.125)));
  return size;
}

/** Что не так с ручными лимитами: ответ роли не должен занимать больше половины контекста. */
export function budgetWarnings(state) {
  const { context, roles } = state.pipeline;
  if (!context) return [];
  return Object.entries(roles).filter(([, r]) => r.maxTokens > context / 2).map(([name]) => name);
}

/** Грубая оценка для русского текста: около двух с половиной символов на токен. */
export const estimateTokens = (text) => Math.ceil(String(text ?? "").length / 2.5);

/** Моно-режим шлёт всю историю: самые старые реплики отбрасываются, чтобы запрос влез в контекст. */
export function fitHistory(messages, context, reply) {
  if (!context) return messages;
  const [system, ...rest] = messages;
  let room = context - reply - estimateTokens(system?.content) - 200;
  let from = rest.length;
  while (from > 0 && (room -= estimateTokens(rest[from - 1].content) + 4) >= 0) from--;
  from = Math.min(from, Math.max(0, rest.length - 1)); // последняя реплика уходит всегда
  while (from < rest.length - 1 && rest[from].role !== "user") from++;
  return [system, ...rest.slice(from)];
}
