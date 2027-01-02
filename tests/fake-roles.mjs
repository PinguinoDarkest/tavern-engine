// Имитация модели для конвейера: роль определяется по схеме ответа.
export function roleOf(schema) {
  const p = schema?.properties ?? {};
  if (p.notes) return "chronicler";
  if (p.kind) return "interpreter";
  if (p.director_task) return "master";
  if (p.events) return "background";
  if (p.reactions) return "director";
  if (p.speech) return "actor";
  if (p.answer) return "answer";
  if (p.blocks) return "narrator";
  if (p.problems) return "verifier";
  return "background";
}

export const beatsOf = (schema) => schema.properties.blocks.items.properties.beat.enum;

export const defaults = {
  interpreter: () => ({ kind: "action", summary: "Гильдан подходит к очагу.", target_id: "none", needs_check: false, characteristic: "Сила", difficulty: "средне", auto: "success", harm: "none", hidden: false, duration: "talk", move_to: "none", item_action: "none", item: "none" }),
  director: (call) => ({ reactions: call.schema.properties.reactions.items.properties.npc_id.enum.map((id) => ({ npc_id: id, order: 1, task: "видит это" })) }),
  actor: () => ({ action: "Вытирает руки о фартук.", speech: "Чего надо?", mood: "хмурая", place: "", busy: "", look: "", relation_to: "none", relation: "", attempt: "none", attempt_harms_player: false, wants_reply_from: "none", leaves_room: false }),
  background: () => ({ events: [{ who: "crowd", action: "Посетители гремят кружками.", song: false, speech: "" }] }),
  master: () => ({ plot: "Окорок ищут.", scene: "", event: "", enter: [], leave: [], director_task: "", tasks: [], later: [], new_place: [], new_npc: [] }),
  answer: () => ({ answer: "Да, стол у окна свободен." }),
  narrator: (call) => ({ blocks: beatsOf(call.schema).map((beat) => ({ beat, text: `Описание происходящего номер ${beatsOf(call.schema).indexOf(beat) + 1}.` })) }),
  verifier: () => ({ problems: [] }),
  chronicler: () => ({ notes: [] })
};
