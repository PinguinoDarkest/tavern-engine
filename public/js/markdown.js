// Ограниченный Markdown: абзацы, переносы, жирный, курсив, зачёркивание, код,
// списки, цитаты. Результат — дерево узлов; HTML из текста никогда не разбирается.

const INLINE = [
  { tag: "code", re: /`([^`\n]+)`/, literal: true },
  { tag: "strong", re: /\*\*(?=\S)([\s\S]*?\S)\*\*(?!\*)/ },
  { tag: "strong", re: /(?<![\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])/u },
  { tag: "del", re: /~~(?=\S)([\s\S]*?\S)~~/ },
  { tag: "em", re: /\*(?=[^\s*])([\s\S]*?[^\s*])\*/ },
  { tag: "em", re: /(?<![\p{L}\p{N}_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\p{L}\p{N}_])/u }
];

export function parseInline(text, depth = 0) {
  let best = null;
  if (depth < 8) for (const rule of INLINE) {
    const match = rule.re.exec(text);
    if (match && (!best || match.index < best.match.index)) best = { rule, match };
  }
  if (!best) return text ? [text] : [];
  const { rule, match } = best;
  return [
    ...parseInline(text.slice(0, match.index), depth),
    { tag: rule.tag, children: rule.literal ? [match[1]] : parseInline(match[1], depth + 1) },
    ...parseInline(text.slice(match.index + match[0].length), depth)
  ];
}

const QUOTE = /^\s*>\s?/;
const BULLET = /^\s*[-*+]\s+/;
const NUMBER = /^\s*(\d{1,6})[.)]\s+/;
const FENCE = /^\s*```/;

function withBreaks(lines) {
  return lines.flatMap((line, i) => [...(i ? [{ tag: "br", children: [] }] : []), ...parseInline(line)]);
}

export function parseMarkdown(text, depth = 0) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const nodes = [];
  let i = 0;
  const take = (test) => { const out = []; while (i < lines.length && test(lines[i])) out.push(lines[i++]); return out; };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (FENCE.test(line)) {
      i++;
      const code = take((l) => !FENCE.test(l));
      i++;
      nodes.push({ tag: "pre", children: [code.join("\n")] });
    } else if (QUOTE.test(line) && depth < 4) {
      const inner = take((l) => QUOTE.test(l)).map((l) => l.replace(QUOTE, ""));
      nodes.push({ tag: "blockquote", children: parseMarkdown(inner.join("\n"), depth + 1) });
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      const marker = BULLET.test(line) ? BULLET : NUMBER;
      const items = take((l) => marker.test(l)).map((l) => ({ tag: "li", children: parseInline(l.replace(marker, "")) }));
      const node = { tag: marker === BULLET ? "ul" : "ol", children: items };
      if (marker === NUMBER) node.start = Number(line.match(NUMBER)[1]);
      nodes.push(node);
    } else {
      const paragraph = [lines[i++], ...take((l) => l.trim() && !FENCE.test(l) && !QUOTE.test(l) && !BULLET.test(l) && !NUMBER.test(l))];
      nodes.push({ tag: "p", children: withBreaks(paragraph) });
    }
  }
  return nodes;
}

export function renderMarkdown(text, doc = document) {
  const build = (node) => {
    if (typeof node === "string") return doc.createTextNode(node);
    const el = doc.createElement(node.tag);
    if (node.start > 1) el.start = node.start;
    el.append(...node.children.map(build));
    return el;
  };
  const root = doc.createElement("div");
  root.className = "md";
  root.append(...parseMarkdown(text).map(build));
  return root;
}
