// A viewer for one file, opened as a tab by link.js, the Files panel or a search: Markdown rendered, other text as code.
// It can show a line, a Markdown outline and the diff against the last commit, and hands the file to an agent's prompt.
// Ctrl+B / Ctrl+click go to the declaration of a name and Alt+F7 finds its usages (goto.js).
// Prose goes through TextView; tables and fenced code are drawn here so that
// tables fit their content and code is syntax-highlighted.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, InputState, Input, ScrollHandle, Scrollbar, v_virtual_list, VirtualListScrollHandle, Popover } from "gpui-base";
import { readTextFile, exec, settings, props, closeOverlay, focused, panes, spaces, window, run, nextCommand, checking, shared, setShared, watchFolder, home } from "herdr";
import { theme, page, card, pill, guard } from "./style.js";
import { register, tabKey, reference, sendToAgent, paneName, openFile, navGo, agentPane, agentWord, viewerOnly } from "./open.js";
import { headOf, repoTop } from "./repo.js";
import { ROW, CHAR, FONT, CONTEXTS, diffArgs, build, palette, row } from "./diff.js";
import { notesKey, updateNotes, newId, quoteOf } from "./notes.js";
import { goToDeclaration, findUsages, wordAt } from "./goto.js";
import { LOG_ROW, isLogFile, logInit, loadLog, pollLog, logPanel } from "./log.js";
import { gitTools } from "./frames.js";
import { cannotEdit, startEdit, stopEdit, escapeEdit, save, dropDraft, findDraft, restoreDraft, reloadKeeping } from "./edit.js";
import { cells, isSeparator, copyRich } from "./rich.js";
import { pastInit, pastRelease, togglePast, closePast, loadPast, pastMoved, showVersion, pastKey, pastPanel } from "./versions.js";
import { structureOf, codeStructure } from "./structure.js";

// The machine the file is on (a space's `machine`), or null for this computer.
const machine = () => props()?.on ?? null;

// The pane is headed "Viewer" rather than the mod's name. Viewer tabs of one space whose files have the same name get
// the nearest folder that tells them apart ("main.js · review"). Every copy works out the same names for its space,
// so copies never undo each other; a name the person gave a tab (not the file's name) is left alone.
function nameTabs(file) {
  const state = shared("md-view") ?? {}, tab = state.tabs?.[tabKey(file, machine())];
  if (!tab) return;
  const pane = panes().find(p => p.tab === tab && p.mod === "md-view");
  if (pane && pane.name === null) run("pane.rename", { pane: pane.pane, name: "Viewer" });
  const space = spaces().find(s => s.tabs.some(t => t.id === tab));
  if (!space) return;
  const parts = path => String(path).replace(/\\/g, "/").split("/").filter(Boolean);
  const viewers = space.tabs.filter(t => state.files?.[t.id]).map(t => ({ tab: t, parts: parts(state.files[t.id]) }));
  for (const v of viewers) {
    const base = v.parts.at(-1), key = v.parts.join("/").toLowerCase();
    const twins = viewers.filter(o => o !== v && o.parts.at(-1) === base && o.parts.join("/").toLowerCase() !== key);
    let k = 2;
    while (k < v.parts.length && twins.some(o => o.parts.at(-k) === v.parts.at(-k))) k++;
    const want = twins.length && v.parts.length >= 2 ? `${base} · ${v.parts.at(-k)}` : base;
    const auto = v.tab.name === base || v.tab.name.startsWith(`${base} · `);
    if (auto && v.tab.name !== want) run("tab.rename", { id: v.tab.id, name: want });
  }
}

const LIMIT = 400000;
// IntelliJ's dark Markdown preview and editor colors, on the kit's own surfaces; a light theme uses Herdr's own.
const IDEA = { text: "#bcbec4", heading: "#cf8e6d", code: "#6aab73", link: "#56a8f5", quote: "#7a7e85",
  block: "#191b1e", border: "#303337", number: "#2aacb8", constant: "#c77dbb" };
const PROSE = "Arial", MONO = "JetBrains Mono";
const FOUND = "#2d543f", FOUND_AT = "#806000";
const LANG = { shell: "bash", sh: "bash", zsh: "bash", console: "bash", javascript: "js", typescript: "js", ts: "js", tsx: "js", jsx: "js",
  yml: "yaml", toml: "yaml", jsonc: "json", py: "python", kt: "kotlin", ps1: "powershell", htm: "html" };
const CODE_LINE = 21, CODE_MAX_LINES = 400;
// A table over BIG_TABLE rows or BIG_CELLS cells (each a text view of its own) scrolls in a box of its own, one line a row, drawn only where it is seen: drawn
// whole, 5,000 rows of cells took longer than Herdr gives a render. Code block editors are made EDITORS_AT_ONCE a
// step, so a file with thousands of them still loads.
const BIG_TABLE = 150, BIG_CELLS = 600, TABLE_ROW = 30, TABLE_BOX = 600, TABLE_TIGHT = 180, EDITORS_AT_ONCE = 200;
const OUTLINE = 250;
const TAB_CAP_SHOWN = 10; // open.js TAB_CAP
// Grammars the editor has no own of borrow the closest one it has.
const FILE_LANG = { tf: "bash", tfvars: "bash", hcl: "bash", kt: "scala", kts: "scala", gradle: "groovy", drl: "java",
  bpmn: "xml", rptdesign: "xml", rptlibrary: "xml", tld: "xml", fmx: "xml", xsd: "xml", xsl: "xml", wsdl: "xml", fmw: "xml", svg: "xml", iml: "xml",
  conf: "properties", ini: "properties", cfg: "properties", env: "properties", editorconfig: "properties",
  ftl: "html", ftlh: "html", jsp: "html", jspf: "html", tag: "html", xhtml: "html", vue: "html", mjs: "js", cjs: "js", json5: "json", cmd: "bat", mk: "makefile", patch: "diff", gitignore: "bash", dockerignore: "bash" };
// Fence names with no grammar of their own, shown with the nearest one.
const FENCE = { dockerfile: "bash", docker: "bash", terraform: "bash", kotlin: "scala", properties: "properties", dotenv: "properties", text: "txt", plaintext: "txt" };
const FILE_NAMES = [[/^dockerfile/i, "bash"], [/^docker-compose.*\.ya?ml$/i, "yaml"], [/^makefile$/i, "makefile"], [/^jenkinsfile/i, "groovy"], [/^\.env(\.|$)/i, "properties"]];
function fileLanguage(file) {
  const name = file.split(/[\\/]/).pop(), ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return FILE_NAMES.find(([re]) => re.test(name))?.[1] ?? FILE_LANG[ext] ?? LANG[ext] ?? (ext || "txt");
}

// What a cell shows, for a width estimate.
const plain = cell => cell.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]/g, "");
// The width of a cell's longest word, estimated: its column wraps no narrower. Capitals and digits are wider, and
// inline code has its padding.
const longest = cell => cell.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").split(/\s+/).reduce((n, w) => {
  const s = w.replace(/[*_`~]/g, "");
  return Math.max(n, s.length * 6.8 + (s.match(/[A-Z0-9]/g)?.length ?? 0) * 2.4 + (w.includes("`") ? 10 : 0));
}, 0);
// The widths of a table's columns in `room`, and whether it is still wider and scrolls sideways. A table that fits is as
// wide as its text. A wider one wraps its long cells: down to TABLE_TIGHT, and never under a column's `mins`.
function fit(cols, mins, room) {
  const sum = list => list.reduce((a, w) => a + w, 0);
  if (sum(cols) <= room) return { widths: cols.slice(), over: false };
  const wide = cols.map((w, i) => Math.max(w, mins[i])), tight = wide.map((w, i) => Math.max(mins[i], Math.min(w, TABLE_TIGHT))), least = sum(tight);
  if (least >= room) return { widths: tight, over: least > room };
  // The room left goes to the columns cut, by how much each was cut.
  const share = (room - least) / (sum(wide) - least);
  return { widths: tight.map((w, i) => w + (wide[i] - w) * share), over: false };
}

const size = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

// Herdr reads text up to 1 MiB. Of a larger file the start is read with head and the size with wc (on another machine
// there, on Windows with Git's own tools): { start, bytes }.
async function readStart(file, on) {
  const t = on ? { head: "head", wc: "wc" } : await gitTools();
  if (!t) throw new Error("the file is larger than the 1 MiB Herdr reads, and no head program was found");
  const [count, head] = await Promise.all([
    exec(t.wc, ["-c", "--", file], { on, timeout: 10000 }), exec(t.head, ["-c", String(LIMIT), "--", file], { on, timeout: 10000 })]);
  if (head.code !== 0) throw new Error(head.stderr.trim() || "head could not read it");
  return { start: head.stdout, bytes: Number(count.stdout.trim().split(/\s+/)[0]) || 0 };
}

// A Markdown code block's editor. `b.shown`: its text, cut at CODE_MAX_LINES.
const blockState = (b, syntax) => EditorState.new({ language: LANG[b.lang] ?? FILE_LANG[b.lang] ?? FENCE[b.lang] ?? (b.lang || "txt"),
  value: b.shown, readonly: true, line_numbers: true, folding: false, font_family: MONO, font_size: 13, syntax });

// A heading's anchor as GitHub makes it ("## Build and release" -> "build-and-release"; a repeated one gets "-1").
const slug = title => title.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
// The line of the heading an anchor names, outside code fences; undefined when there is none.
function headingLine(text, anchor) {
  const want = anchor.toLowerCase(), seen = new Map(), lines = text.split("\n");
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    const m = !fence && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(lines[i]);
    if (!m) continue;
    const base = slug(plain(m[1])), n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if ((n ? `${base}-${n}` : base) === want) return i + 1;
  }
  return undefined;
}
// A relative link's path from the file it is in: "../docs/x.md" beside "C:/w/a/README.md" is "C:/w/docs/x.md".
function besides(file, rel) {
  const parts = file.split("/").slice(0, -1);
  for (const p of rel.split("/")) { if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p); }
  return parts.join("/");
}
const decode = text => { try { return decodeURIComponent(text); } catch { return text; } };

