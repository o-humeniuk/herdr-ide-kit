// The kit's diff view, used by the Review tab and the viewer's Diff button. The same file is in md-view (the kit's
// src/sync.py copies it from mods/review): a mod cannot import from another mod. Change it here and run the sync.
// Rows are drawn by the caller through a virtual list; everything slow (parsing, colouring) happens in build(), which
// runs in a task, never in render.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

export const ROW = 20, CHAR = 7.55, FONT = 12.5;
// Context lines around a change, in the order a "More context" click steps through; the last is the whole file.
export const CONTEXTS = [3, 10, 30, 100000];

// git's options for a diff that reads well: moved and re-indented code lines up better with histogram.
export function diffArgs({ ignoreSpace, context }) {
  return ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--histogram", `-U${context ?? 3}`, ...(ignoreSpace ? ["-w"] : [])];
}

// A tab is drawn as nothing: pad each to the next 4-column stop.
// By splitting: a search for "anything, then a tab" goes over a long line without one again from each of its letters.
const untab = text => !text.includes("\t") ? text : text.split("\t").map((s, i, all) => i < all.length - 1 ? s.padEnd(s.length - s.length % 4 + 4) : s).join("");

// ---- Syntax colours: a small line tokenizer, good enough for reading a diff. --------------------------------------

const words = s => new Set(s.split(" "));
const C_LIKE = {
  java: words("abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record yield sealed permits true false null"),
  js: words("async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield true false null undefined interface type enum implements private public protected readonly"),
  kotlin: words("as break class continue do else false for fun if in interface is null object package return super this throw true try typealias val var when while import private public protected internal override open abstract data sealed companion"),
  groovy: words("as assert break case catch class def default do else enum extends false final finally for if implements import in instanceof interface new null package private protected public return static super switch this throw throws true try void while"),
  drl: words("rule when then end package import global function query declare salience no-loop lock-on-active agenda-group dialect not exists eval from collect accumulate forall and or new true false null modify insert retract update"),
  c: words("auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class namespace public private protected virtual template typename using new delete this true false nullptr bool fn let mut impl pub use mod match loop struct trait where self func go defer package import type map range chan select var string"),
};
const HASH = {
  python: words("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None self"),
  bash: words("if then else elif fi for while until do done case esac function in return local export readonly declare echo exit set unset source shift"),
  powershell: words("if else elseif foreach for while do switch function param return try catch finally throw begin process end in"),
  plain: words(""),
};
const SQL = words("select from where and or not insert into values update set delete create table alter drop index view join left right inner outer full cross on as group by order having limit offset union all distinct case when then else end null is in exists like between primary key foreign references default constraint begin commit rollback grant revoke with returning sequence schema trigger function procedure language if replace cascade unique check varchar integer bigint text boolean timestamp date numeric");

const EXT = {
  java: "java", kt: "kotlin", kts: "kotlin", scala: "java", groovy: "groovy", gradle: "groovy", drl: "drl",
  js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "js", tsx: "js", json: "js", jsonc: "js", json5: "js", vue: "xml",
  c: "c", h: "c", cpp: "c", hpp: "c", cs: "c", go: "c", rs: "c", php: "c", swift: "c",
  py: "python", sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", psm1: "powershell",
  yml: "yaml", yaml: "yaml", toml: "props", properties: "props", ini: "props", conf: "props", cfg: "props", env: "props",
  sql: "sql", xml: "xml", xsd: "xml", xsl: "xml", wsdl: "xml", bpmn: "xml", rptdesign: "xml", rptlibrary: "xml", tld: "xml",
  fmw: "xml", fmx: "xml", svg: "xml", iml: "xml", pom: "xml", html: "xml", htm: "xml", xhtml: "xml", jsp: "xml", jspf: "xml",
  tag: "xml", ftl: "xml", ftlh: "xml", css: "css", scss: "css", less: "css", tf: "bash", tfvars: "bash", hcl: "bash",
};
// The tokenizer for a file: "java", "js", "python", "yaml", "props", "sql", "xml", "css" and so on, or "" for none.
export function languageOf(path) {
  const name = (path ?? "").split(/[\\/]/).pop(), low = name.toLowerCase();
  if (/^dockerfile|^makefile$|^\.env/.test(low)) return /^\.env/.test(low) ? "props" : "bash";
  return EXT[low.includes(".") ? low.split(".").pop() : ""] ?? "";
}

