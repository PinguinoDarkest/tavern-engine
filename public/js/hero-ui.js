// Окно листа персонажа. Всё сохраняется сразу, кнопки «Сохранить» нет.

import { element } from "./dialogue-renderer.js";
import { findCharacter, cleanName } from "./character-registry.js";
import { portraitImage } from "./pipeline/card-editor.js";
import { CHARACTERISTICS } from "./pipeline/schemas.js";
import { HERO_FIELDS, HERO_TEXTS, normalizeHero, modifier, signed, applyHero } from "./hero.js";

const roll4d6 = () => Array.from({ length: 4 }, () => 1 + Math.floor(Math.random() * 6)).sort().slice(1).reduce((a, b) => a + b, 0);

function field(title, node, wide = false) {
  const box = element("label", `hero-field${wide ? " wide" : ""}`);
  box.append(element("span", "", title), node);
  return box;
}

function input(value, props, onChange) {
  const node = element(props.type === undefined && props.rows ? "textarea" : "input");
  Object.assign(node, props, { value });
  node.addEventListener("change", () => onChange(node.value, node));
  return node;
}

function button(text, onClick, className = "button button-secondary") {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

/** Возвращает open() и refresh(); changed() — сохранить и перерисовать игру. */
export function heroDialog(dialog, { state, changed, busy, upload }) {
  const player = () => findCharacter(state.characters, "player");
  const commit = () => { applyHero(state, player().name); changed(); };

  function render() {
    state.hero ??= normalizeHero();
    const hero = state.hero;
    const character = player();
    const form = element("fieldset", "hero-sheet");
    form.disabled = busy();

    const face = element("div", "hero-face");
    face.append(portraitImage("player", character.avatarVersion, "hero-portrait"), button("Портрет…", () => upload()));

    const main = element("div", "hero-grid two");
    main.append(field("Имя", input(character.name, { type: "text", maxLength: 60 }, (v, node) => {
      character.name = cleanName(v) || character.name;
      node.value = character.name;
      commit();
    }), true));
    for (const [key, title, maxLength] of HERO_FIELDS) {
      main.append(field(title, input(hero[key], { type: "text", maxLength }, (v) => { hero[key] = v.trim(); commit(); })));
    }
    const head = element("div", "hero-head");
    head.append(face, main);

    const stats = element("div", "hero-grid three");
    for (const name of CHARACTERISTICS) {
      const mod = element("b", "", signed(modifier(hero.stats[name])));
      const box = field(name, input(hero.stats[name], { type: "number", min: 1, max: 20 }, (v, node) => {
        hero.stats = normalizeHero({ stats: { ...hero.stats, [name]: v } }).stats;
        node.value = hero.stats[name];
        mod.textContent = signed(modifier(hero.stats[name]));
        commit();
      }));
      box.classList.add("hero-stat");
      box.append(mod);
      stats.append(box);
    }

    const tools = element("div", "hero-tools");
    tools.append(
      button("Случайные (4к6)", () => { hero.stats = Object.fromEntries(CHARACTERISTICS.map((c) => [c, roll4d6()])); commit(); render(); }),
      button("Все по 10", () => { hero.stats = normalizeHero().stats; commit(); render(); }),
      field("Максимум HP", input(hero.maxHp, { type: "number", min: 1, max: 999 }, (v, node) => {
        hero.maxHp = normalizeHero({ maxHp: v }).maxHp;
        node.value = hero.maxHp;
        commit();
      }))
    );

    const texts = HERO_TEXTS.map(([key, title, maxLength]) => field(title, input(hero[key], { rows: 3, maxLength }, (v) => { hero[key] = v.trim(); commit(); }), true));

    form.append(head, element("h4", "", "Характеристики"), stats, tools, ...texts);
    const footer = element("div", "card-actions");
    footer.append(button("Готово", () => dialog.close(), "button button-primary"));
    dialog.replaceChildren(element("h3", "", "Лист персонажа"), form, footer);
  }

  return {
    open() { render(); dialog.showModal(); },
    refresh() { if (dialog.open) render(); }
  };
}
