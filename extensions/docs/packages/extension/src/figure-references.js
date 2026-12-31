// Positions are offsets in the original UTF-16 paragraph, including NBSPs.
// Never expand a range into more than a bounded number of references.
export const figureKinds = ["figure", "suppFigure", "table", "suppTable"];
const prefixes = ["Fig.", "Supplementary Fig.", "Table", "Supplementary Table"];
const fragments = new Map([
  ["fig", 0], ["figur", 0], ["sfi", 1], ["sfigu", 1],
  ["tab", 2], ["table", 2], ["sta", 3], ["stabl", 3],
]);
const labelPattern = /(?<![\p{L}\p{N}_])(?:(supplementary|supplemental|supplements?|suppl?\.?|extended[ \u00a0]+data)[ \u00a0]+)?(fig(?:ure)?s?\.?|tables?\.?)([ \u00a0]*)(?=S?\d)/giu;
const atom = /([Ss]?)([1-9]\d{0,4})(?:\(([A-Za-z])\)|([A-Za-z]))?(?![\p{L}\p{N}_]|\.\d)/uy;
const separator = /[ \u00a0]*(,[ \u00a0]*(?:(?:and|or)\b)?|;|and\b|or\b|&|[-‐‑‒–—−]|to\b)[ \u00a0]*/iy;
const panelOnly = /([A-Za-z])(?![\p{L}\p{N}_])/uy;

export function figureLabel(kind, number) {
  return prefixes[figureKinds.indexOf(kind)] + " " + number;
}

// Cross Reference links can point at a fragment in this doc or another
// document. Pair the short citation and long caption prefixes by suffix.
// A custom prefix is still a link, but gives us no reliable target identity.
export function crossReference(url) {
  const match = typeof url === "string" && /^(?:https:\/\/docs\.google\.com\/document\/d\/[\w-]+\/edit(?:\?[^#]*)?)?#([a-z]+)_([^\s#]{1,256})$/i.exec(url);
  if (!match) return;
  const prefix = match[1].toLowerCase();
  const type = fragments.get(prefix);
  if (type === undefined) return;
  return { kind: figureKinds[type], key: match[2], caption: prefix.length === 5 };
}

function part(text, at, previous) {
  atom.lastIndex = at;
  const parsed = atom.exec(text);
  if (parsed) return {
    n: Number(parsed[2]), panel: (parsed[3] || parsed[4] || "").toLowerCase(),
    supp: Boolean(parsed[1]), end: atom.lastIndex,
  };
  if (!previous?.panel) return;
  panelOnly.lastIndex = at;
  const panel = panelOnly.exec(text);
  if (panel) return { ...previous, panel: panel[1].toLowerCase(), end: panelOnly.lastIndex };
}

function sequence(text, at) {
  let last = part(text, at);
  if (!last) return;
  const parts = [last];
  let invalid = false;
  while (parts.length < 128) {
    separator.lastIndex = last.end;
    const sep = separator.exec(text)?.[1];
    if (!sep) break;
    const next = part(text, separator.lastIndex, last);
    if (!next || (next.n >= 1900 && next.n <= 2100 && last.n < 1000)) break;
    if (/^([-‐‑‒–—−]|to)$/i.test(sep)) {
      if (next.n === last.n && last.panel && next.panel > last.panel) {
        for (let c = last.panel.charCodeAt(0) + 1; c < next.panel.charCodeAt(0); c++) {
          parts.push({ ...last, panel: String.fromCharCode(c), inferred: true });
        }
      } else if (next.n > last.n && parts.length + next.n - last.n <= 128) {
        for (let n = last.n + 1; n < next.n; n++) parts.push({ n, panel: "", supp: last.supp, inferred: true });
      } else invalid = true;
    }
    parts.push(next);
    last = next;
  }
  return { parts, end: last.end, invalid };
}

function captionAt(text, from, end, bold) {
  if (text.slice(0, from).trim()) return false;
  const rest = text.slice(end).trimStart();
  return !rest || /^[.:|‒–—-]/.test(rest) ||
    (bold && !/^(?:shows?|illustrates?|describes?|summari[sz]es?|presents?|is|was|and|in|of)\b/i.test(rest));
}

export function parseFigures(text, spans = []) {
  const results = [];
  if (!/fig|table/i.test(text)) return results;
  let seen = 0;
  labelPattern.lastIndex = 0;
  let label;
  while ((label = labelPattern.exec(text))) {
    const parsed = sequence(text, label.index + label[0].length);
    if (!parsed) continue;
    const { parts, end, invalid } = parsed;
    const from = label.index;
    const isTable = /^t/i.test(label[2]);
    const spansHere = spans.length ? spans.filter(s => s.from < end && s.to > from) : spans;
    const style = (label[1]?.toLowerCase() ?? (parts[0].supp ? "s" : "")) + "/" +
      label[2].toLowerCase().replace(/s(?=\.?$)/, "") + "/" + (label[3] ? "space" : "joined");
    const numbers = new Map();
    let supp = Boolean(label[1]);
    for (const part of parts) {
      if (part.supp) supp = true;
      const kind = figureKinds[(isTable ? 2 : 0) + Number(supp)];
      const id = kind + ":" + part.n;
      if (!numbers.has(id)) numbers.set(id, { kind, number: part.n, panels: "", ordinal: numbers.size, primary: part });
      const entry = numbers.get(id);
      if (part.panel && !entry.panels.includes(part.panel)) entry.panels += part.panel;
    }
    for (const { primary, kind, number, panels, ordinal } of numbers.values()) {
      // In a list the first target must not be assigned to all other numbers.
      const span = spansHere.find(s => s.link && s.from < primary.end && s.to >= primary.end - (primary.panel ? 1 : 0))
        ?? (numbers.size === 1 || primary === parts[0] ? spansHere.find(s => s.link) : undefined);
      const cross = crossReference(span?.link?.url);
      const caption = cross?.caption ?? (numbers.size === 1 && captionAt(text, from, end, spansHere.some(s => s.bold)));
      const result = { from, to: end, kind, number, panels, ordinal, caption, style,
        linked: Boolean(span?.link), inferred: Boolean(primary.inferred), invalid };
      if (cross) {
        result.key = cross.key;
        result.linkKind = cross.kind;
      }
      results.push(result);
      if (++seen > 4096) throw new RangeError("Too many references in one paragraph.");
    }
  }
  return results;
}

// A partial label is a text filter. A complete one is an identity query.
// This keeps Fig. 1, Fig. 10 and Supplementary Fig. 1 distinct.
export function figureQuery(input) {
  const text = input.trim();
  const figures = parseFigures(text);
  if (figures.length && figures[0].from === 0 && figures.at(-1).to === text.length) return figures;
}

export function figureMatches(figure, query) {
  return query.some(q => q.kind === figure.kind && q.number === figure.number &&
    (!q.panels || [...q.panels].some(p => figure.panels.includes(p))));
}