// A line longer than LONG gets no colours; of any line at most DRAWN characters are drawn.
const LONG = 2000, DRAWN = 20000;
const IDENT = /[A-Za-z_$]/, WORD = /[\w$]/, DIGIT = /[0-9]/;

function quoted(line, i, q) {
  let j = i + 1;
  while (j < line.length && line[j] !== q) j += line[j] === "\\" ? 2 : 1;
  return Math.min(line.length, j + 1);
}

// One line's coloured parts, [start, end, kind] in order. `st` carries an open block comment to the next line.
function tokenize(line, lang, st) {
  const out = [], n = line.length;
  let i = 0;
  if (!lang) return out;
  // Minified or generated: no colours, and only the end of a comment from the lines above is looked for.
  if (n > LONG) { if (st.block && line.includes(lang === "xml" ? "-->" : "*/")) st.block = false; st.tag = false; return out; }
  if (lang === "xml") {
    if (st.block) { const e = line.indexOf("-->"); if (e < 0) return [[0, n, "comment"]]; out.push([0, e + 3, "comment"]); i = e + 3; st.block = false; }
    let inTag = st.tag ?? false;
    while (i < n) {
      if (line.startsWith("<!--", i)) { const e = line.indexOf("-->", i + 4); if (e < 0) { out.push([i, n, "comment"]); st.block = true; break; } out.push([i, e + 3, "comment"]); i = e + 3; continue; }
      const c = line[i];
      if (c === "<") { let j = i + 1; if (line[j] === "/" || line[j] === "?" || line[j] === "!") j++; while (j < n && /[\w:.\-#@]/.test(line[j])) j++; out.push([i, j, "tag"]); i = j; inTag = true; continue; }
      if (inTag && (c === ">" || (c === "/" && line[i + 1] === ">") || (c === "?" && line[i + 1] === ">"))) { const j = c === ">" ? i + 1 : i + 2; out.push([i, j, "tag"]); i = j; inTag = false; continue; }
      if (inTag && (c === '"' || c === "'")) { const j = quoted(line, i, c); out.push([i, j, "string"]); i = j; continue; }
      if (inTag && /[\w:\-@]/.test(c)) { let j = i; while (j < n && /[\w:.\-@]/.test(line[j])) j++; out.push([i, j, "attr"]); i = j; continue; }
      i++;
    }
    st.tag = inTag;
    return out;
  }
  const cLike = C_LIKE[lang] ?? (lang === "css" ? words("") : null), hash = HASH[lang] ?? (lang === "yaml" || lang === "props" ? HASH.plain : null);
  if (cLike || lang === "css") {
    if (st.block) { const e = line.indexOf("*/"); if (e < 0) return [[0, n, "comment"]]; out.push([0, e + 2, "comment"]); i = e + 2; st.block = false; }
    while (i < n) {
      const c = line[i];
      if (c === "/" && line[i + 1] === "/" && lang !== "css") { out.push([i, n, "comment"]); break; }
      if (c === "/" && line[i + 1] === "*") { const e = line.indexOf("*/", i + 2); if (e < 0) { out.push([i, n, "comment"]); st.block = true; break; } out.push([i, e + 2, "comment"]); i = e + 2; continue; }
      if (c === '"' || c === "'" || (c === "`" && lang === "js")) { const j = quoted(line, i, c); out.push([i, j, "string"]); i = j; continue; }
      if (c === "@" && IDENT.test(line[i + 1] ?? "")) { let j = i + 1; while (j < n && /[\w.]/.test(line[j])) j++; out.push([i, j, "annotation"]); i = j; continue; }
      if (DIGIT.test(c) && !WORD.test(line[i - 1] ?? "")) { let j = i; while (j < n && /[\w.]/.test(line[j])) j++; out.push([i, j, "number"]); i = j; continue; }
      if (IDENT.test(c)) {
        let j = i; while (j < n && (WORD.test(line[j]) || (lang === "css" && line[j] === "-"))) j++;
        const w = line.slice(i, j);
        if (lang === "css") { if (line[j] === ":" || /^\s*:/.test(line.slice(j))) out.push([i, j, "attr"]); }
        else if (cLike.has(w)) out.push([i, j, "keyword"]);
        else if (/^[A-Z]/.test(w) && /[a-z]/.test(w)) out.push([i, j, "type"]);
        i = j; continue;
      }
      i++;
    }
    return out;
  }
  if (lang === "sql") {
    while (i < n) {
      const c = line[i];
      if (c === "-" && line[i + 1] === "-") { out.push([i, n, "comment"]); break; }
      if (c === "'" || c === '"') { const j = quoted(line, i, c); out.push([i, j, "string"]); i = j; continue; }
      if (DIGIT.test(c) && !WORD.test(line[i - 1] ?? "")) { let j = i; while (j < n && /[\w.]/.test(line[j])) j++; out.push([i, j, "number"]); i = j; continue; }
      if (IDENT.test(c)) { let j = i; while (j < n && WORD.test(line[j])) j++; if (SQL.has(line.slice(i, j).toLowerCase())) out.push([i, j, "keyword"]); i = j; continue; }
      i++;
    }
    return out;
  }
  if (hash) {
    // A key at the start of a YAML or properties line.
    if (lang === "yaml" || lang === "props") {
      const key = /^(\s*-?\s*)([^:=#!\s][^:=]*?)\s*[:=]/.exec(line);
      if (key && !/^\s*[#!]/.test(line)) { out.push([key[1].length, key[1].length + key[2].length, "key"]); i = key[0].length; }
    }
    while (i < n) {
      const c = line[i];
      if (c === "#" || (lang === "props" && c === "!" && !line.slice(0, i).trim())) { out.push([i, n, "comment"]); break; }
      if (c === '"' || c === "'") { const j = quoted(line, i, c); out.push([i, j, "string"]); i = j; continue; }
      if (DIGIT.test(c) && !WORD.test(line[i - 1] ?? "")) { let j = i; while (j < n && /[\w.]/.test(line[j])) j++; out.push([i, j, "number"]); i = j; continue; }
      if (IDENT.test(c)) { let j = i; while (j < n && WORD.test(line[j])) j++; if (hash.has(line.slice(i, j))) out.push([i, j, "keyword"]); i = j; continue; }
      i++;
    }
  }
  return out;
}

// ---- Rows --------------------------------------------------------------------------------------------------------

// The part of a changed line that differs from its pair: what is left between their common start and end.
function changedPart(a, b) {
  let p = 0;
  const max = Math.min(a.length, b.length);
  while (p < max && a[p] === b[p]) p++;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  // Marks start and end on word edges, so "items" against "if" marks the words, not "tems" and "f".
  const word = /\w/;
  while (p > 0 && word.test(a[p - 1]) && (word.test(a[p] ?? "") || word.test(b[p] ?? ""))) p--;
  while (s > 0 && word.test(a[a.length - s]) && (word.test(a[a.length - s - 1] ?? "") || word.test(b[b.length - s - 1] ?? ""))) s--;
  // Too little in common past the indent: the whole line changed, and a mark over all of it would say nothing.
  const indent = /^\s*/.exec(a)[0].length;
  if (Math.max(0, p - indent) + s < 3) return [null, null];
  return [[p, a.length - s], [p, b.length - s]];
}

// Builds both views from the lines of a git diff, starting at its first "@@". Each line becomes a side
// { kind, n, text, tokens, mark } numbered in its own file; `unified` lists them, `split` pairs them up.
// `hunks` holds the index of each "@@" row in either list, for moving from change to change.
// Built in parts: a background step that runs past some 700 ms is stopped by Herdr, and a diff costs about 90 ms per
// 1,000 lines, or 1.5 ms per 1,000 characters. `pause(done, total)` is awaited between parts (a cx.sleep, and a progress note).
const PART = 1000, PART_CHARS = 100000;
export async function build(lines, path, pause = async () => {}) {
  const lang = languageOf(path), stOld = {}, stNew = {}, unified = [], total = lines.length * 2;
  let old = 0, next = 0, done = 0, chars = 0;
  for (const raw of lines) {
    chars += raw.length;
    if (++done % PART === 0 || chars > PART_CHARS) { chars = 0; await pause(done, total); }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hunk) {
      old = +hunk[1]; next = +hunk[2]; stOld.block = stNew.block = false; stOld.tag = stNew.tag = false;
      unified.push({ kind: "@", text: raw, n: next }); continue;
    }
    const kind = raw[0], text = untab(raw.slice(1));
    if (kind === "-") unified.push({ kind, old: old++, n: null, text, tokens: tokenize(text, lang, stOld) });
    else if (kind === "+") unified.push({ kind, old: null, n: next++, text, tokens: tokenize(text, lang, stNew) });
    else if (kind === " ") { tokenize(text, lang, stOld); unified.push({ kind, old: old++, n: next++, text, tokens: tokenize(text, lang, stNew) }); }
    else if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
  }
  // Pair each run of removed lines with the added lines after it: the changed words get marked.
  const split = [];
  for (let i = 0, step = 0; i < unified.length;) {
    if (i >= step) { step = i + PART; await pause(lines.length + i, total); }
    const row = unified[i];
    if (row.kind === "@" || row.kind === " ") { split.push(row.kind === "@" ? row : { left: row, right: row, kind: " " }); i++; continue; }
    const gone = [], added = [];
    while (i < unified.length && unified[i].kind === "-") gone.push(unified[i++]);
    while (i < unified.length && unified[i].kind === "+") added.push(unified[i++]);
    for (let k = 0; k < Math.max(gone.length, added.length); k++) {
      const a = gone[k] ?? null, b = added[k] ?? null;
      if (a && b) { [a.mark, b.mark] = changedPart(a.text, b.text); chars += a.text.length + b.text.length; }
      if ((k + 1) % PART === 0 || chars > PART_CHARS) { chars = 0; await pause(lines.length + i, total); }
      split.push({ left: a, right: b, kind: "~" });
    }
  }
  const at = (list) => list.map((r, i) => r.kind === "@" ? i : -1).filter(i => i >= 0);
  const wide = Math.min(DRAWN, unified.reduce((w, r) => Math.max(w, r.text.length), 0));
  const last = unified.reduce((n, r) => Math.max(n, r.old ?? 0, r.n ?? 0), 0);
  return { unified, split, hunks: { unified: at(unified), split: at(split) }, wide, digits: Math.max(3, String(last).length) };
}

// The rows of a new file that git does not know yet: all of it added.
export function addedFile(text, path, pause) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  return build([`@@ -0,0 +1,${lines.length} @@`, ...lines.map(l => "+" + l)], path, pause);
}

// The new-side line a row stands for: its own number, or for a removed line the line after it in the new file.
export function newLine(rows, index) {
  for (let i = index; i < rows.length; i++) {
    const r = rows[i], side = r.right ?? r;
    if (side.kind === "@") return side.n;
    if (side.n != null) return side.n;
  }
  for (let i = index; i >= 0; i--) { const side = rows[i].right ?? rows[i]; if (side.n != null) return side.n; }
  return 1;
}

// ---- Drawing -----------------------------------------------------------------------------------------------------

// Token colours: IntelliJ's dark ones, or the theme's ANSI colours in a light theme.
export function palette(t, dark) {
  return dark
    ? { keyword: "#cf8e6d", string: "#6aab73", comment: "#7a7e85", number: "#2aacb8", type: "#bcbec4", annotation: "#b3ae60",
        tag: "#d5b778", attr: "#bababa", key: "#cf8e6d", text: "#bcbec4" }
    : { keyword: t.ansi5, string: t.ansi2, comment: t.dim, number: t.ansi4, type: t.foreground, annotation: t.ansi3,
        tag: t.ansi4, attr: t.ansi3, key: t.ansi5, text: t.foreground };
}

// The line cut into pieces at token and mark edges, each drawn in its colour; the changed words get a stronger ground.
function pieces(side, colors, markBg) {
  const { text, tokens = [], mark } = side, n = Math.min(DRAWN, text.length);
  if (!n) return [div().child(" ")];
  const cuts = new Set([0, n]);
  for (const [a, b] of tokens) { cuts.add(a); cuts.add(Math.min(b, n)); }
  if (mark) { cuts.add(Math.max(0, mark[0])); cuts.add(Math.min(n, mark[1])); }
  const edges = [...cuts].filter(x => x >= 0 && x <= n).sort((a, b) => a - b), out = [];
  let ti = 0;
  for (let k = 0; k + 1 < edges.length; k++) {
    const a = edges[k], b = edges[k + 1];
    while (ti < tokens.length && tokens[ti][1] <= a) ti++;
    const tok = ti < tokens.length && tokens[ti][0] <= a ? tokens[ti][2] : null;
    const marked = mark && a >= mark[0] && b <= mark[1] && mark[1] > mark[0];
    out.push(div().flex_none().text_color(colors[tok] ?? colors.text).when(Boolean(marked), el => el.bg(markBg)).child(text.slice(a, b)));
  }
  return out;
}

const number = (value, width, t) => div().w(width).flex_none().pr(6).text_right().text_color(t.dim).child(value == null ? "" : String(value));

// One line of a file that is no diff, with `lead` before its number (the viewer's blame).
export function plainRow(r, { t, colors, digits, lead, selected, tinted }) {
  return h_flex().w_full().h(ROW).flex_none().overflow_hidden().when(Boolean(selected || tinted), el => el.bg(selected ? t.selection : t.raised))
    .child(lead).child(number(r.n, Math.ceil(digits * CHAR) + 10, t)).child(h_flex().flex_none().pl(8).children(pieces(r, colors, null)));
}

// One row of the diff. `o`: { t, colors, digits, split, selected, noted }.
export function row(r, o) {
  const { t, colors, digits } = o, gw = Math.ceil(digits * CHAR) + 10;
  const added = t.ansi2 + "24", removed = t.ansi1 + "24", addedMark = t.ansi2 + "55", removedMark = t.ansi1 + "60";
  const sel = el => el.when(Boolean(o.selected), e => e.bg(t.selection)).when(Boolean(o.noted), e => e.border_l(3).border_color(t.accent));
  if (r.kind === "@") return sel(div().w_full().h(ROW).flex_none().px(10).truncate().bg(t.raised).text_color(t.dim).child(r.text));
  if (!o.split) {
    const bg = r.kind === "+" ? added : r.kind === "-" ? removed : null;
    return sel(h_flex().w_full().h(ROW).flex_none().overflow_hidden().when(Boolean(bg), el => el.bg(bg))
      .child(number(r.old, gw, t)).child(number(r.n, gw, t))
      .child(div().w(14).flex_none().text_color(r.kind === "+" ? t.ansi2 : r.kind === "-" ? t.ansi1 : t.dim).child(r.kind === " " ? "" : r.kind))
      .child(h_flex().flex_none().children(pieces(r, colors, r.kind === "+" ? addedMark : removedMark))));
  }
  const half = (side, isLeft) => {
    if (!side) return div().flex_1().min_w(0).h_full().bg(t.raised + "80");
    const bg = side.kind === "+" ? added : side.kind === "-" ? removed : null;
    return h_flex().flex_1().min_w(0).h_full().overflow_hidden().when(Boolean(bg), el => el.bg(bg))
      .child(number(isLeft ? side.old : side.n, gw, t))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().children(pieces(side, colors, side.kind === "+" ? addedMark : removedMark)));
  };
  return sel(h_flex().w_full().h(ROW).flex_none()
    .child(half(r.left, true)).child(div().w(1).h_full().flex_none().bg(t.border)).child(half(r.right, false)));
}
