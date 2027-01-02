// Игровое разрешение: всё считает движок через те же инструменты, что и раньше.

import { executeTool, summarize } from "../tool-handler.js";
import { DIFFICULTY } from "./schemas.js";
import { ensureEntity } from "./world.js";
import { checkContext, defenseOf, weaponOf, reduceDamage } from "../world/rules.js";

export const OUTCOMES = {
  crit_failure: "критический провал", failure: "провал", partial: "частичный успех",
  success: "успех", crit_success: "критический успех"
};
export const succeeded = (outcome) => ["partial", "success", "crit_success"].includes(outcome);
const DAMAGE_DIE = { light: 4, medium: 6, heavy: 10 };

/** Натуральные 20 и 1 решают всё; «частичный успех» — не хватило 1–2 до сложности. */
export function outcomeOf({ die, total, dc }) {
  if (die === 20) return "crit_success";
  if (die === 1) return "crit_failure";
  if (total >= dc) return "success";
  return total >= dc - 2 ? "partial" : "failure";
}

/**
 * Проверка и урон одного действия.
 * spec: { actor, who, needsCheck, auto, characteristic, difficulty, harm, target }
 * who — "player" или id NPC: по нему берутся характеристики, снаряжение и состояния.
 */
export function resolveAction(state, spec, options = {}) {
  const lines = [];
  const facts = [];
  const run = (tool, args) => {
    const result = executeTool(state, { tool, args }, { ...options, source: "движок" });
    lines.push({ type: "tool_result", tool, content: summarize(result), ok: result.ok });
    return result;
  };
  const enabled = state.toolSettings.enabled;
  let outcome = spec.needsCheck ? null : spec.auto === "failure" ? "failure" : "success";

  if (spec.needsCheck && enabled) {
    const context = spec.who ? checkContext(state, spec.who, spec.characteristic) : { modifier: 0, parts: [], mode: "normal" };
    const check = run("roll_check", {
      actor: spec.actor, characteristic: spec.characteristic, modifier: (spec.modifier ?? 0) + context.modifier, mode: context.mode,
      dc: DIFFICULTY[spec.difficulty] ?? 12
    });
    if (check.ok) {
      outcome = outcomeOf(check.result);
      // подпись в журнале совпадает с исходом, включая 1/20 и «почти получилось»
      lines.at(-1).content = lines.at(-1).content.replace(/— (УСПЕХ|ПРОВАЛ)$/, `— ${OUTCOMES[outcome].toUpperCase()}`);
    }
  }
  outcome ??= "success";
  facts.push(`Исход: ${OUTCOMES[outcome]}.`);

  if (enabled && spec.harm !== "none" && spec.target && succeeded(outcome)) {
    const entity = ensureEntity(state, spec.target) ?? null;
    if (entity) {
      const count = outcome === "crit_success" ? 2 : 1;
      const die = (spec.who && weaponOf(state, spec.who)?.damage) || DAMAGE_DIE[spec.harm];
      const roll = run("roll_dice", { formula: `${count}d${die}` });
      if (roll.ok) {
        const raw = outcome === "partial" ? Math.max(1, Math.floor(roll.result.total / 2)) : roll.result.total;
        const amount = reduceDamage(raw, defenseOf(state, entity.kind === "player" ? "player" : entity.id));
        const hit = run("apply_damage", { target: entity.id, amount });
        if (hit.ok) {
          const broken = { destroyed: " и ломается", unconscious: " и теряет сознание", dead: " и умирает" }[hit.result.status] ?? "";
          facts.push(`${entity.name} получает урон${broken}.`);
        }
      }
    }
  }
  return { outcome, lines, facts };
}