function parse(text) {
  const lines = text.split(/\r?\n/), out = [];
  // `from`: the block's first line in the file, counted from 0. `buf` holds the lines since line `bufAt`.
  let buf = [], bufAt = 0;
  // One block per heading section, so a search or the outline can scroll to a section.
  const flush = () => {
    let part = [], from = bufAt;
    const push = next => { const md = part.join("\n"); if (md.trim()) out.push({ kind: "md", md, from }); part = []; from = next; };
    buf.forEach((line, n) => { if (/^#{1,6}\s/.test(line)) push(bufAt + n); part.push(line); });
    push(0); buf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], fence = line.match(/^ {0,3}(```+|~~~+)\s*([^\s`]*)/);
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`), code = [];
      let j = i + 1;
      while (j < lines.length && !close.test(lines[j])) code.push(lines[j++]);
      flush();
      out.push({ kind: "code", lang: fence[2].toLowerCase(), code, from: i });
      i = j;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const head = cells(line), rows = [], from = i;
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(cells(lines[i++]));
      i--;
      flush();
      out.push({ kind: "table", head, rows: rows.map(r => head.map((_h, c) => r[c] ?? "")), from });
      continue;
    }
    if (!buf.length) bufAt = i;
    buf.push(line);
  }
  flush();
  return out;
}

export default class MdView extends View {
  init(_props, cx) {
    this.text = null; this.error = null; this.markdown = /\.(md|markdown)$/i.test(props()?.file ?? ""); this.source = !this.markdown || props()?.source === true; this.code = null;
    this.blocks = []; this.heads = []; this.width = 0;
    this.handle = cx.focus_handle();
    this.finding = false; this.query = ""; this.matches = []; this.at = -1; this.bodyScroll = ScrollHandle.new();
    // The line to show once the text is there (from a "path:12" click or a search result), and the last request seen.
    this.wantLine = props()?.line ?? null; this.wantMark = props()?.mark ?? null; this.gotoAt = 0;
    // The diff against the last commit, shown in place of the text: its rows, or a note when there is none.
    this.showDiff = false; this.diff = null; this.diffNote = "";
    this.outline = false; this.sel = null; this.said = ""; this.more = false;
    // The diff's look, kept for every viewer: { split, ws (ignore whitespace), ctx (index into CONTEXTS) }.
    this.diffOpts = {};
    try { this.outline = localStorage.getItem("outline") === "1"; this.diffOpts = JSON.parse(localStorage.getItem("diff") || "{}"); } catch { /* defaults */ }
    // A review note on the selected lines: the bar is open while `noting`.
    // `noteKept`: the text of a cancelled note, by its lines.
    this.noting = null; this.noteKept = {}; this.noteSaving = false;
    this.noteInput = InputState.new({ placeholder: "Review note, Enter saves (the Review tab lists it)" });
    this.noteInput.on("submit", (_e, cx) => { this.saveNote(cx); cx.notify(); });
    // Go to line (Ctrl+G): "120" or "120:5".
    this.goingTo = false;
    this.lineInput = InputState.new({ placeholder: "Line, or line:column" });
    this.lineInput.on("submit", (_e, cx) => { this.goToLine(this.lineInput.value(), cx); cx.notify(); });
    // File structure of a code file (structure.js), beside the text; its own setting, apart from the Markdown outline.
    this.structure = []; this.structureShown = []; this.structureOn = false; this.inStructure = false;
    try { this.structureOn = localStorage.getItem("structure") === "1"; } catch { /* off */ }
    // ↑↓ in the filter move the picked row, Enter goes there. Opened with Ctrl+F12 it is a popup, as in IntelliJ: it
    // closes after the jump or on Esc; opened with its button it stays.
    this.structPick = 0; this.structureByKey = false;
    this.structureInput = InputState.new({ placeholder: "Filter · ↑↓ and Enter" });
    this.structureInput.on("change", (_e, cx) => { this.filterStructure(); this.structPick = 0; this.structureList.scroll_to_item(0); cx.notify(); });
    this.structureInput.on("submit", (_e, cx) => { const h = this.structureShown[this.structPick] ?? this.structureShown[0]; if (h) this.goToEntry(h); cx.notify(); });
    this.structureInput.on("focus", () => { this.inStructure = true; });
    this.structureInput.on("blur", () => { this.inStructure = false; });
    this.structureList = VirtualListScrollHandle.new(); this.outlineList = VirtualListScrollHandle.new();
    this.findInput = InputState.new({ placeholder: "Find in file" });
    // The editor draws its selection only while it has the keyboard: the counter names the line as you type, and
    // Enter hands the keyboard to the editor at the match (F3 and Shift+F3 go on from there, Esc comes back here).
    this.findInput.on("change", (_e, cx) => { this.query = this.findInput.value(); this.search(); this.go(0); this.fresh = true; cx.notify(); });
    this.findInput.on("submit", (_e, cx) => { this.go(this.fresh ? 0 : 1); this.fresh = false; this.reveal(); cx.notify(); });
    this.findInput.on("focus", () => { this.inFind = true; });
    this.findInput.on("blur", () => { this.inFind = false; });
    // Quick edit (edit.js): the text as read (`raw`, for the save's check) and as last saved, its line ends, and
    // whether the view holds the whole file.
    this.editing = false; this.dirty = false; this.conflict = false; this.asking = false;
    this.draft = null; this.madeAt = Date.now();
    // The file's history and blame (versions.js).
    pastInit(this); this.versionList = VirtualListScrollHandle.new(); this.pastScroll = VirtualListScrollHandle.new(); this.diffScroll = VirtualListScrollHandle.new();
    this.raw = null; this.saved = null; this.crlf = false; this.cut = false;
    // A log reads its end with tail and follows it (log.js).
    this.isLog = isLogFile(props()?.file);
    if (this.isLog) {
      logInit(this);
      if (!checking()) cx.timer.every(1000, cx => pollLog(this, props()?.file, cx));
    }
    // The code editor keeps Ctrl+F for a search of its own that shows nothing here: bound again for what is inside a
    // viewer, by each copy, so that a keymap read anew gets it back.
    cx.bind_keys([{ keystroke: "ctrl-f", action: "md_view_find", context: "MdView > Input" }]);
    this.load(cx);
    this.handle.focus();
    // A theme change: the editors are made again in its colours (an overlay here; a tab in its own timer, below).
    let colours = JSON.stringify(this.syntax());
    const restyled = cx => {
      const now = JSON.stringify(this.syntax());
      if (now === colours || this.editing || window()?.active === false) return;
      colours = now; this.restyle(); cx.notify();
    };
    if (!checking() && props()?.overlay) {
      cx.timer.every(1000, restyled);
    }
    if (checking() || props()?.overlay) return;
    const file = props()?.file;
    // Record which tab this file is in, so a second click shows it instead of opening another.
    if (file) cx.spawn(async cx => {
      for (let i = 0; i < 30 && !register(file, machine()); i++) await cx.sleep(100);
      this.takeKeyboard();
    });
    // One timer, and it works only while this tab is in front: then the theme, the tab names, the place for Back,
    // the edit flag for the tab cap, and the file on disk. When the tab comes to the front or leaves it, the time is
    // noted for the tab cap: shared state is written then only.
    let tick = 0, beat = 0, front = false;
    cx.timer.every(1500, cx => {
      const tab = shared("md-view")?.tabs?.[tabKey(file ?? "", machine())], now = Boolean(tab) && focused()?.tab === tab;
      if (tab && now !== front) setShared("md-view.seen", { ...(shared("md-view.seen") ?? {}), [tab]: Date.now() });
      front = now;
      if (!now) { this.watch?.cancel(); return; }
      restyled(cx);
      nameTabs(file);
      this.here(file, cx, true);
      this.flagEditing();
      if (++beat % 4 === 0 && window()?.active !== false) pastMoved(this, cx);
      // A file here is followed by the watch below; read every 1.5 seconds only when it cannot watch, every 4.5 on
      // another machine (Herdr watches this computer's folders only).
      // A change met while the window was not the active one is read when it is again: the watch tells it only once.
      const missed = this.missed && window()?.active !== false;
      if (missed) this.missed = false;
      if (missed || (machine() ? ++tick % 3 === 0 : !this.watching)) this.followFile(file, cx);
    });
    // Its tab clicked or switched to: the keys work at once, without a click into the file.
    let wasFront = false;
    cx.timer.every(250, () => {
      const tab = shared("md-view")?.tabs?.[tabKey(file ?? "", machine())], now = Boolean(tab) && focused()?.tab === tab;
      if (now && !wasFront && viewerOnly(tab) && Date.now() - (this.tookAt ?? 0) > 600) this.takeKeyboard();
      wasFront = now;
    });
    // The tab in front watches its file's folder and reads the file when a change names it: one watch at a time, of
    // the 64 Herdr shares among all mods. Leaving the front cancels it (the timer above). On Windows the watch takes
    // in every folder below (a build's target/, .git), so a batch is narrowed by the file's name before anything else,
    // and a file in a home folder or a drive's root, always busy, is left to the timed read.
    if (file && !machine()) cx.spawn(async cx => {
      const dir = file.replace(/\\/g, "/").replace(/\/[^/]*$/, ""), me = file.replace(/\\/g, "/").toLowerCase();
      const busy = /^[a-z]:$|^$/i.test(dir) || dir.toLowerCase() === home().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
      const name = me.slice(me.lastIndexOf("/") + 1);
      let folderRead = 0;
      for (let failed = busy ? 3 : 0, gap = true; failed < 3;) {
        if (!front) { gap = true; await cx.sleep(1500); continue; }
        this.watch = watchFolder(dir); this.watching = true;
        // What changed while nothing watched: the tab was behind, or the watch failed.
        if (gap) { gap = false; this.followFile(file, cx); }
        let paths;
        try { paths = await this.watch; failed = 0; } catch { paths = []; failed++; gap = true; await cx.sleep(1500); }
        if (!paths.length) gap = true; // cancelled: the tab left the front
        this.watching = false; this.watch = null;
        // Windows gives the paths as \\?\C:\...: compared without that prefix.
        const seen = paths.filter(p => p.length <= dir.length + 8 || p.toLowerCase().endsWith(name))
          .map(p => p.replace(/\\/g, "/").replace(/^\/\/\?\//, "").toLowerCase());
        // An agent writes a file in bursts: let it finish before reading.
        if (seen.includes(me)) { await cx.sleep(150); this.followFile(file, cx); continue; }
        // The folder itself: too many changes at once to list them. Read, but at most once in 1.5 s.
        if (seen.includes(dir.toLowerCase())) {
          const wait = 1500 - (Date.now() - folderRead);
          if (wait > 0) await cx.sleep(wait);
          folderRead = Date.now(); this.followFile(file, cx);
        }
      }
    });
    // Opened from the Files panel or a link, the keyboard is still there: take it, so Ctrl+F works at once.
    cx.timer.after(300, () => this.takeKeyboard());
    cx.timer.after(900, () => this.takeKeyboard());
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "reload") {
          // Every viewer gets the reload; the line is for the one that shows the named file.
          const want = shared("md-view")?.goto;
          if (want && file && want.path === tabKey(file, machine()) && want.at > this.gotoAt) { this.gotoAt = want.at; this.wantLine = want.line; this.wantMark = want.mark ?? null; }
          // Unsaved edits are never thrown away by a reload: only the line is shown.
          if (this.dirty) { if (this.wantLine) { this.jump(this.wantLine, this.wantMark); this.wantLine = null; } this.asked(cx); cx.notify(); }
          else this.load(cx);
        }
        if (command === "reload" || command === "focus") this.takeKeyboard();
        // Its tab was clicked (the tab row): not in a tab split with a terminal, which may have the keyboard.
        if (command === "tab" && viewerOnly(focused()?.tab)) this.takeKeyboard();
        // Alt+H, from keys.json: every viewer gets it, the one with the keyboard answers.
        if (command === "history" && (this.handle.is_focused() || this.inText || panes().some(p => p.mod === "md-view" && p.pane === focused()?.pane && p.tab === shared("md-view")?.tabs?.[tabKey(file ?? "", machine())]))) this.key({ key: "h", modifiers: { alt: true } }, cx);
        // Find in files opening over this viewer: it gets the selection, or the name under the caret.
        if (command === "selection") this.handOver();
      }
    });
  }

  // Makes this viewer's pane the focused one and gives the view the keyboard.
  takeKeyboard() {
    const file = props()?.file, tab = file ? shared("md-view")?.tabs?.[tabKey(file, machine())] : null;
    if (tab && focused()?.tab !== tab) return; // another tab is in front
    const mine = tab ? panes().find(p => p.tab === tab && p.mod === "md-view") : null;
    if (mine && focused()?.pane !== mine.pane) run("pane.focus", { pane: mine.pane });
    this.tookAt = Date.now();
    this.keyboard();
  }

  // The keyboard to the field that is open, else to the text.
  keyboard() {
    if (this.finding) this.findInput.focus();
    else if (this.goingTo) this.lineInput.focus();
    else if (this.noting) this.noteInput.focus();
    else if (this.inStructure) this.structureInput.focus();
    else if (this.isLog && Date.now() - (this.filterAsked ?? 0) < 1500) this.logFilter.focus();
    else this.backToText();
  }

  // A key pressed on this file in the Files panel: carried out here, once, and never to switch off what shows already.
  asked(cx) {
    const want = shared("md-view.ask");
    if (!want || want.at <= (this.askedAt ?? 0) || Date.now() - want.at > 15000 || want.path !== tabKey(props()?.file ?? "", machine())) return;
    this.askedAt = want.at;
    setShared("md-view.ask", null);
    const [mod, k] = want.key.split("-");
    if (mod === "alt" ? this.past === (k === "b" ? "blame" : "history") : k === "d" ? this.showDiff : k === "f12" && (this.markdown ? this.outline : this.structureOn)) return;
    if (this.isLog && k === "f") this.filterAsked = Date.now();
    // Of a large file the structure is made a moment later: here it is asked for now.
    if (k === "f12" && !this.markdown && !this.structure.length && this.text !== null) this.makeStructure();
    this.key({ key: k, modifiers: { alt: mod === "alt", control: mod === "ctrl" } }, cx);
  }

  syntax() {
    const t = theme();
    return settings()?.dark !== false
      ? { heading: IDEA.heading, strong: IDEA.text, list: IDEA.heading, code: IDEA.code, quote: IDEA.quote, link: IDEA.link,
          keyword: IDEA.heading, string: IDEA.code, comment: IDEA.quote, function: IDEA.link, type: IDEA.text, number: IDEA.number,
          constant: IDEA.constant, boolean: IDEA.heading, variable: IDEA.text, operator: IDEA.text, punctuation: IDEA.text }
      // Every kind is set: one left out takes the editor's built-in dark colour, pale on a light background.
      : { heading: t.ansi4, strong: t.foreground, list: t.ansi5, code: t.ansi2, quote: t.dim, link: t.ansi6,
          keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6,
          boolean: t.ansi5, variable: t.foreground, operator: t.foreground, punctuation: t.foreground, "string.escape": t.ansi6 };
  }

  // An editor keeps the colours it was made with: after a theme change the editors are made again, with the cursor
  // where it was. While editing this waits for the end of the edit, which reads the file again anyway.
  restyle() {
    const syntax = this.syntax();
    if (this.code) {
      const range = this.code.selected_range(), had = this.inText;
      this.code.release(); this.code = null;
      this.editor();
      this.code?.set_selected_range(range);
      if (had) this.backToText();
    }
    for (const b of this.blocks) if (b.state) {
      const range = b.state.selected_range();
      b.state.release();
      b.state = blockState(b, syntax);
      b.state.set_selected_range(range);
    }
  }

  release() {
    this.code?.release(); this.code = null; this.inText = false;
    for (const b of this.blocks) b.state?.release();
    this.matches = []; this.at = -1; this.sel = null;
    this.blocks = []; this.heads = []; this.structure = []; this.structureShown = [];
  }

  load(cx, { force = false } = {}) {
    const file = props()?.file;
    if (!file) { this.error = "No file given"; return; }
    if (this.dirty && !force) { this.say("Unsaved edits: save them (Ctrl+S) or stop editing first", cx); return; }
    if (this.isLog) { if (!checking()) { loadLog(this, file, cx); this.asked(cx); } return; }
    cx.spawn(async cx => {
      try {
        let text, big = null;
        try { text = await readTextFile(file, { on: machine() }); }
        catch (e) {
          if (!/exceeds/i.test(String(e?.message ?? e))) throw e;
          big = await readStart(file, machine());
          text = big.start;
        }
        if (text === null) this.error = "This file is no longer available";
        else if (text.includes("\0")) { this.text = null; this.error = `A program or other binary file${big ? ` (${size(big.bytes)})` : ""} · no text preview`; }
        else if (big) {
          // Only the start: read-only, as any file cut at LIMIT.
          const plainEnds = text.replace(/\r\n/g, "\n");
          this.cut = true; this.raw = null; this.crlf = text.includes("\r\n");
          const whole = plainEnds.lastIndexOf("\n", LIMIT - 1) + 1 || LIMIT; // whole lines only
          this.text = `${plainEnds.slice(0, whole)}\n… (the first ${size(LIMIT)} of ${size(big.bytes)} shown)`; this.saved = this.text; this.error = null;
        }
        // Line ends as "\n" only, so a place in the text is the same place in the editor.
        else {
          const plainEnds = text.replace(/\r\n/g, "\n");
          this.cut = plainEnds.length > LIMIT; this.raw = text; this.crlf = text.includes("\r\n");
          this.text = this.cut ? plainEnds.slice(0, LIMIT) + "\n\n… (file truncated)" : plainEnds; this.saved = this.text; this.error = null;
        }
      } catch (e) {
        this.error = /valid UTF-8/i.test(String(e?.message ?? e)) ? "Not UTF-8 text (another encoding) · this viewer reads UTF-8 only" : `Cannot read this file: ${e?.message ?? e}`;
      }
      // The text's editor is made anew: it gets the keyboard back, or takes it from the frame.
      const had = this.inText || this.handle.is_focused();
      this.release();
      if (this.text !== null) {
        const blocks = this.blocks = this.markdown ? parse(this.text) : [];
        const syntax = this.syntax();
        let made = 0;
        for (const b of blocks) {
          if (b.kind === "table") {
            // Columns as wide as their longest cell, worked out once.
            b.cols = b.head.map((h, i) => Math.max(48, 26 + b.rows.reduce((w, r) => Math.max(w, plain(r[i] ?? "").length * 6.8), plain(h).length * 7.6)));
            if (b.rows.length > BIG_TABLE || b.rows.length * b.head.length > BIG_CELLS) b.scroll = VirtualListScrollHandle.new();
            // The least a column gets: its heading, and where cells wrap (not in a long table) their longest word.
            b.mins = b.head.map((h, i) => Math.max(48, 26 + plain(h).length * 7.6, b.scroll ? 0 : 26 + b.rows.reduce((w, r) => Math.max(w, longest(r[i] ?? "")), 0)));
          }
          if (b.kind !== "code") continue;
          const shown = b.code.slice(0, CODE_MAX_LINES);
          if (b.code.length > CODE_MAX_LINES) shown.push("… (block truncated)");
          b.lines = Math.max(1, shown.length);
          b.shown = shown.join("\n");
          b.state = blockState(b, syntax);
          if (++made % EDITORS_AT_ONCE === 0) { cx.notify(); await cx.sleep(1); if (this.blocks !== blocks) return; }
        }
        // The outline: every heading that starts a section.
        this.blocks.forEach((b, block) => {
          const m = b.kind === "md" ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(b.md.split("\n", 1)[0]) : null;
          if (m) this.heads.push({ level: m[1].length, title: plain(m[2]), block, line: b.from + 1 });
        });
      }
      if (this.source) this.editor();
      if (had) this.backToText();
      if (this.text !== null && !this.markdown && !this.isLog) {
        // Let the editor draw before scanning a large file for an outline that is closed.
        if (this.structureOn || this.text.length < 32000) this.makeStructure();
        else {
          const loaded = this.blocks;
          cx.spawn(async cx => {
            await cx.sleep(16);
            if (this.blocks !== loaded || this.editing) return;
            this.makeStructure();
            if (this.structure.length) cx.notify();
          });
        }
      }
      this.search();
      findDraft(this);
      if (this.showDiff) this.loadDiff(cx);
      if (this.past) loadPast(this, cx);
      this.asked(cx);
      const line = this.wantLine, mark = this.wantMark;
      this.wantLine = null; this.wantMark = null;
      if (line) {
        this.showDiff = false;
        this.jump(line, mark);
        // Once more when the text is on screen: an editor that was never drawn has nowhere to scroll.
        cx.spawn(async cx => { await cx.sleep(300); this.jump(line, mark); cx.notify(); });
      }
      cx.notify();
    });
  }

  // The place this viewer shows, for Back and Forward (open.js): its file and the caret's line, while its tab is in
  // front. Said every 1.5 seconds, and at once before a jump from here.
  here(file = props()?.file, cx = null, timer = false) {
    // A log has no text of its own (log.js keeps its lines) but is a place and a tab all the same.
    if (!file || props()?.overlay || (this.text === null && !this.isLog)) return;
    const tab = shared("md-view")?.tabs?.[tabKey(file, machine())];
    if (!tab || focused()?.tab !== tab) return;
    const capped = shared("md-view.capped");
    if (capped && Date.now() - capped.at < 5000 && cx) {
      setShared("md-view.capped", null);
      this.say(`Closed ${capped.names.join(", ")}: ${TAB_CAP_SHOWN} viewer tabs at most in a space · Ctrl+Alt+← reopens it`, cx, 6000);
    }
    const line = this.isLog ? null : this.source && this.code ? this.caretLine() : this.placeLine ?? null;
    const was = shared("md-view.here"), path = file.replace(/\\/g, "/"), on = machine(), space = focused()?.space ?? null;
    if (was?.path === path && was?.on === on && was?.line === line && was?.space === space) return;
    // From the timer, only a new file or a move of 3 lines or more (what Back tells apart), in an active window:
    // every write re-renders every copy. Before a jump it is said exactly.
    if (timer && (window()?.active === false || (was?.path === path && was?.on === on && was?.space === space && line !== null && was?.line != null && Math.abs(line - was.line) < 3))) return;
    setShared("md-view.here", { path, on, line, space });
  }

  // Tells open.js that this tab must stay (being edited, or a log following its end), so that the tab cap leaves it.
  flagEditing() {
    const tab = shared("md-view")?.tabs?.[tabKey(props()?.file ?? "", machine())], all = shared("md-view.keep") ?? {};
    const keep = this.editing || Boolean(this.isLog && this.log?.follow);
    if (tab && Boolean(all[tab]) !== keep) setShared("md-view.keep", { ...all, [tab]: keep || undefined });
    // The tab row's ✕ (the kit's copy) asks here before it closes a tab that is in this list.
    const open = shared("md-view.unsaved") ?? {}, unsaved = this.editing && this.dirty;
    if (tab && Boolean(open[tab]) !== unsaved) setShared("md-view.unsaved", { ...open, [tab]: unsaved || undefined });
  }

  // Shows the file again when it changed on disk, at the same place: only for the tab in front of an active window,
  // and never over unsaved edits or while editing. A log follows itself (log.js); a file cut at LIMIT is not read.
  async followFile(file, cx) {
    if (this.following || this.isLog || this.editing || this.dirty || this.cut || this.raw === null || this.text === null) return;
    const tab = shared("md-view")?.tabs?.[tabKey(file, machine())];
    if (!tab || focused()?.tab !== tab) return;
    if (window()?.active === false) { this.missed = true; return; }
    this.following = true;
    try {
      const now = await readTextFile(file, { on: machine() }).catch(() => null);
      if (now === null || now === this.raw || this.editing || this.dirty || now.includes("\0")) return;
      const plainEnds = now.replace(/\r\n/g, "\n");
      if (plainEnds.length > LIMIT) { this.load(cx); return; }
      if (this.source && this.code && !this.markdown) {
        // Code: the editor takes the new text in place, so its scroll stays; the caret keeps its line and column.
        const at = this.code.selected_range(), line = this.lineOf(this.text, at.start), col = at.start - (this.text.lastIndexOf("\n", at.start - 1) + 1);
        this.raw = now; this.crlf = now.includes("\r\n"); this.text = plainEnds; this.saved = plainEnds;
        this.code.set_value(plainEnds);
        this.makeStructure();
        const range = this.lineRange(Math.min(line, plainEnds.split("\n").length));
        // The editor takes the new value on its next frame and moves the caret then: the caret is set after that.
        const put = () => { if (range && this.text === plainEnds) { const c = Math.min(range.start + col, range.end); this.code?.set_selected_range({ start: c, end: c }); } };
        put(); await cx.sleep(50); put();
        this.search();
        if (this.showDiff) this.loadDiff(cx);
        if (this.past) loadPast(this, cx);
        cx.notify();
        return;
      }
      // Markdown: read again; the preview keeps its scroll handle, the source puts the caret back on its line.
      if (this.source && this.code && !this.showDiff && !this.past) this.wantLine = this.lineOf(this.text, this.code.selected_range().start);
      this.load(cx);
    } finally { this.following = false; }
  }

  // How many lines the text has, and the caret's line: counted again only when the text or the caret changed.
  lineCount() {
    if (this.counted?.text !== this.text) this.counted = { text: this.text, n: this.text === null ? 1 : this.text.split("\n").length };
    return this.counted.n;
  }
  caretLine() {
    const at = this.code?.selected_range().start ?? 0;
    if (this.caretAt?.text !== this.text || this.caretAt.at !== at) this.caretAt = { text: this.text, at, line: this.text === null ? 1 : this.lineOf(this.text, at) };
    return this.caretAt.line;
  }

  // Where a line of the text starts and ends. `line` counts from 1.
  lineRange(line) {
    let start = 0;
    for (let n = 1; n < line; n++) { const next = this.text.indexOf("\n", start); if (next < 0) return null; start = next + 1; }
    const end = this.text.indexOf("\n", start);
    return { start, end: end < 0 ? this.text.length : end };
  }

  // The line a place in `text` is on, counted from 1.
  lineOf(text, offset) {
    let n = 1;
    for (let i = text.indexOf("\n"); i >= 0 && i < offset; i = text.indexOf("\n", i + 1)) n++;
    return n;
  }

  // Shows a line: selected in the source, or the section of the preview that holds it.
  // Where a jump lands on a line: the marked text when it is there ({ find, ci }), else a caret at the line's first word.
  // A whole line selected would feed Alt+F7 and Ctrl+B that line instead of a name.
  landing(text, start, end, mark) {
    const line = text.slice(start, end);
    if (mark?.find && mark.re) {
      let m = null;
      try { m = new RegExp(mark.find, mark.ci ? "i" : "").exec(line); } catch { /* the caret then */ }
      if (m && m[0]) return { start: start + m.index, end: start + m.index + m[0].length };
    } else if (mark?.find) {
      const at = mark.ci ? line.toLowerCase().indexOf(mark.find.toLowerCase()) : line.indexOf(mark.find);
      if (at >= 0) return { start: start + at, end: start + at + mark.find.length };
    }
    const first = start + Math.max(0, line.search(/\S/));
    return { start: first, end: first };
  }

  jump(line, mark) {
    if (!line || this.text === null) return;
    if (this.past) closePast(this);
    this.placeLine = line;
    if (this.source) {
      this.editor();
      const range = this.lineRange(line);
      if (range) this.code?.set_selected_range(this.landing(this.text, range.start, range.end, mark));
      return;
    }
    let index = -1;
    this.blocks.forEach((b, i) => { if (b.from <= line - 1) index = i; });
    if (index < 0) return;
    this.bodyScroll.scroll_to_item(index);
    const b = this.blocks[index], inner = line - 1 - b.from - 1;
    if (b.kind === "code" && inner >= 0 && inner < Math.min(b.code.length, CODE_MAX_LINES)) {
      let start = 0;
      for (let k = 0; k < inner; k++) start += b.code[k].length + 1;
      b.state?.set_selected_range(this.landing(b.code.join("\n"), start, start + b.code[inner].length, mark));
    }
  }

  // The selected lines { from, to }, counted from 1, or null when nothing is selected.
  selectedLines() {
    if (this.showDiff || this.text === null) return null;
    const span = (text, range, first) => {
      const a = Math.min(range.start, range.end), b = Math.max(range.start, range.end);
      // A selection that ends right after a line end does not reach into the next line.
      return a === b ? null : { from: first + this.lineOf(text, a), to: first + this.lineOf(text, text[b - 1] === "\n" ? b - 1 : b) };
    };
    if (this.source) { const range = this.code?.selected_range(); return range ? span(this.text, range, 0) : null; }
    const picked = this.sel ? this.blocks[this.sel.block] : null;
    if (picked && this.sel.range) return span(picked.md, this.sel.range, picked.from);
    for (const b of this.blocks) if (b.kind === "code") {
      const range = b.state?.selected_range(), lines = range ? span(b.code.slice(0, CODE_MAX_LINES).join("\n"), range, b.from + 1) : null;
      if (lines) return lines;
    }
    return null;
  }

  // For Find in files: the selected text when it is on one line, else the name under the caret (3 letters or more).
  handOver() {
    const file = props()?.file, tab = file ? shared("md-view")?.tabs?.[tabKey(file, machine())] : null;
    if (!tab || focused()?.tab !== tab || this.text === null || this.showDiff) return;
    const sorted = r => [Math.min(r.start, r.end), Math.max(r.start, r.end)];
    let text = "";
    if (this.source && this.code) {
      const [a, b] = sorted(this.code.selected_range());
      text = a < b ? this.text.slice(a, b) : wordAt(this.text, a).word ?? "";
    } else {
      const picked = this.sel ? this.blocks[this.sel.block] : null;
      if (picked && this.sel.range) { const [a, b] = sorted(this.sel.range); text = picked.md.slice(a, b); }
      else for (const b of this.blocks) if (b.kind === "code" && b.state) {
        const [x, y] = sorted(b.state.selected_range());
        if (x < y) { text = b.code.slice(0, CODE_MAX_LINES).join("\n").slice(x, y); break; }
      }
    }
    text = text.trim();
    if (text.includes("\n") || text.length < 3 || text.length > 200) text = "";
    setShared("file-find.selection", { text, at: Date.now() });
  }

  // A short note beside the buttons, gone after a moment.
  say(text, cx, ms = 2600) {
    this.said = text;
    cx.spawn(async cx => { await cx.sleep(ms); if (this.said === text) { this.said = ""; cx.notify(); } });
    cx.notify();
  }

  // Copies the file's path, with the selected lines when there are some: "C:/dir/file.java:12-30".
  copy(cx) {
    const lines = this.selectedLines(), text = reference(props()?.file ?? "", null, lines?.from, lines?.to);
    cx.write_to_clipboard(text);
    this.say(lines ? `Copied path with line${lines.to > lines.from ? "s" : ""} ${lines.from}${lines.to > lines.from ? `-${lines.to}` : ""}` : "Copied path", cx);
  }

  // What "Copy as rich text" copies, as Markdown: the selection or, with none, the whole file. `part` says which.
  richSource() {
    if (this.text === null || this.showDiff || this.isLog) return null;
    const fence = (code, lang) => { const f = "`".repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map(t => t.length + 1))); return `${f}${lang}\n${code}\n${f}`; };
    const sorted = r => r ? [Math.min(r.start, r.end), Math.max(r.start, r.end)] : [0, 0];
    if (!this.markdown) { const [a, b] = sorted(this.code?.selected_range()); return { md: fence(b > a ? this.text.slice(a, b) : this.text, fileLanguage(props()?.file ?? "")), part: b > a }; }
    // A selection that starts after a line's markup ("## ", "- ", "**") or ends before it takes the markup too.
    const widen = (text, a, b) => {
      const ls = text.lastIndexOf("\n", a - 1) + 1, le = text.indexOf("\n", b), end = le < 0 ? text.length : le;
      if (/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)*(?:\[[ xX]\]\s+)?[*_~`]*$/.test(text.slice(ls, a))) a = ls;
      if (/^[*_~`]*\s*$/.test(text.slice(b, end))) b = end;
      return text.slice(a, b);
    };
    if (this.source) { const [a, b] = sorted(this.code?.selected_range()); return b > a ? { md: widen(this.text, a, b), part: true } : { md: this.text, part: false }; }
    const picked = this.sel ? this.blocks[this.sel.block] : null;
    if (picked?.kind === "table") return { md: this.text.split("\n").slice(picked.from, picked.from + picked.rows.length + 2).join("\n"), part: true };
    if (picked?.kind === "md" && this.sel.range) { const [a, b] = sorted(this.sel.range); if (b > a) return { md: widen(picked.md, a, b), part: true }; }
    for (const b of this.blocks) if (b.kind === "code") {
      const [x, y] = sorted(b.state?.selected_range());
      if (y > x) return { md: fence(b.code.slice(0, CODE_MAX_LINES).join("\n").slice(x, y), b.lang), part: true };
    }
    return { md: this.text, part: false };
  }

  copyRich(cx) {
    const src = this.richSource();
    if (!src) { this.say("Nothing to copy here", cx); return; }
    this.say("Copying…", cx);
    cx.spawn(async cx => {
      const error = await copyRich(src.md).catch(e => String(e?.message ?? e));
      this.say(error ? `Cannot copy: ${error}` : src.part ? "Copied the selection as rich text" : "Copied the whole file as rich text", cx);
    });
  }

  // Puts the file, with the selected lines, into the prompt of the agent's terminal in this space.
  send(cx) {
    const lines = this.selectedLines();
    const file = props()?.file ?? "", sent = sendToAgent(cwd => `${reference(file, cwd, lines?.from, lines?.to)} `, cx, file);
    this.say(!sent ? "No terminal in this space to send to" : sent.blocked ? `${paneName(sent.pane)} waits for an answer: the reference is on the clipboard`
      : `Sent ${sent.text.trim()} to ${paneName(sent.pane)}`, cx);
  }

  toggleOutline(byKey = false) {
    if (!this.markdown) { this.toggleStructure(byKey); return; }
    this.outline = !this.outline;
    try { localStorage.setItem("outline", this.outline ? "1" : "0"); } catch { /* not kept */ }
  }

  makeStructure() {
    const lang = structureOf(props()?.file);
    this.structure = lang && !this.cut ? codeStructure(this.text, lang) : [];
    this.filterStructure();
  }

  filterStructure() {
    const q = (this.structureInput.value() ?? "").trim().toLowerCase();
    this.structureShown = q ? this.structure.filter(h => h.title.toLowerCase().includes(q)) : this.structure;
  }

  // Ctrl+F12 opens it with the keyboard in the filter, as IntelliJ's popup; pressed again, it closes.
  toggleStructure(byKey = false) {
    // The key on a docked panel whose filter does not have the keyboard gives it the keyboard; pressed there, it closes.
    if (byKey && this.structureOn && !this.inStructure) {
      const caret = this.source && this.code ? this.caretLine() : 0;
      this.structPick = Math.max(0, this.structureShown.findLastIndex(h => h.line <= caret));
      this.structureList.scroll_to_item(this.structPick);
      this.structureInput.focus();
      return;
    }
    this.structureOn = !this.structureOn;
    // A popup from the key is not remembered for the next code file; the button's choice is.
    this.structureByKey = byKey && this.structureOn;
    if (!this.structureByKey) try { localStorage.setItem("structure", this.structureOn ? "1" : "0"); } catch { /* not kept */ }
    if (this.structureOn) {
      this.showDiff = false; this.structureInput.set_value(""); this.filterStructure();
      // The picked row starts at the caret's entry.
      const caret = this.source && this.code ? this.caretLine() : 0;
      this.structPick = Math.max(0, this.structureShown.findLastIndex(h => h.line <= caret));
      this.structureList.scroll_to_item(this.structPick);
      this.structureInput.focus();
    } else this.backToText();
  }

  goToEntry(h) {
    this.showDiff = false; this.here(); this.jump(h.line);
    if (this.structureByKey) { this.structureOn = false; this.structureByKey = false; }
    this.backToText();
  }

  pickStructure(step) {
    const n = this.structureShown.length;
    if (!n) return;
    this.structPick = Math.max(0, Math.min(n - 1, this.structPick + step));
    this.structureList.scroll_to_item(this.structPick);
  }

  // The keyboard to the text, so that the arrow keys move its caret. What has none (a diff, the history, blame, the
  // preview, a log) leaves it on the frame, whose keys are in key().
  backToText() { if (this.source && this.code && !this.past && !this.showDiff) this.code.focus(); else this.handle.focus(); }

  toggleDiff(cx) {
    if (this.past) closePast(this);
    this.showDiff = !this.showDiff;
    if (this.showDiff) { this.closeFind(); this.diffScroll.scroll_to_item(0); this.loadDiff(cx); } else this.backToText();
  }

  // What changed in this file since the last commit, from git.
  loadDiff(cx) {
    const file = (props()?.file ?? "").replace(/\\/g, "/"), cut = file.lastIndexOf("/"), dir = file.slice(0, cut), name = file.slice(cut + 1);
    this.diff = null; this.diffNote = "Comparing with the last commit…";
    const git = args => exec("git", ["--no-optional-locks", "-c", "core.quotepath=false", ...args], { cwd: dir, on: machine(), timeout: 20000 }).catch(() => null);
    cx.spawn(async cx => {
      let note = "", rows = null;
      const o = this.diffOptions(), top = await repoTop(dir, machine());
      const r = top ? await git([...diffArgs(o), "HEAD", "--", name]) : null;
      // An empty diff is an unchanged file, or one git does not know: only then it is asked which.
      const known = !top || !r ? null : r.stdout.trim() ? { code: 0 } : await git(["ls-files", "--error-unmatch", "--", name]);
      if (!top) note = "This file is not in a git repository";
      else if (!known) note = "git did not answer";
      else if (known.code !== 0) note = "A new file: git has no earlier version to compare with";
      else {
        const lines = r && r.code === 0 ? r.stdout.replace(/\r\n/g, "\n").split("\n") : null, first = lines ? lines.findIndex(l => l.startsWith("@@")) : -1;
        if (!lines) note = "git could not compare this file";
        else if (first < 0) note = r.stdout.trim() ? "A binary file: no text to compare" : o.ignoreSpace ? "Only whitespace changed since the last commit" : "No changes since the last commit";
        else {
          const all = lines.slice(first);
          if (all[all.length - 1] === "") all.pop();
          rows = await build(all, file, async (done, total) => { this.diffNote = `Loading… ${Math.round(done * 100 / total)}%`; cx.notify(); await cx.sleep(1); });
        }
      }
      this.diff = rows; this.diffNote = note;
      cx.notify();
    });
  }

  // Every place the query occurs, in what is shown now: the source, or the preview's blocks.
  search() {
    const q = this.query.toLowerCase(), found = [];
    this.matches = []; this.at = -1;
    if (!q || this.text === null || this.showDiff) return;
    const each = (text, make) => {
      const low = text.toLowerCase();
      for (let i = low.indexOf(q); i >= 0 && found.length < 2000; i = low.indexOf(q, i + q.length)) found.push(make(i, i + q.length));
    };
    if (this.source) each(this.text, (start, end) => ({ start, end }));
    else this.blocks.forEach((b, block) => {
      if (b.kind === "md") each(b.md, (start, end) => ({ block, start, end }));
      else if (b.kind === "code") each(b.code.slice(0, CODE_MAX_LINES).join("\n"), (start, end) => ({ block, code: true, start, end }));
      else [b.head, ...b.rows].forEach((cellsOf, r) => cellsOf.forEach((cell, col) => {
        const shift = r === 0 ? 2 : 0; // a header cell is drawn as **cell**
        each(cell, (start, end) => ({ block, row: r - 1, col, start: start + shift, end: end + shift }));
      }));
    });
    this.matches = found; this.at = found.length ? 0 : -1;
  }

  // The matches of one paragraph or table cell, found once per search rather than in every render: up to 2,000
  // matches, walked for each of hundreds of blocks, cost a render its time in a large file.
  matchesOf(key) {
    if (this.markIndex?.of !== this.matches) {
      const by = new Map();
      this.matches.forEach((m, i) => {
        if (m.code || m.block === undefined) return;
        const k = m.row === undefined ? `p${m.block}` : `t${m.block}:${m.row}:${m.col}`;
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(i);
      });
      this.markIndex = { of: this.matches, by };
    }
    return this.markIndex.by.get(key) ?? [];
  }

  // Moves to the next (1), previous (-1) or current (0) match and brings it into view.
  go(step) {
    const n = this.matches.length;
    if (!n) return;
    this.at = (this.at + step + n) % n;
    const m = this.matches[this.at];
    this.atLine = this.source ? this.lineOf(this.text, m.start) : null;
    if (this.source) this.code?.set_selected_range({ start: m.start, end: m.end });
    else {
      this.bodyScroll.scroll_to_item(m.block);
      if (m.row >= 0) this.blocks[m.block]?.scroll?.scroll_to_item(m.row, "center");
      if (m.code) this.blocks[m.block]?.state?.set_selected_range({ start: m.start, end: m.end });
    }
  }

  // The keyboard to what holds the current match, so that its selection is drawn.
  reveal() {
    const m = this.matches[this.at];
    if (!m) return;
    this.inFind = false;
    if (this.source) this.code?.focus();
    else if (m.code) this.blocks[m.block]?.state?.focus();
  }

  goToLine(value, cx) {
    const m = /^\s*(\d+)(?:\s*[:,]\s*(\d+))?\s*$/.exec(value ?? "");
    if (!m) { this.say("Type a line number, or line:column", cx); return; }
    const lines = this.lineCount(), line = Math.max(1, Math.min(lines, +m[1]));
    this.goingTo = false; this.showDiff = false;
    this.here(); this.jump(line);
    if (m[2] && this.source && this.code) {
      const range = this.lineRange(line), c = range ? Math.min(range.start + Math.max(0, +m[2] - 1), range.end) : null;
      if (c !== null) this.code.set_selected_range({ start: c, end: c });
    }
    this.backToText();
  }
  openFind() { if (this.past) closePast(this); this.showDiff = false; this.finding = true; this.inFind = true; this.findInput.focus(); }
  closeFind() { this.finding = false; this.matches = []; this.at = -1; this.backToText(); }

  // Scrolls what has no caret: a diff, a log, the preview. True when the key was taken.
  scrollKey(k, cx) {
    const dir = { up: -1, pageup: -1, home: -1, down: 1, pagedown: 1, end: 1 }[k];
    if (!dir) return false;
    // A list of equal rows and their height; the preview has no rows.
    const [s, row] = this.isLog ? [this.logScroll, LOG_ROW] : this.past ? [this.past === "history" && this.pastDiff ? this.pastScroll : null, ROW]
      : this.showDiff ? [this.diff ? this.diffScroll : null, ROW] : [this.source || this.text === null ? null : this.bodyScroll, null];
    if (!s) return false;
    if (this.isLog) this.log.follow = k === "end" || dir > 0 && this.log.follow;
    const at = s.offset().y, seen = s.viewport_size().height, end = s.content_size().height - seen, step = row ?? CODE_LINE;
    if (end <= 0) return true;
    const to = Math.max(0, Math.min(end, at + dir * (k.startsWith("page") ? seen - step : k === "home" || k === "end" ? end : step)));
    // A list brings a row to its near edge: the first row of the new place going up, the last going down.
    if (row) { s.scroll_to_item(dir < 0 ? Math.floor(to / row) : Math.ceil((to + seen) / row) - 1); return true; }
    // The preview scrolls to a child only: for a moment it gets an empty one, as high as the view, at the new place.
    const mark = this.scrollMark = { top: to, height: seen };
    s.scroll_to_item(this.blocks.length);
    cx.spawn(async cx => { await cx.sleep(100); if (this.scrollMark === mark) { this.scrollMark = null; cx.notify(); } });
    return true;
  }

  key(e, cx) {
    const k = (e.key ?? "").toLowerCase(), ctrl = e.modifiers?.control || e.modifiers?.platform, shift = e.modifiers?.shift;
    if (k === "f" && ctrl && !shift && this.isLog) this.logFilter.focus();
    else if (k === "f" && ctrl && !shift) { this.openFind(); this.search(); }
    else if (k === "escape" && this.noting) this.cancelNote();
    else if (k === "escape" && this.goingTo) { this.goingTo = false; this.backToText(); }
    else if (k === "escape" && this.inStructure) { if (this.structureByKey) { this.structureOn = false; this.structureByKey = false; } this.backToText(); }
    else if ((k === "down" || k === "up") && this.inStructure) this.pickStructure(k === "down" ? 1 : -1);
    else if (k === "g" && ctrl && !shift && this.text !== null && !this.isLog) { this.goingTo = true; this.lineInput.set_value(""); this.lineInput.focus(); }
    else if (k === "e" && ctrl && !shift && !e.modifiers?.alt) run("mod.open", { name: "recent-files" });
    else if (k === "f4" && ctrl && !shift) this.closeTab();
    else if (k === "s" && ctrl && !shift && this.editing) save(this, cx);
    else if (k === "escape" && this.editing && !this.finding) escapeEdit(this, cx);
    else if (k === "d" && ctrl && this.editing) return; // the editor's own
    else if ((k === "h" || k === "b") && e.modifiers?.alt && !ctrl && !this.isLog) togglePast(this, k !== "b" ? "history" : "blame", cx);
    else if (this.past && !ctrl && !e.modifiers?.alt && pastKey(this, k, cx)) { /* taken */ }
    else if (k === "n" && e.modifiers?.alt && !ctrl) this.startNote(cx);
    else if (k === "b" && ctrl && !shift) { this.here(); this.declaration(cx); }
    else if (k === "f7" && e.modifiers?.alt) { this.here(); this.usages(cx); }
    else if ((k === "left" || k === "right") && ctrl && e.modifiers?.alt) { this.here(); if (!navGo(k === "left" ? -1 : 1)) this.say(k === "left" ? "No place to go back to" : "No place to go forward to", cx); }
    else if (k === "escape" && this.finding && !this.inFind) { this.inFind = true; this.findInput.focus(); }
    else if (k === "escape" && this.finding) this.closeFind();
    else if (k === "f3") { this.go(shift ? -1 : 1); this.fresh = false; this.reveal(); }
    else if (k === "c" && ctrl && e.modifiers?.alt && !shift) this.copyRich(cx);
    else if (k === "c" && ctrl && shift) this.copy(cx);
    else if (k === "v" && ctrl && shift && this.markdown && !this.editing) this.toggle();
    else if (k === "f4" && !ctrl && !this.editing && !this.isLog && !this.cut && this.text !== null) startEdit(this, cx);
    else if (k === "f5" && !ctrl && !this.editing) this.load(cx);
    else if (k === "enter" && ctrl) this.send(cx);
    else if (k === "d" && ctrl && !shift && !this.isLog) this.toggleDiff(cx);
    else if (k === "f12" && ctrl && (this.markdown || this.structure.length)) this.toggleOutline(true);
    else if (!ctrl && !shift && !e.modifiers?.alt && this.scrollKey(k, cx)) { /* taken */ }
    else return;
    cx.stop_propagation?.(); cx.notify();
  }

  // Paints this TextView's matches: all in one color, the current one stronger.
  marked(view, key) {
    if (!this.finding) return view;
    for (const i of this.matchesOf(key)) { const m = this.matches[i]; view = view.highlight_range(m.start, m.end, i === this.at ? FOUND_AT : FOUND); }
    return view;
  }

  editor() {
    if (this.code || this.text === null) return;
    this.code = EditorState.new({ ...this.editorOptions(), readonly: !this.editing, value: this.text });
    this.code.on("focus", () => { this.inText = true; });
    this.code.on("blur", () => { this.inText = false; });
  }

  editorOptions() {
    return { language: this.markdown ? "markdown" : fileLanguage(props()?.file ?? ""), line_numbers: true, soft_wrap: this.markdown, folding: !this.markdown,
      font_family: MONO, font_size: 13, syntax: this.syntax() };
  }

  toggle() {
    if (this.editing) return;
    if (this.past) closePast(this);
    this.showDiff = false;
    this.source = !this.source;
    if (this.source) this.editor();
    this.search(); this.go(0); this.keyboard();
  }

  async close() { this.release(); pastRelease(this); this.versionList?.release?.(); this.pastScroll?.release?.(); this.diffScroll?.release?.(); this.structureInput?.release(); this.structureList?.release?.(); this.outlineList?.release?.(); this.findInput?.release(); this.noteInput?.release(); this.lineInput?.release(); this.logFilter?.release(); }

  // Ctrl+F4 and ✕: unsaved edits are asked about first, as Esc does.
  closeTab() {
    if (this.editing && this.dirty) { this.asking = "close"; this.showDiff = false; return; }
    this.dismiss();
  }

  dismiss() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
    if (id) return;
    // As a tab: the click happens in the shown tab. Close it only when it holds nothing but this viewer.
    const tab = focused()?.tab, inTab = panes().filter(p => p.tab === tab);
    if (tab && inTab.length && inTab.every(p => p.mod === "md-view" && !p.terminal)) run("tab.close", { id: tab });
  }

  // `tip`: what the button does and its key, shown on hover.
  button(id, label, t, onClick, on, tip) {
    return pill(h_flex(), Boolean(on), t).id(id).px(10).h(24).flex_none().cursor_pointer().text_size(12)
      .items_center().hover(s => s.bg(t.hover)).when(Boolean(tip), el => el.tooltip(tip))
      .when(Boolean(onClick), el => el.on_click(onClick)).child(label);
  }

  // The actions used less often, in a menu under "More": each row with its key.
  moreMenu(t) {
    const code = this.source && !this.showDiff && !this.markdown && !this.isLog;
    const items = [
      !this.isLog && !this.showDiff && ["md-rich", "Copy as rich text", "Ctrl+Alt+C", cx => this.copyRich(cx)],
      ["md-copy", "Copy path", "Ctrl+Shift+C", cx => this.copy(cx)],
      !this.showDiff && !this.isLog && ["md-note", "Note on the selected lines", "Alt+N", cx => this.startNote(cx)],
      !this.isLog && !this.editing && ["md-history", "File history", "Alt+H", cx => togglePast(this, "history", cx)],
      !this.isLog && !this.editing && ["md-blame", "Who wrote each line (blame)", "Alt+B", cx => togglePast(this, "blame", cx)],
      code && ["md-decl", "Go to declaration", "Ctrl+B", cx => this.declaration(cx)],
      code && ["md-usages", "Find usages", "Alt+F7", cx => this.usages(cx)],
      !this.editing && ["md-reload", "Reload", "F5", cx => this.load(cx)],
      // The keys that have no button of their own, so that they can be found here.
      this.text !== null && !this.isLog && ["md-goto", "Go to line", "Ctrl+G", () => { this.goingTo = true; this.lineInput.set_value(""); this.lineInput.focus(); }],
      ["md-back", "Back", "Ctrl+Alt+←", cx => { this.here(); if (!navGo(-1)) this.say("No place to go back to", cx); }],
      ["md-forward", "Forward", "Ctrl+Alt+→", cx => { if (!navGo(1)) this.say("No place to go forward to", cx); }],
      ["md-recent", "Recent files", "Ctrl+E", () => run("mod.open", { name: "recent-files" })],
      ["md-close", "Close the tab", "Ctrl+F4", () => this.closeTab()],
    ].filter(Boolean);
    return card(v_flex(), t).w(260).p(4).shadow_md()
      .children(items.map(([id, label, key, act]) => h_flex().id(id).h(28).px(8).gap(12).items_center().rounded(6).cursor_pointer()
        .text_size(12.5).text_color(t.foreground).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.more = false; act(cx); cx.notify(); })
        .child(div().flex_1().child(label)).child(div().text_size(11.5).text_color(t.dim).child(key))));
  }

  table(b, index, c) {
    // A table wider than the view wraps its long cells. One that still does not fit scrolls sideways: its bar is under
    // it and always shown, for the cut columns are not seen otherwise.
    const cols = b.cols, side = `md-tx${index}`;
    const room = Math.max(240, this.width - 60 - (this.outline && this.heads.length ? OUTLINE : 0)), total = cols.reduce((a, w) => a + w, 0);
    const { widths, over } = fit(cols, b.mins, room);
    const frame = (box, note) => over
      ? v_flex().my(8).child(div().id(side).w_full().pb(12).overflow_x_scrollbar().mode("always").child(box)).when(Boolean(note), el => el.child(note))
      : h_flex().my(8).child(box).when(Boolean(note), el => el.child(note));
    // The text of a cut column wraps: in a column of its own, for as the child of a row it stays one line.
    const wraps = (view, i, head) => head || widths[i] >= cols[i] ? view : v_flex().flex_1().min_w(0).child(view);
    const row = (cellsOf, r, head) => h_flex().items_stretch().when(r >= 0 || head, el => el.border_b(1).border_color(c.border))
      .children(cellsOf.map((cell, i) => h_flex().w(widths[i]).flex_none().px(12).py(6).items_center()
        .when(head, el => el.justify_center()).when(i < cellsOf.length - 1, el => el.border_r(1).border_color(c.border))
        .child(cell ? wraps(this.marked(TextView.markdown(`md-t${index}-${r}-${i}`, head ? `**${cell}**` : cell).text_color(c.text).selectable(true)
          .on_link_click((url, cx) => this.follow(url, cx))
          // A selection in a cell stands for the table: "Copy as rich text" copies all of it.
          .on_selection_change(s => { if (s) this.sel = { block: index }; else if (this.sel?.block === index) this.sel = null; }),
          `t${index}:${r}:${i}`), i, head) : div())));
    if (!b.scroll) return frame(v_flex().flex_none().border_t(1).border_l(1).border_r(1).border_color(c.border)
      .child(row(b.head, -1, true)).children(b.rows.map((r, n) => row(r, n, false))));
    // A long table: its rows as plain text, one line each, in a box that scrolls; the heading row stays above. A line
    // does not wrap, so the columns get a little more than the estimate.
    if (total + 16 * cols.length <= room) for (let i = 0; i < widths.length; i++) widths[i] = cols[i] + 16;
    const width = widths.reduce((a, w) => a + w, 0) + 2, id = `md-tv${index}`;
    const line = (cellsOf, n) => h_flex().h(TABLE_ROW).items_stretch().border_b(1).border_color(c.border)
      .when(this.at >= 0 && this.matches[this.at]?.block === index && this.matches[this.at]?.row === n, el => el.bg(c.block))
      .children(cellsOf.map((cell, i) => h_flex().w(widths[i]).flex_none().px(12).items_center().min_w(0)
        .when(i < cellsOf.length - 1, el => el.border_r(1).border_color(c.border))
        .child(div().min_w(0).truncate().child(plain(cell ?? "")))));
    return frame(v_flex().flex_none().w(width).border_t(1).border_l(1).border_r(1).border_color(c.border)
      .child(row(b.head, -1, true))
      .child(div().relative().w_full().h(Math.min(TABLE_BOX, b.rows.length * TABLE_ROW))
        .child(v_virtual_list(id, b.rows.length, TABLE_ROW, n => String(n), range => b.rows.slice(range.start, range.end).map((r, k) => line(r, range.start + k)))
          .track_scroll(b.scroll).size_full())
        .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0())),
      div().pl(10).self_end().text_size(11.5).text_color(theme().dim).child(`${b.rows.length} rows`));
  }

  block(b, index, c) {
    if (b.kind === "table") return this.table(b, index, c);
    // A block whose editor is not made yet takes its place at the same height.
    if (b.kind === "code") return div().my(8).p(12).rounded(4).bg(c.block).when(Boolean(c.edge), el => el.border_1().border_color(c.edge))
      .child(b.state ? Editor.new(b.state).font_family(MONO).text_size(13).w_full().h(b.lines * CODE_LINE + 6) : div().w_full().h(b.lines * CODE_LINE + 6));
    // What is selected in the prose is remembered, so its lines can be copied or sent.
    const view = TextView.markdown(`md-p${index}`, b.md).text_color(c.text).selectable(true).on_link_click((url, cx) => this.follow(url, cx))
      .on_selection_change(s => { if (s) this.sel = { block: index, range: s.range }; else if (this.sel?.block === index) this.sel = null; });
    const shown = this.marked(view, `p${index}`);
    // A section's heading gets room above it, so that it does not sit against the paragraph before.
    const level = index > 0 ? /^(#{1,6})\s/.exec(b.md.trimStart())?.[1].length : 0;
    return level ? div().pt(level <= 2 ? 18 : 12).child(shown) : shown;
  }

  // A link in the preview. A web or mail link goes to the system; a path opens in the viewer, from this file's folder,
  // at "#L40" or at a "#heading" of a Markdown file; "#heading" alone shows that section here.
  follow(url, cx) {
    this.here();
    const file = (props()?.file ?? "").replace(/\\/g, "/"), on = machine() ?? undefined;
    if (/^[a-z][a-z0-9+.-]+:/i.test(url) && !/^file:/i.test(url)) { cx.open_url(url); return; }
    const target = url.replace(/^file:\/\/(localhost)?/i, ""), hash = target.indexOf("#");
    const anchor = hash >= 0 ? decode(target.slice(hash + 1)) : "", rel = decode(hash >= 0 ? target.slice(0, hash) : target);
    if (!rel) { const line = this.text === null ? undefined : headingLine(this.text, anchor); if (line) { this.showDiff = false; this.jump(line); cx.notify(); } return; }
    const path = /^(\/|[a-z]:\/|\/[a-z]:\/)/i.test(rel) ? rel.replace(/^\/([a-z]:\/)/i, "$1") : besides(file, rel);
    const at = /^L(\d+)/.exec(anchor);
    if (at || !anchor || !/\.(md|markdown)$/i.test(path)) { openFile(path, null, at ? Number(at[1]) : undefined, on); return; }
    cx.spawn(async () => {
      const text = await readTextFile(path, on ? { on } : undefined).catch(() => null);
      openFile(path, null, text ? headingLine(text, anchor) : undefined, on);
    });
  }

  // A code file's classes, methods and functions, beside the text: a filter, then only the rows on screen. The entry
  // the caret is in is marked.
  structurePanel(t, c) {
    const rows = this.structureShown, top = rows.reduce((n, h) => Math.min(n, h.level), 9);
    const caret = this.source && this.code ? this.caretLine() : 0;
    let here = -1;
    rows.forEach((h, i) => { if (h.line <= caret) here = i; });
    const tag = { class: ["C", t.accent], method: ["m", t.working ?? t.accent], function: ["f", t.done ?? t.accent] };
    return v_flex().w(OUTLINE).flex_none().min_h(0).border_r(1).border_color(t.border)
      .child(div().flex_none().p(6).child(Input.new(this.structureInput).w_full().h(26).px(8).rounded(7).border_1().border_color(this.inStructure ? t.accent : t.input).bg(t.soft).text_size(12.5).text_color(t.foreground)))
      .child(rows.length === 0
        ? div().px(12).py(6).text_size(12).text_color(t.dim).child("Nothing matches")
        : v_flex().flex_1().min_h(0).relative()
          .child(v_virtual_list("md-structure", rows.length, 24, i => `s${rows[i].line}:${rows[i].title}`,
            range => rows.slice(range.start, range.end).map((h, k) => h_flex().h(24).pl(8 + (h.level - top) * 14).pr(8).gap(6).items_center().rounded(6)
              .when(range.start + k === here, el => el.bg(t.hover))
              // The row ↑↓ picked, while the filter has the keyboard: Enter goes there.
              .when(this.inStructure && range.start + k === this.structPick, el => el.bg(t.selected).border_1().border_color(t.accent))
              .child(div().w(12).flex_none().text_size(11).text_color(tag[h.kind][1]).child(tag[h.kind][0]))
              .child(div().min_w(0).truncate().text_size(12.5).text_color(h.kind === "class" ? c.text : t.muted).child(h.title))))
            .track_scroll(this.structureList).size_full().px(6)
            .on_item_click((key, cx) => { const h = rows.find(r => `s${r.line}:${r.title}` === key); if (h) this.goToEntry(h); cx.notify(); }))
          .child(Scrollbar.vertical("md-structure").absolute().inset_0()));
  }

  // The headings of a Markdown file, beside the text, only the rows on screen; a click shows the section.
  outlinePanel(t, c) {
    const top = this.heads.reduce((n, h) => Math.min(n, h.level), 6);
    return v_flex().w(OUTLINE).flex_none().min_h(0).border_r(1).border_color(t.border)
      .child(v_flex().flex_1().min_h(0).relative()
        .child(v_virtual_list("md-outline", this.heads.length, 25, i => String(i),
          range => this.heads.slice(range.start, range.end).map(h => h_flex().h(25).pl(8 + (h.level - top) * 14).pr(8).items_center().rounded(6).cursor_pointer()
            .text_size(12.5).text_color(h.level === top ? c.text : t.muted).hover(s => s.bg(t.hover))
            .child(div().min_w(0).truncate().child(h.title))))
          .track_scroll(this.outlineList).size_full().p(6)
          .on_item_click((key, cx) => { const h = this.heads[+key]; if (h) { this.showDiff = false; this.jump(h.line); } cx.notify(); }))
        .child(Scrollbar.vertical("md-outline").absolute().inset_0()));
  }

  // The diff, drawn as the Review tab draws one (diff.js): only the rows on screen.
  diffView(t, dark) {
    if (!this.diff) return div().p(16).text_color(t.dim).child(this.diffNote);
    const o = this.diffOptions(), rows = o.split ? this.diff.split : this.diff.unified, colors = palette(t, dark), digits = this.diff.digits;
    const minW = o.split ? 300 : Math.max(300, this.diff.wide * CHAR + (Math.ceil(digits * CHAR) + 10) * 2 + 40);
    return div().flex_1().min_h(0).relative().font_family(MONO).text_size(FONT)
      .child(div().id("md-diff-x").size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(minW).h_full()
          .child(v_virtual_list("md-diff", rows.length, ROW, i => `${o.split ? "s" : "u"}${i}`,
            range => rows.slice(range.start, range.end).map(r => row(r, { t, colors, digits, split: o.split }))).track_scroll(this.diffScroll).size_full())))
      .child(Scrollbar.vertical("md-diff").viewport_from_layout().absolute().inset_0());
  }

  diffOptions() {
    const d = this.diffOpts;
    return { split: d.split === true, ignoreSpace: d.ws === true, context: CONTEXTS[d.ctx ?? 0] ?? 3 };
  }

  // Changes one of the diff's options; the ones git applies load the diff again.
  setDiff(change, cx) {
    const before = this.diffOptions();
    change(this.diffOpts);
    try { localStorage.setItem("diff", JSON.stringify(this.diffOpts)); } catch { /* not kept */ }
    const after = this.diffOptions();
    if (after.ignoreSpace !== before.ignoreSpace || after.context !== before.context) { if (this.past) showVersion(this, cx); else this.loadDiff(cx); }
  }

  // Ctrl+B or Ctrl+click: the declaration of the name under the cursor (goto.js).
  declaration(cx) {
    if (!this.source || !this.code || this.text === null) { this.say("Go to declaration works in the source view", cx); return; }
    const r = this.code.selected_range(), offset = Math.min(r.start, r.end), file = props()?.file ?? "";
    this.say("Looking for the declaration…", cx);
    cx.spawn(async cx => {
      try { this.say(await goToDeclaration(file, this.text, offset, machine()), cx); }
      catch (e) { this.say(`Cannot look it up: ${e?.message ?? e}`, cx); }
    });
  }

  // Alt+F7: the selected text, or the name under the cursor as a whole word, in Find in files.
  usages(cx) {
    if (!this.source || !this.code || this.text === null) { this.say("Find usages works in the source view", cx); return; }
    const r = this.code.selected_range(), a = Math.min(r.start, r.end), b = Math.max(r.start, r.end);
    const picked = b > a && b - a < 120 ? this.text.slice(a, b).trim() : "";
    this.say(findUsages(props()?.file ?? "", this.text, a, picked.includes("\n") ? "" : picked, machine()), cx);
  }

  // The note bar for the selected lines; Enter saves the note under the file's repository and branch. An open one keeps
  // its text and moves to the lines selected now.
  startNote(cx) {
    const lines = this.selectedLines(), file = (props()?.file ?? "").replace(/\\/g, "/");
    if (this.noting) { this.noting = lines ?? this.noting; this.noteInput.focus(); return; }
    if (!lines) { this.say("Select lines first, then Note", cx); return; }
    const pane = focused()?.pane;
    cx.spawn(async cx => {
      const root = await repoTop(file.slice(0, file.lastIndexOf("/")), machine());
      if (!root) { this.say("Not in a git repository: a review note needs one", cx); return; }
      if (this.noting || focused()?.pane !== pane) return;
      this.noting = lines; this.noteInput.set_value(this.noteKept[`${lines.from}-${lines.to}`] ?? ""); this.noteInput.focus();
      cx.notify();
    });
  }

  // Esc and ✕: the text is there again when a note on the same lines is started.
  cancelNote() {
    this.noteKept[`${this.noting.from}-${this.noting.to}`] = this.noteInput.value();
    this.noting = null; this.backToText();
  }

  saveNote(cx) {
    const lines = this.noting, text = this.noteInput.value().trim(), file = (props()?.file ?? "").replace(/\\/g, "/");
    const quote = lines && !this.cut ? quoteOf(this.text, lines.from, lines.to) : undefined;
    if (!lines || this.noteSaving) return;
    if (!text) { this.cancelNote(); return; }
    const dir = file.slice(0, file.lastIndexOf("/")), pane = focused()?.pane;
    this.noteSaving = true;
    // The bar stays until the note is saved: after a failure its text is still there.
    cx.spawn(async cx => { try {
      const root = await repoTop(dir, machine());
      if (!root) { this.say("Not in a git repository: a review note needs one", cx); return; }
      const { branch: at } = await headOf(root, machine()), branch = /^[0-9a-f]{7}$/.test(at) ? "" : at;
      const path = file.toLowerCase().startsWith(root.toLowerCase() + "/") ? file.slice(root.length + 1) : file;
      try {
        const list = await updateNotes(notesKey(root, branch), list => [...list, { id: newId(), path, from: lines.from, to: lines.to, text, at: Date.now(), quote }]);
        this.say(`Note added: ${list.length} for ${branch || "this checkout"} (Ctrl+Shift+D shows them)`, cx);
        delete this.noteKept[`${lines.from}-${lines.to}`];
        this.noting = null;
        if (focused()?.pane === pane) this.backToText();
      } catch (e) { this.say(`Note not saved: ${e?.message ?? e}`, cx); }
    } finally { this.noteSaving = false; } });
  }

  render() {
    const t = theme(), file = props()?.file ?? "", name = file.split(/[\\/]/).pop();
    const dark = settings()?.dark !== false;
    // In a light theme the surface colour can be the page's own: a code block then takes the hover colour and an edge.
    const c = dark ? IDEA : { text: t.foreground, block: t.surface && t.surface !== t.background ? t.surface : t.hover ?? t.surface, border: t.border, edge: t.border };
    const outlined = !this.showDiff && !this.past && (this.markdown ? this.outline && this.heads.length > 0 : this.structureOn && this.structure.length > 0);
    // The tab row's ✕ on a tab with unsaved edits: asked here, once for each click.
    const ask = shared("md-view.close");
    if (ask && ask.at > (this.askedAt ?? this.madeAt) && ask.tab === shared("md-view")?.tabs?.[tabKey(file, machine())]) { this.askedAt = ask.at; this.closeTab(); }
    const main = this.isLog ? logPanel(this, file, t, dark, MONO) : this.past ? pastPanel(this, t, dark, MONO) : this.showDiff ? this.diffView(t, dark)
      : this.text === null
        ? div().p(16).text_color(t.dim).child(this.error || "Loading…")
        : this.source && this.code
          // Ctrl+click: the editor puts the cursor on the name first, then the declaration is looked up.
          ? v_flex().id("md-code").flex_1().min_h(0)
              .on_mouse_down("left", (e, cx) => { if (e.modifiers?.control || e.modifiers?.platform) cx.spawn(async cx => { await cx.sleep(120); this.declaration(cx); cx.notify(); }); })
              .child(Editor.new(this.code).font_family(MONO).text_size(13).flex_1().min_h(0))
          : v_flex().id("md-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.bodyScroll).px(28).py(18).font_family(PROSE).text_size(13).text_color(c.text)
              .children(this.blocks.map((b, i) => this.block(b, i, c)))
              .when(Boolean(this.scrollMark), el => el.child(div().absolute().left(0).w(1).top(this.scrollMark.top).h(this.scrollMark.height)));
    return page(v_flex(), t).id("md-view").size_full().min_h(0).overflow_hidden().text_size(14)
      .key_context("MdView").on_action("md_view_find", (_e, cx) => this.key({ key: "f", modifiers: { control: true } }, cx))
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => { const w = size.width / (settings()?.zoom || 1); if (Math.abs(w - this.width) > 1) { this.width = w; cx.notify(); } })
      .child(h_flex().h(40).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().flex_none().child(this.dirty ? `${name} ●` : name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(machine() ? `${machine()}: ${file}` : file))
        .when(Boolean(this.said), el => el.child(div().flex_none().max_w(340).truncate().text_size(12).text_color(t.accent).child(this.said)))
        .when(this.markdown && this.heads.length > 0, el => el.child(this.button("md-outline-toggle", "Outline", t, (_e, cx) => { this.toggleOutline(); cx.notify(); }, this.outline,
          "The headings, beside the text · Ctrl+F12")))
        .when(!this.markdown && this.structure.length > 0, el => el.child(this.button("md-structure-toggle", "Structure", t, (_e, cx) => { this.toggleStructure(); cx.notify(); }, this.structureOn,
          "Classes, methods and functions, beside the text · Ctrl+F12")))
        .when(this.markdown, el => el.child(this.button("md-toggle", this.source ? "Preview" : "Source", t, (_e, cx) => { this.toggle(); cx.notify(); }, false,
          `${this.source ? "Show the rendered Markdown" : "Show the Markdown source"} · Ctrl+Shift+V`)))
        .when(!this.isLog, el => el.child(this.button("md-diff-toggle", "Diff", t, (_e, cx) => { this.toggleDiff(cx); cx.notify(); }, this.showDiff,
            "Changes since the last commit · Ctrl+D"))
          .child(this.button("md-find", "Find", t, (_e, cx) => { if (this.finding) this.closeFind(); else { this.openFind(); this.search(); } cx.notify(); }, this.finding,
            "Find in this file · Ctrl+F, next F3, previous Shift+F3")))
        .when(!this.isLog && !this.cut && this.text !== null, el => el.child(this.button("md-edit", this.editing ? "Done" : "Edit", t,
          (_e, cx) => { if (this.editing) escapeEdit(this, cx); else startEdit(this, cx); cx.notify(); }, this.editing,
          this.editing ? "Stop editing · Esc" : "Edit the file here · F4, save with Ctrl+S")))
        .child(this.button("md-send", `Send to ${agentWord(agentPane(file))}`, t, (_e, cx) => this.send(cx), false, "The file, with the selected lines, into the agent's prompt (Ctrl+Enter)"))
        .child(Popover.new("md-more").anchor("top_right").open(this.more)
          .on_open_change((open, cx) => { this.more = open; cx.notify(); })
          .trigger(this.button("md-more-button", "More ▾", t, null, this.more, "Copy, note, go to line, Back and Forward, recent files, close"))
          .content(this.moreMenu(t)))
        .child(this.button("md-close", "✕", t, (_e, cx) => { this.closeTab(); cx.notify(); }, false, "Close (Ctrl+F4)")))
      // While editing: what Ctrl+S and Esc do, and the questions a refused save or Esc with edits ask.
      .when(this.editing && !this.showDiff, el => el.child(h_flex().h(34).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .bg(this.conflict || this.asking ? t.blocked + "22" : t.accent + "14")
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.conflict || this.asking ? t.foreground : t.dim).child(
          this.conflict ? "The file changed on disk since it was read: saving would overwrite that change."
            : this.asking === "close" ? "Close the tab and drop the unsaved edits?"
            : this.asking ? "Stop editing and drop the unsaved edits?"
              : `Editing${this.dirty ? " · unsaved edits" : ""} · Ctrl+S saves · Esc stops`))
        .when(!this.conflict && !this.asking, el => el.child(this.button("md-save", "Save", t, (_e, cx) => save(this, cx), this.dirty)))
        .when(this.conflict, el => el
          .child(this.button("md-save-anyway", "Save anyway", t, (_e, cx) => save(this, cx, true)))
          .child(this.button("md-drop-reload", "Reload, keep my edits", t, (_e, cx) => reloadKeeping(this, cx), false, "Shows the file as it is now; Restore brings your edits back")))
        .when(this.asking, el => el
          .when(this.asking === "close", el => el.child(this.button("md-save-close", "Save and close", t, (_e, cx) => save(this, cx, false, () => { this.asking = false; this.dismiss(); }), true)))
          .child(this.button("md-drop", "Drop edits", t, (_e, cx) => { const closing = this.asking === "close"; stopEdit(this, cx); if (closing) this.dismiss(); }))
          .child(this.button("md-keep", "Keep editing", t, (_e, cx) => { this.asking = false; this.code?.focus(); cx.notify(); }, true)))))
      // Edits a closed tab left behind.
      .when(Boolean(this.draft) && !this.editing && !this.showDiff, el => el.child(h_flex().h(34).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border).bg(t.accent + "14")
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(
          `Unsaved edits from ${new Date(this.draft?.at ?? 0).toLocaleString()} were kept${this.draft?.base !== this.raw ? "; the file has changed since" : ""}.`))
        .child(this.button("md-draft-restore", "Restore", t, (_e, cx) => { restoreDraft(this, cx); cx.notify(); }, true))
        .child(this.button("md-draft-drop", "Drop", t, (_e, cx) => { dropDraft(this); cx.notify(); }))))
      // The diff's own switches, under the buttons while it shows.
      .when(this.showDiff, el => { const o = this.diffOptions(); return el.child(h_flex().h(32).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().text_size(12).text_color(t.dim).child("Against the last commit"))
        .child(this.button("md-diff-split", o.split ? "Side by side" : "Unified", t, (_e, cx) => { this.setDiff(d => { d.split = !d.split; }, cx); cx.notify(); }))
        .child(this.button("md-diff-ws", "Ignore whitespace", t, (_e, cx) => { this.setDiff(d => { d.ws = !d.ws; }, cx); cx.notify(); }, o.ignoreSpace))
        .child(this.button("md-diff-ctx", o.context > 1000 ? "Whole file" : `Context ${o.context}`, t,
          (_e, cx) => { this.setDiff(d => { d.ctx = ((d.ctx ?? 0) + 1) % CONTEXTS.length; }, cx); cx.notify(); }, o.context > 3))); })
      .when(Boolean(this.noting), el => el.child(h_flex().h(36).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().text_size(12).text_color(t.dim).child(`Note on line${this.noting.to > this.noting.from ? `s ${this.noting.from}-${this.noting.to}` : ` ${this.noting.from}`}`))
        .child(Input.new(this.noteInput).flex_1().h(26).px(8).rounded(7).border_1().border_color(t.accent).bg(t.soft).text_size(12.8).text_color(t.foreground))
        .child(this.button("md-note-save", "Save", t, (_e, cx) => { this.saveNote(cx); cx.notify(); }, true))
        .child(this.button("md-note-cancel", "✕", t, (_e, cx) => { this.cancelNote(); cx.notify(); }))))
      .when(this.goingTo, el => el.child(h_flex().h(36).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().text_size(12).text_color(t.dim).child(`Go to line (1–${this.lineCount()})`))
        .child(Input.new(this.lineInput).w(160).h(26).px(8).rounded(7).border_1().border_color(t.accent).bg(t.soft).text_size(12.8).text_color(t.foreground))
        .child(this.button("md-line-go", "Go", t, (_e, cx) => { this.goToLine(this.lineInput.value(), cx); cx.notify(); }, true))
        .child(this.button("md-line-cancel", "✕", t, (_e, cx) => { this.goingTo = false; this.backToText(); cx.notify(); }))))
      .when(this.finding, el => el.child(h_flex().h(36).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(Input.new(this.findInput).w(280).h(26).px(8).rounded(7).border_1().border_color(t.input).bg(t.soft).text_size(12.8).text_color(t.foreground))
        .child(div().min_w(70).flex_none().text_size(12).text_color(this.query && !this.matches.length ? t.blocked : t.dim)
          .child(this.matches.length ? `${this.at + 1} of ${this.matches.length}${this.atLine ? ` · line ${this.atLine}` : ""}` : this.query ? "No results" : ""))
        .child(this.button("md-find-prev", "↑", t, (_e, cx) => { this.go(-1); cx.notify(); }))
        .child(this.button("md-find-next", "↓", t, (_e, cx) => { this.go(1); cx.notify(); }))
        .child(this.button("md-find-close", "✕", t, (_e, cx) => { this.closeFind(); cx.notify(); }))))
      // With the outline open the text sits in a column of its own beside it, laid out as it is alone.
      .child(outlined
        ? h_flex().flex_1().min_h(0).items_stretch().child(this.markdown ? this.outlinePanel(t, c) : this.structurePanel(t, c)).child(v_flex().flex_1().min_w(0).min_h(0).child(main))
        : main);
  }
}

guard(MdView);
