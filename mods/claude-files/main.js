// A lazy file browser for the focused pane's folder, with bounded read-only previews.
// Cloned from files: also reveals and marks the files Claude Code just created or changed (see RECENT), opens files
// in viewer tabs, and on a right-click offers to copy a path or send it to the agent.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, pickFolder, settings, window, props, home, checking, shared, setShared, openOverlay, closeOverlay, run, notify, nextCommand, layout } from "herdr";
import { theme, page, guard } from "./style.js";
import { openFile, openReview, navGo, reference, sendToAgent, paneName, agentPane, agentWord } from "./open.js";
import { core } from "./core.js";
import { headOf, homeOf, repoTop, repoState, watching, gitBin } from "./repo.js";
import { labels, trashName, reveal, copyItem, trash } from "./actions.js";

// Whether a Files panel is on screen: a hidden panel keeps its copy and its timers, which need not read anything until
// it shows again. From the layout with the person's clicks (a hidden column, the other child of a stack); a panel
// opened in a tab counts when its tab is the one shown. A layout without the panel counts as shown.
function panelShown() {
  const walk = (node, shown) => {
    if (!node || typeof node !== "object") return null;
    if (node.hidden) shown = false;
    if (node.content?.mod === "claude-files") return shown;
    let found = null;
    for (const child of Array.isArray(node.children) ? node.children : []) {
      const at = walk(child, shown && (node.type !== "stack" || !node.active || node.active === child.id));
      if (at) return true;
      if (at === false) found = false;
    }
    return found;
  };
  let inLayout = null;
  try { inLayout = walk(layout(), true); } catch { return true; }
  if (inLayout !== false) return true;
  const tab = focused()?.tab;
  return Boolean(tab && panes().some(p => p.tab === tab && p.mod === "claude-files"));
}

// The folder of the terminal looked at last in each space: kept while an md-view tab is shown. Before any was looked
// at (after a start on a viewer tab) it is the folder of a terminal the space has.
const lastTerminals = new Map();
const terminalFolder = space => {
  const last = lastTerminals.get(space?.id);
  if (last) return last;
  const tabs = new Set((space?.tabs ?? []).map(t => t.id)), pane = panes().find(p => p.terminal && p.cwd && tabs.has(p.tab));
  return pane ? { cwd: pane.cwd, on: space?.machine ?? null } : null;
};
// The file in the shown md-view tab, if that is what is focused.
function viewed(f) {
  if (!f?.tab || f.terminal) return null;
  const state = shared("md-view");
  return state?.files?.[f.tab] ?? Object.entries(state?.tabs ?? {}).find(([, id]) => id === f.tab)?.[0] ?? null;
}
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const file = pane?.terminal ? null : viewed(f);
  if (file) {
    // The machine the viewed file is on (md-view's .machines), null for this computer.
    const fileOn = shared("md-view")?.machines?.[f.tab] ?? null;
    // Stay in the terminal's folder when the file is under it or under a folder added beside it, else show the
    // file's own folder.
    const path = file.replace(/\\/g, "/"), at = norm(path), last = terminalFolder(space);
    const keep = last && (last.on ?? null) === fileOn && [last.cwd, ...(fileOn ? [] : rootsOf())].some(root => at.startsWith(norm(root) + "/"));
    return { cwd: keep ? last.cwd : path.slice(0, path.lastIndexOf("/")), on: fileOn, space: space?.id, file: path };
  }
  const cwd = pane?.cwd || f?.cwd || space?.folder;
  if (cwd && (pane?.terminal || f?.terminal)) lastTerminals.set(space?.id, { cwd, on });
  return { cwd, on, space: space?.id };
}
const key = () => { const { cwd, on, space } = location(); return JSON.stringify({ cwd, on, space }); };
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
// File types, told apart as in an IDE: a tinted glyph from icons/ or a short colored label.
const glyph = (icon, color) => ({ icon: `icons/${icon}.svg`, color }), label = (text, color) => ({ text, color });
const TYPES = {
  java: glyph("java", "#e8894a"), kt: glyph("kotlin", "#a97bff"), kts: glyph("kotlin", "#a97bff"), py: glyph("python", "#5a9fd4"),
  go: glyph("go", "#00add8"), rb: glyph("ruby", "#e0575b"), php: glyph("php", "#8892bf"), lua: glyph("lua", "#6c8cd5"), scala: glyph("scala", "#e0575b"),
  sh: glyph("shell", "#89d051"), bash: glyph("shell", "#89d051"), ps1: glyph("shell", "#5a9fd4"), bat: glyph("shell", "#c9a227"), cmd: glyph("shell", "#c9a227"),
  tf: glyph("terraform", "#8f63d9"), tfvars: glyph("terraform", "#8f63d9"), hcl: glyph("terraform", "#8f63d9"),
  js: label("JS", "#e8d44d"), mjs: label("JS", "#e8d44d"), cjs: label("JS", "#e8d44d"), jsx: label("JS", "#e8d44d"),
  ts: label("TS", "#4a9eea"), tsx: label("TS", "#4a9eea"),
  json: label("{}", "#d9b74a"), jsonc: label("{}", "#d9b74a"),
  xml: label("<>", "#e8894a"), xsd: label("<>", "#e8894a"), xsl: label("<>", "#e8894a"), wsdl: label("<>", "#e8894a"), bpmn: label("<>", "#5fb85f"),
  html: label("<>", "#e5673d"), htm: label("<>", "#e5673d"), jsp: label("<>", "#e5673d"), ftl: label("<>", "#e5673d"), ftlh: label("<>", "#e5673d"), jspf: label("<>", "#e5673d"), xhtml: label("<>", "#e5673d"), vue: label("<>", "#42b883"),
  css: label("#", "#4a9eea"), scss: label("#", "#d6719f"), less: label("#", "#4a9eea"),
  md: label("M\u2193", "#56a8f5"), markdown: label("M\u2193", "#56a8f5"), txt: label("T", "#9aa0a8"), log: label("\u2261", "#9aa0a8"),
  yaml: label("Y", "#d96b6b"), yml: label("Y", "#d96b6b"), toml: label("T", "#d96b6b"), properties: label("P", "#9aa0a8"), ini: label("P", "#9aa0a8"), conf: label("P", "#9aa0a8"), env: label("P", "#c9a227"),
  sql: label("SQ", "#f0a030"), drl: label("DR", "#d96b6b"), rptdesign: label("RP", "#4a9eea"), rptlibrary: label("RP", "#4a9eea"), csv: label("CS", "#5fb85f"), xlsx: label("XL", "#5fb85f"), xls: label("XL", "#5fb85f"),
  pdf: label("PD", "#e5484d"), doc: label("W", "#4a9eea"), docx: label("W", "#4a9eea"),
  png: label("\u25a3", "#b48ead"), jpg: label("\u25a3", "#b48ead"), jpeg: label("\u25a3", "#b48ead"), gif: label("\u25a3", "#b48ead"), svg: label("\u25a3", "#d9b74a"), ico: label("\u25a3", "#b48ead"),
  zip: label("Z", "#b5a642"), jar: label("Z", "#e8894a"), war: label("Z", "#e8894a"), gz: label("Z", "#b5a642"), tar: label("Z", "#b5a642"),
  class: label("C", "#6b7280"), lock: label("L", "#6b7280"), pem: label("K", "#c9a227"), key: label("K", "#c9a227"), fmw: label("FM", "#e8894a"),
};
const NAMES = [
  [/^dockerfile/i, glyph("docker", "#2f9bea")], [/^docker-compose.*\.ya?ml$/i, glyph("docker", "#2f9bea")], [/^pom\.xml$/i, glyph("mvn", "#e0575b")],
  [/^\.git(ignore|attributes|modules)$/i, glyph("git", "#f05032")], [/^\.gitlab-ci\.yml$/i, glyph("glab", "#fc6d26")],
  [/^package(-lock)?\.json$/i, glyph("npm", "#e0575b")], [/^(claude|agents)(\.local)?\.md$/i, glyph("claude", "#d97757")], [/^makefile$/i, glyph("make", "#9aa0a8")],
];
// Folders by role, with an IDE's colors: sources blue, tests green, resources yellow, build output orange.
const FOLDERS = [
  [/(^|\/)src\/main\/(java|kotlin|scala|groovy)$/i, "#4a9eea"], [/(^|\/)src\/test\/(java|kotlin|scala|groovy)$/i, "#5fb85f"],
  [/(^|\/)src\/(main|test)\/resources$/i, "#d9b74a"], [/(^|\/)src\/main\/webapp$/i, "#4a9eea"],
  [/(^|\/)(target|build|out|dist|node_modules|\.gradle|\.mvn|logs?)$/i, "#d9773a"],
  [/(^|\/)(tests?|__tests__|e2e)$/i, "#5fb85f"], [/(^|\/)(docs?|documentation)$/i, "#56a8f5"],
  [/(^|\/)\.(idea|vscode|git|github|gitlab|claude|superpowers|playwright-mcp)$/i, "#6b7280"],
];
const folderColor = path => FOLDERS.find(([re]) => re.test(path))?.[1] ?? null;
const fileType = name => NAMES.find(([re]) => re.test(name))?.[1] ?? TYPES[name.includes(".") ? name.split(".").pop().toLowerCase() : ""] ?? null;
// A Claude Code hook lists the files it created or changed here: [{ path, at, kind: "new" | "edit" }], newest last.
const RECENT_DIR = () => `${home()}/.claude/run/herdr-recent`, RECENT = () => `${RECENT_DIR()}/recent.json`;
const FRESH_MS = 30 * 60 * 1000;
const norm = path => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
// Forward slashes and none at the end, but for the root of a drive or of the file system: "D:" alone is not the root.
// A log opens in the log viewer, which has no diff, history or blame (isLogFile in md-view/log.js).
const LOG = /\.(log|out)$|\.log\.[\w.-]+$/i;
const slashes = path => { const p = path.replace(/\\/g, "/").replace(/\/+$/, ""); return !p || /^[a-z]:$/i.test(p) ? `${p}/` : p; };
const stored = name => { try { return JSON.parse(localStorage.getItem(name) ?? "null"); } catch { return null; } };
const message = e => String(e?.message ?? e);
// How long after a refresh the next one waits while changes keep coming: 1 s, doubling to 8 s. A change after a rest is
// read at once, and what came last is read when it has been quiet for a moment.
const FLOOR = 1000, QUIET = 300, REST = 3000;
function changeDue(context, now) {
  if (!context.dirtyAt || now < context.watchAt) return false;
  const since = now - (context.readAt ?? 0);
  return since >= FLOOR << (context.hurry ?? 0) || (since >= FLOOR && now - (context.changedAt ?? 0) >= QUIET);
}
// A root row with its branch line under the path.
const ROOT_H = 54;
// Puts a folder's listing into a tree, unless it is the one there: the rows are made again after every set.
function keep(entries, path, list) {
  if (!entries.has(path) || JSON.stringify(entries.get(path)) !== JSON.stringify(list)) entries.set(path, list);
}
// The letters of Herdr's own Changes panel: U a conflict, D deleted, A new (untracked too), else M.
// A root's branch line: the branch, and how many files under the root git sees changed.
function rootChanges(repo, tree, base) {
  const n = changedIn(tree.marks ?? {}).get(base) ?? 0;
  return `${repo.branch || "git"}${n ? ` · ${n} changed` : ""}`;
}
// How many changed files each folder holds, at any depth: worked out once per git status read (a tree's marks are a
// new object each time), by the refresh and not in a render, which has 50 ms.
const counted = new WeakMap();
function changedIn(marks) {
  let out = counted.get(marks);
  if (out) return out;
  out = new Map();
  for (const key of Object.keys(marks)) {
    for (let i = key.lastIndexOf("/"); i > 0; i = key.lastIndexOf("/", i - 1)) { const dir = key.slice(0, i); out.set(dir, (out.get(dir) ?? 0) + 1); }
  }
  counted.set(marks, out);
  return out;
}
const markOf = xy => xy.includes("U") || xy === "AA" || xy === "DD" ? "U" : xy.includes("D") ? "D" : xy === "??" || xy.includes("A") ? "A" : "M";
// The folders added to the panel belong to the space and are kept under its id. Up to 1.2.2 they were kept under the
// space's start folder, which several spaces can have: such a list is what the space's own list starts from.
const project = () => spaces().find(s => s.active)?.id ?? "";
// The lists of all spaces: read from localStorage once, in init, and written from here. A read in a task that has
// waited can come back empty (seen some 60 ms after a switch to a viewer tab), and location() is asked from tasks.
let kept = null;
const allRoots = () => kept ??= stored("roots") ?? {};
// The same lists for the search dialogs (file-find), which cannot read this panel's storage.
const publishRoots = () => setShared("claude-files.roots", allRoots());
// The terminal's own folders removed from each space's panel, as norm() paths. Read once, as the lists above.
let hiddenKept = null;
const allHidden = () => hiddenKept ??= stored("hidden") ?? {};
const rootsOf = () => {
  const all = allRoots(), space = spaces().find(s => s.active);
  return (all[space?.id ?? ""] ?? all[norm(space?.folder || "")] ?? []).map(slashes);
};
// An added folder as a tree. `changes` counts what its watch saw since the tree was read last.
// `tops` holds its folders whose listing has a .git: the tops of repositories.
// The rows are worked out again only after the tree changed (at 5,000 rows that took up to 33 ms of the 50 ms a render
// has): each map and set they come from counts its changes here. Shared by the panel's copies, which costs a copy no
// more than a needless recount.
let treeVersion = 0;
class TreeMap extends Map {
  constructor(items) { super(items); treeVersion++; }
  set(k, v) { treeVersion++; return super.set(k, v); }
  delete(k) { treeVersion++; return super.delete(k); }
  clear() { treeVersion++; super.clear(); }
}
class TreeSet extends Set {
  constructor(items) { super(items); treeVersion++; }
  add(v) { treeVersion++; return super.add(v); }
  delete(v) { treeVersion++; return super.delete(v); }
  clear() { treeVersion++; super.clear(); }
}

const added = (root, folders) => ({ root, entries: new TreeMap(), folders: new TreeSet(folders), pending: new Set(), marks: {}, tops: new Set(), dueAt: 0, watchAt: 0, changes: 0, extra: true });
// Herdr keeps 64 folder watches for all mods together: the first added folders get one, the rest wait for the timer.
const WATCHED = 8;
// An added folder that only holds repositories: so many of the open ones are asked for their git status.
const REPOS = 8;

// Windows: PowerShell takes half a second or more to start, for every folder listed. The `ls` that comes with Git
// starts in about 30 ms and lists many folders in one run; PowerShell stays as the way when it is not there.
// Only what was found is kept here, never a lookup still under way: the copies of this panel share this module, and
// Herdr drops a copy's running work when the copy closes, so another copy would wait for it for ever.
// undefined: not looked for yet; null: not there.
let lsPath;
async function findLs() {
  if (lsPath !== undefined) return lsPath;
  let found = null;
  try {
    const bin = await gitBin();
    if (bin === null) return null;
    const ls = bin ? `${bin}/ls.exe` : null;
    if (ls && (await exec(ls, ["--version"], { timeout: 5000 })).code === 0) found = ls;
  } catch { return null; } // not kept: a dropped lookup is tried again
  return lsPath = found;
}
// Listings read ahead of a click, or kept from a folder that was closed: { entries, at } by path. Shown at once,
// then read again.
const ahead = new Map();
// Listings one run has just read for a refresh: each is taken once, within two seconds.
const batch = new Map();
const byKind = (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name);
const localWindows = on => !on && window()?.platform === "windows" && !settings()?.wsl;

// Lists folders in one run of ls: a Map of path to entries, without the paths that cannot be listed. null: no ls.
async function listMany(paths) {
  // Small expansions are cheaper through the worker. Keep the single ls for large read-ahead batches.
  if (!paths.length) return new Map();
  if (paths.length <= 12) {
    const lists = await Promise.all(paths.map(path => core("list", path)));
    if (lists.every(list => Array.isArray(list?.entries))) {
      return new Map(paths.map((path, i) => {
        const entries = lists[i].entries.map(([name, dir]) => ({ name, dir }));
        entries.git = lists[i].git;
        return [path, entries];
      }));
    }
  }
  const ls = await findLs();
  if (!ls) return null;
  const out = new Map(), files = new Map();
  for (let i = 0; i < paths.length; i += 40) {
    const part = paths.slice(i, i + 40), wanted = new Set(part);
    let r;
    try { r = await exec(ls, ["-1ApL", "--", ...part], { timeout: 20000 }); } catch { return null; }
    // One folder comes without its name above the list, several come each under "<path>:".
    let current = part.length === 1 && (r.stdout || r.code !== 2) ? part[0] : null;
    if (current) out.set(current, []);
    for (const line of r.stdout.split("\n")) {
      const name = line.endsWith("\r") ? line.slice(0, -1) : line;
      if (!name) continue;
      if (part.length > 1 && name.endsWith(":") && wanted.has(name.slice(0, -1))) { current = name.slice(0, -1); out.set(current, []); continue; }
      if (!current) continue;
      // Not shown, but it says the folder is the top of a repository (a .git file for a worktree or a submodule).
      if (name === ".git/" || name === ".git") { out.get(current).git = true; continue; }
      // Every folder is kept and one file more than is shown: the cut comes later, after folders are put first.
      const list = out.get(current), dir = name.endsWith("/"), seen = files.get(current) ?? 0;
      if (dir ? list.length < TOTAL : seen <= PER_FOLDER) list.push(dir ? { name: name.slice(0, -1), dir } : { name, dir });
      if (!dir) files.set(current, seen + 1);
    }
  }
  return out;
}

// Reads folders before they are clicked, so that they open at once. Nobody waits for it.
// `readingAt` is a time and not a flag: a run that Herdr dropped must not keep the next ones out.
let readingAt = 0;
async function readAhead(paths) {
  const now = Date.now(), due = paths.filter(p => !(ahead.get(norm(p))?.at > now - 5000)).slice(0, 120);
  if (now - readingAt < 3000 || !due.length) return false;
  readingAt = now;
  try {
    const got = await listMany(due);
    if (ahead.size > 3000) ahead.clear();
    // Only a closed folder's repository shows before the folder is opened.
    let shown = false;
    for (const [path, entries] of got ?? []) {
      const key = norm(path), repo = entries.git ? await headOf(path, null) : null;
      if (JSON.stringify(repo) !== JSON.stringify(ahead.get(key)?.repo ?? null)) shown = true;
      ahead.set(key, { entries, repo, at: Date.now() });
    }
    return shown;
  } catch { return true; /* the click reads it then */ } finally { readingAt = 0; }
}
// One run lists these folders for the refresh that is about to ask for each of them.
async function listAhead(paths) {
  const got = await listMany(paths).catch(() => null), at = Date.now();
  for (const [path, had] of batch) if (at - had.at > 2000) batch.delete(path);
  for (const [path, entries] of got ?? []) batch.set(path, { entries, at });
}

async function directory(path, on) {
  if (localWindows(on)) {
    const had = batch.get(path);
    batch.delete(path);
    if (had && Date.now() - had.at < 2000) return had.entries;
    const got = await listMany([path]);
    if (got) {
      if (!got.has(path)) throw new Error("Cannot list this folder");
      return got.get(path);
    }
  }
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && { printf "g\\0.git\\0"; continue; }; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === "g") out.git = true;
    else out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  }
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    // A copy opened as the right-click menu (see pressRight) is only that.
    if (props()?.menu) { this.asMenu = true; return; }
    this.handle = cx.focus_handle(); this.typed = ""; this.typedAt = 0;
    // Delete asks through Herdr's confirm dialog, which runs "claude-files.delete": the panel whose request it is acts.
    // "focus" comes from pane.go (Alt+arrows) or the palette: the keyboard works the tree then (keys()).
    if (!checking()) cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") { this.handle.focus(); if (!this.picked) this.keys({ key: "home" }, cx); cx.notify(); continue; }
        // Alt+H, from keys.json, on the row picked.
        // Ctrl+-, which Herdr has for a smaller window.
        if (command === "fold") { this.keys({ key: "-", modifiers: { control: true } }, cx); continue; }
        if (command === "history") { if (this.picked) this.keys({ key: "h", modifiers: { alt: true } }, cx); continue; }
        if (command !== "delete") continue;
        const ask = shared("claude-files")?.trash;
        if (!ask || ask.to !== this.panelId || Date.now() - ask.at > 120000) continue;
        setShared("claude-files", { ...(shared("claude-files") ?? {}), trash: null });
        const failed = await trash(ask.abs, ask.dir).catch(e => String(e?.message ?? e));
        notify({ title: failed ? `Not deleted: ${failed}` : `${ask.abs.split("/").pop()} is in ${trashName()}`, level: failed ? "warning" : "info", timeout: 5000 });
        cx.notify();
      }
    });
    this.saved = new Map();
    this.entries = new TreeMap(); this.folders = new TreeSet(); this.pending = new Set(); this.marks = {};
    this.recent = new Map(); this.wrote = { here: [], there: [], on: null, at: 0, text: null, reading: false }; this.dismissed = new Set(); this.revealKey = null; this.revealIndex = -1; this.needScroll = false;
    this.lastReveal = Date.now(); this.scroll = VirtualListScrollHandle.new();
    // `picked`: the only selected row; `lastClick` tells a double-click; `panelId` names this copy to
    // the menu it opens.
    this.picked = null; this.lastClick = null; this.panelId = `${Date.now()}:${Math.random()}`;
    // Folders added beside the terminal's own, each a tree of its own; `shut` holds the roots folded away.
    this.extras = []; this.extrasFor = null; this.extrasAt = 0; this.opened = new Map(); allRoots(); allHidden(); this.shut = new TreeSet(stored("shut") ?? []);
    this.refresh(cx);
    cx.timer.every(500, cx => { this.answer(cx); this.refreshIfDue(cx); this.recentThere(cx); this.publishPick(); });
    if (checking()) return;
    cx.spawn(async cx => {
      // The turn hook writes beside recent.json (turns, background, its index copies): only a change of recent.json
      // itself, or a batch too large to list (the folder), reads it again.
      for (let read = true; ;) {
        if (read) await this.loadRecent(cx);
        try {
          const paths = await watchFolder(RECENT_DIR());
          read = !paths.length || paths.some(p => /recent\.json$/i.test(p) || /herdr-recent[\\/]?$/i.test(p));
        } catch { await cx.sleep(5000); read = true; }
      }
    });
  }

  async loadRecent(cx) {
    let list;
    try { list = JSON.parse(await readTextFile(RECENT()) || "[]"); } catch { return; }
    if (!Array.isArray(list)) return;
    this.wrote.here = list; this.markRecent();
    // A new file is brought into view; a changed one is only marked, or the tree would jump at every edit.
    const newest = list.reduce((a, e) => e?.path && e.kind !== "edit" && e.at > (a?.at ?? this.lastReveal) ? e : a, null);
    if (newest) { this.lastReveal = newest.at; this.reveal(newest.path, cx); }
    this.extrasAt = 0;
    cx.notify();
  }

  // The marks: what the agents here wrote, and those on the space's machine.
  markRecent() {
    const now = Date.now(), { here, there, on } = this.wrote;
    this.recent = new Map([...here, ...(on && on === this.on ? there : [])]
      .filter(e => e?.path && now - e.at < FRESH_MS && !this.dismissed.has(`${norm(e.path)}@${e.at}`))
      .map(e => [norm(e.path), { at: e.at, edit: e.kind === "edit" }]));
  }

  // The same list on the space's machine, where the kit's hooks run too (install --hooks-only). It cannot be watched
  // from here: read every five seconds while the panel is seen.
  recentThere(cx) {
    const on = this.on, w = this.wrote, now = Date.now();
    if (!on || w.reading || (w.on === on && now - w.at < 5000) || !this.panelShown || window()?.active === false) return;
    w.reading = true;
    cx.spawn(async cx => {
      try {
        const where = await homeOf(on), text = where ? await readTextFile(`${where}/.claude/run/herdr-recent/recent.json`, { on }).catch(() => null) : null;
        const first = w.on !== on, same = !first && text === w.text;
        w.on = on; w.at = Date.now(); w.text = text;
        if (same || on !== this.on) return;
        let list = [];
        try { list = JSON.parse(text || "[]"); } catch { return; }
        if (!Array.isArray(list)) return;
        const seen = first ? Infinity : Math.max(0, ...w.there.map(e => e?.at ?? 0));
        w.there = list; this.markRecent();
        // What came since the last look is brought into view, as here; what was there before is only marked.
        const newest = list.reduce((a, e) => e?.path && e.kind !== "edit" && e.at > (a?.at ?? seen) ? e : a, null);
        if (newest) this.reveal(newest.path, cx, on);
        // The folders are listed there every 30 seconds: now at once.
        if (!first && this.context) this.context.pollAt = 0;
        cx.notify();
      } finally { w.reading = false; }
    });
  }

  // The terminal's own folder as a tree, like an added one.
  main() { return { root: this.root, entries: this.entries, folders: this.folders, marks: this.marks, repo: this.repo, main: true }; }

  // The added folders of this space, from the saved list. A tree already loaded is kept.
  syncExtras() {
    const key = project(), list = rootsOf();
    // The open folders of the space that is left are kept, as they are for the terminal's own tree.
    if (this.extrasFor !== null && this.extrasFor !== key) this.opened.set(this.extrasFor, new Map(this.extras.map(x => [x.root, x.folders])));
    const opened = this.opened.get(key);
    const next = list.map(root => (this.extrasFor === key && this.extras.find(x => x.root === root)) || added(root, opened?.get(root)));
    for (const tree of this.extras) if (!next.includes(tree)) this.unwatch(tree);
    this.extras = next; this.extrasFor = key; this.extrasAt = 0;
    publishRoots();
  }
  saveExtras() {
    // An empty list is kept too: without it the list of the start folder would come back.
    const all = allRoots();
    all[this.extrasFor] = this.extras.map(x => x.root);
    localStorage.setItem("roots", JSON.stringify(all));
    publishRoots();
  }

  addFolder(cx) {
    cx.spawn(async cx => {
      let picked = null;
      try { picked = await pickFolder({ prompt: "Add a folder to the Files panel" }); } catch (e) { this.error = message(e); }
      if (picked) this.addRoot(picked);
      cx.notify();
    });
  }
  addRoot(picked) {
    const root = slashes(picked);
    if (this.extrasFor !== project()) this.syncExtras();
    if (norm(root) === norm(this.root ?? "")) this.hideMain(false);
    else if (!this.extras.some(x => norm(x.root) === norm(root))) {
      this.extras.push(added(root));
      this.saveExtras();
    }
    this.fold(root, false);
    this.extrasAt = 0;
  }
  removeFolder(tree, cx) {
    this.unwatch(tree);
    this.extras = this.extras.filter(x => x !== tree);
    this.saveExtras();
    cx.notify();
  }
  // Whether the terminal's own folder is removed from this space's panel.
  mainHidden() {
    return Boolean(this.root) && (allHidden()[project()] ?? []).includes(norm(this.root));
  }
  // Removes the terminal's own folder from this space's panel, or shows it again. Removed, it is not read or watched.
  hideMain(hide) {
    const all = allHidden(), space = project(), root = norm(this.root ?? "");
    if (!root || hide === this.mainHidden()) return;
    const list = (all[space] ?? []).filter(r => r !== root);
    if (hide) list.push(root);
    if (list.length) all[space] = list; else delete all[space];
    localStorage.setItem("hidden", JSON.stringify(all));
    const context = this.context;
    if (!context) return;
    if (hide) { context.watch?.pending?.cancel(); context.watch = null; this.limited = false; }
    else { context.catchUp = true; context.pollAt = 0; }
  }
  // Folds a root away or opens it.
  fold(root, shut) {
    const was = this.shut.has(norm(root));
    if (shut) this.shut.add(norm(root)); else this.shut.delete(norm(root));
    // A folded folder is not watched; opened again, it is read at once.
    if (was !== shut) for (const tree of this.extras) if (norm(tree.root) === norm(root)) { if (shut) this.unwatch(tree); else tree.dueAt = 0; }
    localStorage.setItem("shut", JSON.stringify([...this.shut]));
  }

  async loadIn(tree, path) {
    const entries = await directory(path ? under(tree.root, path) : tree.root, null);
    if (!this.extras.includes(tree) || (path && !tree.folders.has(path))) return;
    keep(tree.entries, path, [...entries].sort(byKind).slice(0, PER_FOLDER));
    if (entries.length > PER_FOLDER) tree.limited = true;
    if (entries.git) tree.tops.add(path); else tree.tops.delete(path);
  }
  // What a refresh can change in an added folder, as one text to compare (looks() is the same for the main tree).
  looksOf(tree) {
    return JSON.stringify([[...tree.entries.entries()], [...tree.folders], [...tree.tops], tree.marks, tree.repo, tree.error, tree.limited, tree.loaded]);
  }

  // The open folders of a tree that are the top of a repository, the highest first.
  reposIn(tree) {
    const tops = [];
    for (const path of [...tree.tops].filter(p => p && tree.folders.has(p)).sort((a, b) => a.split("/").length - b.split("/").length)) {
      if (tops.length >= REPOS) break;
      if (!tops.some(top => path.startsWith(top + "/"))) tops.push(path);
    }
    return tops;
  }

  // An added folder is watched like the terminal's own, so that a change shows at once. The timer stays: a watch
  // can be refused, and only the first few folders get one.
  // A whole drive is not watched: every file written on it would wake the panel.
  watchExtra(tree, cx) {
    if (tree.watch || /^([a-z]:)?\/$/i.test(tree.root) || this.extras.filter(x => x.watch).length >= WATCHED) return;
    const watch = tree.watch = { eye: watching(tree.root) };
    cx.spawn(async cx => {
      try {
        while (tree.watch === watch) {
          watch.pending = watchFolder(tree.root);
          const paths = await watch.pending;
          if (tree.watch !== watch) return;
          // Nothing changed: the watch was taken back. Not asked again at once.
          if (!paths.length) { await cx.sleep(1000); continue; }
          if (!watch.eye.changed(paths) && !this.showsIn(tree, paths)) continue;
          if (!tree.changes) tree.changedAt = Date.now();
          tree.changes += 1;
          this.refreshIfDue(cx);
        }
      } catch { watch.eye.end(); if (tree.watch === watch) tree.watch = null; }
    });
  }
  unwatch(tree) {
    tree.watch?.pending?.cancel(); tree.watch?.eye.end();
    tree.watch = null; tree.changes = 0;
  }

  // Lists the added folders again, and their git marks: when a watch saw a change or the folder's time has come, and
  // not more often than its git status allows.
  refreshExtras(cx) {
    for (const tree of this.extras) {
      const now = Date.now(), changed = tree.changes > 0 && now >= tree.watchAt;
      if (tree.loading || (now < tree.dueAt && !changed && !tree.again) || this.shut.has(norm(tree.root))) continue;
      tree.loading = true; tree.again = false;
      // Changes that follow one another are answered at a growing distance: a folder that never rests (a drive, a
      // build's output) must not be read all the time.
      tree.hurry = changed && tree.changedAt - (tree.doneAt ?? 0) < 3000 ? Math.min((tree.hurry ?? 0) + 1, 4) : 0;
      const seen = tree.changes, before = tree.loaded ? this.looksOf(tree) : null, version = treeVersion;
      cx.spawn(async cx => {
        const started = Date.now();
        let spent = 0;
        try {
          this.watchExtra(tree, cx);
          if (localWindows(null)) await listAhead(["", ...tree.folders].map(path => path ? under(tree.root, path) : tree.root));
          tree.limited = false;
          for (const path of ["", ...tree.folders]) {
            if (!this.extras.includes(tree)) return;
            // A folder inside that went away is closed; the root going away is the tree's error.
            try { await this.loadIn(tree, path); }
            catch (e) { if (!path) throw e; tree.folders.delete(path); tree.entries.delete(path); }
          }
          if (before === null || treeVersion !== version) cx.notify();
          if (localWindows(null)) { const paths = this.closed(tree); cx.spawn(async cx => { if (await readAhead(paths)) cx.notify(); }); }
          const marks = {};
          const read = async at => {
            const state = await repoState(at, null, cx);
            if (state?.behind) spent = 1000;
            for (const [xy, path] of state?.files.slice(0, TOTAL) ?? []) marks[norm(under(at, path))] = markOf(xy);
          };
          const top = await repoTop(tree.root);
          tree.inRepo = Boolean(top);
          tree.repo = top ? await headOf(top, null) : null;
          if (top) await read(top);
          // No repository around the folder: the open folders that are one are asked, each for itself.
          else await Promise.all(this.reposIn(tree).map(path => read(under(tree.root, path))));
          changedIn(marks);
          tree.marks = marks; tree.error = null;
        } catch { tree.error = "Cannot open this folder"; tree.entries = new TreeMap(); tree.marks = {}; }
        finally {
          const done = Date.now(), took = done - started;
          tree.loading = false; tree.loaded = true; tree.doneAt = done;
          // What the watch saw while the tree was read is read once more.
          if (tree.changes === seen) tree.changes = 0; else tree.changedAt = done;
          // A watched folder shows its changes through the watch: the timer is only a safety check then.
          tree.dueAt = done + (tree.watch ? 60000 : Math.max(10000, Math.min(60000, 5 * took)));
          // A slow git status is not asked for again at once, as for the terminal's own folder.
          tree.watchAt = done + Math.max(500 << tree.hurry, spent < 500 ? 0 : Math.min(60000, 5 * spent));
          if (before === null || this.looksOf(tree) !== before) cx.notify();
        }
      });
    }
  }

  // Opens the folders down to a file under the shown root and scrolls to it.
  reveal(abs, cx, on = null) {
    const root = this.root, context = this.context;
    if (!root || on !== (this.on ?? null)) return;
    const base = norm(root), target = norm(abs);
    // The added folders are this computer's.
    if (on && !target.startsWith(base + "/")) return;
    if (!target.startsWith(base + "/") || this.mainHidden()) return this.revealIn(this.extras.find(x => target.startsWith(norm(x.root) + "/")), abs, cx);
    const parts = abs.replace(/\\/g, "/").slice(base.length + 1).split("/");
    this.revealKey = target; this.needScroll = true;
    this.fold(root, false);
    if (this.file && norm(under(root, this.file)) === target) { this.show(this.file, cx); return; }
    cx.spawn(async cx => {
      let prefix = "";
      try {
        await this.loadFolder("", context);
        for (const part of parts.slice(0, -1)) {
          // The listing's spelling: paths from a click or a hook may differ in case.
          const real = (this.entries.get(prefix) ?? []).find(e => e.dir && e.name.toLowerCase() === part.toLowerCase())?.name ?? part;
          prefix = prefix ? `${prefix}/${real}` : real;
          this.folders.add(prefix);
          await this.loadFolder(prefix, context);
          if (!this.current(context)) return;
        }
      } catch {}
      cx.notify();
    });
  }

  revealIn(tree, abs, cx) {
    if (!tree) return;
    const parts = abs.replace(/\\/g, "/").slice(norm(tree.root).length + 1).split("/");
    this.revealKey = norm(abs); this.needScroll = true;
    this.fold(tree.root, false);
    cx.spawn(async cx => {
      let prefix = "";
      try {
        await this.loadIn(tree, "");
        for (const part of parts.slice(0, -1)) {
          const real = (tree.entries.get(prefix) ?? []).find(e => e.dir && e.name.toLowerCase() === part.toLowerCase())?.name ?? part;
          prefix = prefix ? `${prefix}/${real}` : real;
          tree.folders.add(prefix);
          await this.loadIn(tree, prefix);
        }
      } catch {}
      cx.notify();
    });
  }

  refreshIfDue(cx) {
    // Reading the layout costs a little: asked once a second at most.
    const now0 = Date.now();
    if (!(now0 < this.shownUntil)) { this.panelShown = panelShown(); this.shownUntil = now0 + 1000; }
    const active = window()?.active !== false && this.panelShown, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    context.watch?.eye.beat();
    for (const x of this.extras) x.watch?.eye?.beat();
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active) return;
    const now = Date.now();
    if (!this.on && this.extras.length && (now >= this.extrasAt || this.extras.some(x => x.changes))) { this.extrasAt = now + 2000; this.refreshExtras(cx); }
    if (this.loading) return;
    if (context.catchUp || changeDue(context, now) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel(); context.watch?.eye.end();
    const watch = { root, eye: watching(root) }, cwd = context.cwd;
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            const now = Date.now();
            // A change in an ignored folder that is not open here is nothing to this panel.
            if (!watch.eye.changed(paths) && !this.shows(paths, cwd)) continue;
            context.dirtyAt = now + 1; context.changedAt = now;
            this.refreshIfDue(cx);
            // Looked at again right when it may be read, not at the timer's next half second.
            const wait = Math.max(QUIET, (context.readAt ?? 0) + FLOOR - now) + 10;
            if (!(context.wakeAt > now)) {
              context.wakeAt = now + wait;
              cx.spawn(async cx => { await cx.sleep(wait); this.refreshIfDue(cx); });
            }
          }
        }
      } catch {
        watch.eye.end();
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // Whether a changed path is in a folder that is open in a tree.
  shows(paths, cwd) { return this.showsIn({ root: cwd, folders: this.folders }, paths); }
  showsIn(tree, paths) {
    const base = norm(tree.root), open = new Set([...tree.folders].map(p => p.toLowerCase()));
    return paths.some(p => {
      const at = norm(p.replace(/^[\\/]{2}\?[\\/]/, ""));
      if (!at.startsWith(base + "/")) return false;
      const rel = at.slice(base.length + 1), cut = rel.lastIndexOf("/");
      return cut < 0 ? rel !== ".git" : open.has(rel.slice(0, cut));
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    keep(this.entries, path, [...entries].sort(byKind).slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.selectedKey = null; this.waitingForRow = null; this.picked = null; this.lastClick = null; this.pendingPick = null;
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new TreeMap(); this.folders = new TreeSet(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.repo = undefined; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (this.extrasFor !== project()) this.syncExtras();
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    // No folder, or one removed from the panel: nothing to read until that changes.
    if (!cwd || this.mainHidden()) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      if (context.watch) { context.watch.pending?.cancel(); context.watch.eye.end(); context.watch = null; }
      this.limited = false;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    context.catchUp = false;
    // With a live watch the timer is only a safety check.
    context.watchAt = now + 10000; context.pollAt = now + (context.watch ? 60000 : 30000);
    // Changes that follow one another are answered at a growing distance.
    context.hurry = context.dirtyAt && now - (context.readAt ?? 0) < REST << (context.hurry ?? 0) ? Math.min((context.hurry ?? -1) + 1, 3) : 0;
    context.readAt = now;
    const before = visiting ? null : this.looks();
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        // The whole repository is watched, not only the folder shown: a commit changes the marks too.
        const top = await repoTop(cwd, on);
        if (!this.current(context)) return;
        this.watch(top ?? cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        if (localWindows(on)) await listAhead(["", ...this.folders].map(path => path ? under(cwd, path) : cwd));
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        if (visiting) cx.notify();
        if (localWindows(on)) { const paths = this.closed(this.main()); cx.spawn(async cx => { if (await readAhead(paths)) cx.notify(); }); }
        const repo = top ? await headOf(top, on) : null;
        if (!this.current(context)) return;
        const marks = {};
        this.repo = repo;
        const state = top ? await repoState(top, on, cx) : null;
        if (!this.current(context)) return;
        for (const [xy, path] of state?.files.slice(0, TOTAL) ?? []) marks[norm(under(top, path))] = markOf(xy);
        context.watchAt = Date.now() + (state?.behind ? 5000 : 0);
        if (context.dirtyAt <= dirtyAtListing && !state?.behind) context.dirtyAt = 0;
        changedIn(marks);
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = message(e); }
      finally {
        if (this.context === context) this.loading = false;
        // Every redraw of a mod costs the window a frame: none when the refresh found what is shown.
        if (before === null || this.looks() !== before) cx.notify();
      }
    });
  }

  // What a refresh can change in the view, as one text to compare.
  looks() {
    return JSON.stringify([[...this.entries.entries()], this.marks, this.repo, this.error, this.limited]);
  }

  // The closed folders in sight, as paths on disk: all of a tree, or those right under one folder of it.
  closed(tree, under_ = null) {
    const out = [];
    for (const [prefix, entries] of tree.entries) {
      if (under_ !== null && prefix !== under_) continue;
      for (const entry of entries) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.dir && !tree.folders.has(path)) out.push(under(tree.root, path));
      }
    }
    return out;
  }

  toggle(tree, path, cx) {
    const local = !(tree.main && this.on);
    if (tree.folders.has(path)) {
      for (const folder of [...tree.folders]) if (folder === path || folder.startsWith(path + "/")) {
        // Kept, so that opening it again shows at once.
        if (local && tree.entries.has(folder)) {
          const key = norm(under(tree.root, folder)), previous = ahead.get(key);
          ahead.set(key, { entries: tree.entries.get(folder), repo: previous?.repo ?? null, at: Date.now() });
        }
        tree.folders.delete(folder);
        tree.entries.delete(folder);
      }
    } else {
      tree.folders.add(path);
      const pending = tree.main ? this.pending : tree.pending;
      // What is known of the folder shows at once; the listing read now replaces it.
      const known = local && !tree.entries.has(path) ? ahead.get(norm(under(tree.root, path))) : null;
      if (known) tree.entries.set(path, [...known.entries].sort(byKind).slice(0, PER_FOLDER));
      if ((known || !tree.entries.has(path)) && !pending.has(path)) {
        const context = this.context;
        pending.add(path);
        cx.spawn(async cx => {
          try {
            await (tree.main ? this.loadFolder(path, context) : this.loadIn(tree, path));
            if (!tree.main && tree.loaded && !tree.inRepo && tree.tops.has(path)) { tree.again = true; this.extrasAt = 0; }
          }
          catch (e) { if (!tree.main || this.current(context)) this.error = message(e); }
          finally { if (!tree.main || this.context === context) pending.delete(path); cx.notify(); }
          if (local && localWindows(null)) { const paths = this.closed(tree, path); cx.spawn(async cx => { await readAhead(paths); cx.notify(); }); }
        });
      }
    }
    cx.notify();
  }

  // A file opens in an md-view tab, also one on another machine (the viewer reads it there).
  // `ask`: a key of the viewer to carry out on it there.
  open(tree, path, cx, ask = null) {
    const abs = under(tree.root, path).replace(/\\/g, "/"), key = norm(abs);
    if (this.recent.has(key)) { this.dismissed.add(`${key}@${this.recent.get(key).at}`); this.recent.delete(key); }
    openFile(abs, location().space ?? undefined, undefined, tree.main ? this.on ?? undefined : undefined, undefined, { ask });
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const shownKey = norm(under(this.root, path));
    if (this.recent.has(shownKey)) { this.dismissed.add(`${shownKey}@${this.recent.get(shownKey).at}`); this.recent.delete(shownKey); }
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // The tree as plain rows, top to bottom. Elements are made later and only for the rows on screen (see render):
  // Herdr stops a render that runs longer than about 50 ms, and a few hundred rows of elements already do.
  flatten() {
    const trees = [this.main(), ...(this.on ? [] : this.extras)];
    const key = [treeVersion, this.revealKey, this.error, this.loading, this.root, this.on, this.recent.size, this.mainHidden(),
      ...trees.flatMap(t => [t.root, t.entries, t.folders, t.repo === undefined ? 0 : t.repo?.branch ?? null, t.error, t.loaded])];
    if (this.flat && this.flat.key.length === key.length && this.flat.key.every((v, i) => v === key[i])) { this.revealIndex = this.flat.revealIndex; return this.flat.rows; }
    const rows = this.flattenNow();
    this.flat = { key, rows, revealIndex: this.revealIndex };
    return rows;
  }

  flattenNow() {
    const out = [], reveal = this.revealKey;
    this.revealIndex = -1;
    const walk = (tree, base, prefix, depth) => {
      for (const entry of tree.entries.get(prefix) ?? []) {
        if (out.length >= TOTAL || depth > 40) return;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = entry.dir && tree.folders.has(path);
        if (reveal && reveal.length === base.length + 1 + path.length && reveal === `${base}/${path.toLowerCase()}`) this.revealIndex = out.length;
        out.push({ key: `${tree.root}|${path}`, tree, path, entry, depth, open, h: 28 });
        if (open) walk(tree, base, path, depth + 1);
      }
    };
    const add = tree => {
      const shut = this.shut.has(norm(tree.root));
      // A root has a third line, its branch or "no git", once that is known.
      out.push({ key: `${tree.root}|`, tree, path: "", root: true, shut, h: tree.repo === undefined ? 40 : ROOT_H });
      if (shut) return;
      walk(tree, norm(tree.root), "", 1);
      const empty = !tree.entries.get("")?.length;
      const note = tree.main ? this.error || (empty ? (this.loading ? "Loading files…" : "No files") : null)
        : tree.error || (empty ? (tree.loaded ? "No files" : "Loading files…") : null);
      // "?" cannot be in a file's name, so this key is no file's.
      if (note) out.push({ key: `${tree.root}|?note`, note, h: 28 });
    };
    const hidden = this.mainHidden();
    if (!hidden) add(this.main());
    // The added folders: on this computer only, and not the terminal's own folder twice.
    if (!this.on) for (const tree of this.extras) if (norm(tree.root) !== norm(this.root)) add(tree);
    // A removed terminal's folder can be shown again from the last row.
    if (hidden) out.push({ key: "?show", show: true, h: 28 });
    return out;
  }

  icon(entry, path, t) {
    const type = entry.dir ? null : fileType(entry.name);
    if (type?.icon) return svg(type.icon).size(14).flex_none().text_color(type.color);
    if (type?.text) return h_flex().w(14).h(14).flex_none().justify_center().items_center().text_size(type.text.length > 1 ? 8.5 : 11).font_bold().text_color(type.color).child(type.text);
    return svg(`mods/claude-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color((entry.dir && folderColor(path)) || t.muted);
  }

  // One row on screen. No handlers here: a virtual list takes its clicks as a whole (press, pressRight).
  row(item, t) {
    if (item.show) {
      const picked = this.picked === item.key, cursor = picked && this.handle.is_focused(), name = slashes(this.root ?? "").split("/").pop() || this.root;
      return div().h(28).px(6).child(h_flex().id("show-main").size_full().pl(8).pr(8).items_center().rounded(7).cursor_pointer().text_size(12).text_color(t.dim)
        .when(!picked, el => el.hover(s => s.bg(t.hover).text_color(t.foreground))).when(picked, el => el.bg(t.selected)).when(cursor, el => el.border_1().border_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().child(`Show ${name} again`)));
    }
    if (item.note) return h_flex().h(28).pl(40).pr(12).items_center().text_size(12).text_color(t.dim).child(div().min_w(0).truncate().child(item.note));
    // Only the selected row gets a background. Dots and filename colours show agent activity.
    const { tree, path } = item, picked = this.picked === item.key, cursor = picked && this.handle.is_focused();
    if (item.root) {
      // A root: the folder's name, its full path in small type under it, and whether it is a git repository (its
      // branch) or a plain folder. Nothing while that is not known yet.
      const root = tree.root, base = norm(root), name = slashes(root).split("/").pop() || root, repo = tree.repo;
      const inside = item.shut ? [...this.recent].filter(([k]) => k.startsWith(base + "/")).map(([, v]) => v) : [];
      const dot = inside.some(v => !v.edit) ? t.accent : inside.length ? t.ansi4 : null;
      return div().h(repo === undefined ? 40 : ROOT_H).px(6).child(h_flex().id(`root-${root}`).size_full().pl(8).pr(8).gap(7).items_center().rounded(7).cursor_pointer().when(!picked, el => el.hover(s => s.bg(t.hover))).when(picked, el => el.bg(t.selected)).when(cursor, el => el.border_1().border_color(t.accent))
        .child(svg(`mods/claude-files/chevron-${item.shut ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(svg("mods/claude-files/folder.svg").size(15).flex_none().text_color(repo ? t.accent : t.muted))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().font_semibold().child(name))
          .child(div().truncate().text_size(10.5).text_color(picked ? t.muted : t.dim).child(`${tree.main && this.on ? `${this.on}: ` : ""}${slashes(root)}`))
          .when(Boolean(repo), el => el.child(h_flex().min_w(0).gap(3).items_center().text_size(10.5).text_color(t.ansi2)
            .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none().text_color(t.ansi2))
            .child(div().flex_1().min_w(0).truncate().child(rootChanges(repo, tree, base)))))
          .when(repo === null, el => el.child(div().truncate().text_size(10.5).text_color(picked ? t.muted : t.dim).child("no git"))))
        .when(Boolean(dot), el => el.child(div().flex_none().text_size(9).text_color(dot).child("●"))));
    }
    // Claude Code's work: a new file stands out, a changed one gets a quieter mark, a closed folder shows what it holds.
    const { entry, open } = item, abs = norm(under(tree.root, path)), mark = tree.marks[abs];
    // Read-ahead detects .git even while the folder is collapsed.
    const nested = entry.dir && !(tree.main && this.on) ? ahead.get(abs)?.repo : null;
    const touched = this.recent.get(abs), fresh = !!touched && !touched.edit, edited = !!touched && touched.edit;
    const inside = entry.dir && !open ? [...this.recent].filter(([k]) => k.startsWith(abs + "/")).map(([, v]) => v) : [];
    const dot = fresh || inside.some(v => !v.edit) ? t.accent : edited || inside.length ? t.ansi4 : null;
    // A folder holding git changes is named in the changed colour; a closed one also says how many files.
    const changed = entry.dir ? changedIn(tree.marks).get(abs) ?? 0 : 0;
    return div().h(28).px(6).child(h_flex().id(`file-${item.key}`).size_full().pl(8 + item.depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().when(!picked, el => el.hover(s => s.bg(t.hover))).when(picked, el => el.bg(t.selected)).when(cursor, el => el.border_1().border_color(t.accent))
      .child(entry.dir ? svg(`mods/claude-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(this.icon(entry, path, t))
      .child(div().flex_1().min_w(0).truncate().when(changed > 0, el => el.text_color(t.blocked)).when(fresh, el => el.text_color(t.accent).font_semibold()).when(edited, el => el.text_color(t.ansi4)).child(entry.name))
      .when(Boolean(nested), el => el.child(h_flex().gap(3).items_center().flex_none().text_size(10.5).text_color(t.ansi2)
        .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none().text_color(t.ansi2))
        .child(nested.branch || "git")))
      .when(Boolean(dot), el => el.child(div().text_size(9).text_color(dot).child("●")))
      .when(changed > 0 && !open, el => el.child(div().text_size(11).text_color(t.blocked).child(String(changed))))
      .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
  }

  // The tree from the keyboard, as in an IDE's project view: ↑↓ move, → opens a folder or goes into it, ← closes it
  // or goes to the folder above, Enter and F4 open, Ctrl+- closes every folder, letters jump to a name. The viewer's keys
  // work on the file picked: history, blame, diff, find, go to line, outline, to the agent. History of a folder is the History tab's.
  keys(e, cx) {
    const k = (e.key ?? "").toLowerCase(), m = e.modifiers ?? {}, ctrl = m.control || m.platform;
    const items = this.items ?? [], rows = items.filter(item => !item.note);
    const at = rows.findIndex(item => item.key === this.picked), item = rows[at];
    const go = i => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!next) return;
      this.pick(next.key, next, true); this.scroll.scroll_to_item(items.indexOf(next)); cx.notify();
    };
    const up = () => {
      if (!item || item.root || item.show) return;
      const parent = item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "";
      go(rows.findIndex(row => row.key === `${item.tree.root}|${parent}`));
    };
    if (k === "down") go(at + 1);
    else if (k === "up") go(at < 0 ? 0 : at - 1);
    else if (k === "home") go(0);
    else if (k === "end") go(rows.length - 1);
    else if (k === "pagedown") go(at + 15);
    else if (k === "pageup") go(at - 15);
    else if (!item && !ctrl && (k === "right" || k === "left" || k === "enter" || k === "f4")) go(0);
    else if (k === "right" && !ctrl && item.root) { if (item.shut) { this.fold(item.tree.root, false); this.extrasAt = 0; cx.notify(); } else go(at + 1); }
    else if (k === "left" && !ctrl && item.root) { if (!item.shut) { this.fold(item.tree.root, true); cx.notify(); } }
    else if (k === "right" && !ctrl) { if (item.entry?.dir && !item.open) this.toggle(item.tree, item.path, cx); else if (item.entry?.dir) go(at + 1); }
    else if (k === "left" && !ctrl) { if (item.entry?.dir && item.open) this.toggle(item.tree, item.path, cx); else up(); }
    else if ((k === "enter" && !ctrl) || k === "f4") {
      if (item.show) { this.hideMain(false); cx.notify(); }
      else if (item.root) { this.fold(item.tree.root, !item.shut); this.extrasAt = 0; cx.notify(); }
      else if (item.entry?.dir) this.toggle(item.tree, item.path, cx);
      else this.open(item.tree, item.path, cx);
    }
    else if (m.alt && !ctrl && !m.shift && ["h", "b"].includes(k)) {
      if (!item || item.show) return;
      if (!item.root && !item.entry?.dir) this.open(item.tree, item.path, cx, `alt-${k}`);
      else { this.pick(item.key, item); run("mod.open", { name: "history" }); }
    }
    else if (ctrl && !m.alt && !m.shift && ["d", "f", "g", "f12"].includes(k)) {
      if (!item || item.root || item.entry?.dir || item.show) return;
      this.open(item.tree, item.path, cx, `ctrl-${k}`);
    }
    else if (ctrl && !m.alt && !m.shift && k === "enter") { if (!item || item.show) return; this.send(item.tree, item.path, cx); }
    else if (ctrl && !m.alt && !m.shift && k === "e") run("mod.open", { name: "recent-files" });
    else if (ctrl && m.alt && (k === "left" || k === "right")) navGo(k === "left" ? -1 : 1);
    else if (ctrl && (k === "-" || k === "minus" || k === "subtract")) {
      for (const tree of [this.main(), ...(this.on ? [] : this.extras)])
        for (const folder of [...tree.folders].filter(f => !f.includes("/"))) this.toggle(tree, folder, cx);
      const root = item?.tree && rows.find(row => row.root && row.tree.root === item.tree.root);
      if (root) go(rows.indexOf(root));
    }
    else if (k === "escape") {
      // Gives the keyboard back to the tab in front: its viewer, else its terminal.
      this.typed = "";
      const tab = focused()?.tab, pane = panes().find(p => p.tab === tab && p.mod !== "claude-files");
      if (pane) run("pane.focus", { pane: pane.pane });
      cx.notify(); return;
    }
    else if (!ctrl && !m.alt && k.length === 1 && k.trim()) {
      // Letters typed within a second make one name start; the next row that starts so is picked.
      const now = Date.now(), more = now - this.typedAt < 1000;
      this.typed = (more ? this.typed : "") + k; this.typedAt = now;
      const from = more ? Math.max(0, at) : at + 1, n = rows.length;
      for (let i = 0; i < n; i++) {
        const row = rows[(from + i) % n], name = (row.root ? row.tree.root.replace(/\\/g, "/").split("/").pop() : row.entry?.name ?? "").toLowerCase();
        if (name.startsWith(this.typed)) { go((from + i) % n); break; }
      }
    }
    else return;
    cx.stop_propagation?.();
  }

  // A click on a row: a root folds, a folder opens or closes, a file is picked and opens on a double-click.
  press(key, cx) {
    this.handle?.focus();
    const item = this.byKey?.get(key), now = Date.now();
    const again = this.lastClick?.key === key && now - this.lastClick.at < 500;
    this.lastClick = again ? null : { key, at: now };
    if (item && !item.note) this.pick(key, item);
    if (item?.show) this.hideMain(false);
    else if (item?.root) { this.fold(item.tree.root, !item.shut); this.extrasAt = 0; }
    else if (item?.entry?.dir) return this.toggle(item.tree, item.path, cx);
    else if (item?.entry && again) return this.open(item.tree, item.path, cx);
    cx.notify();
  }

  // The row clicked last, shown selected. Find in files starts from it (file-find reads "claude-files.picked"): the
  // folder it is in, or a root as it is.
  // A shared write draws every copy of every mod again, so the keyboard's row is published once it has stood still
  // for 300 ms (publishPick, from the timer); a click at once.
  pick(key, item, moving = false) {
    this.waitingForRow = null; this.picked = key;
    if (item.show) { this.pendingPick = null; return; }
    const { tree, path } = item, abs = path ? under(tree.root, path).replace(/\\/g, "/") : slashes(tree.root);
    const value = { space: project(), on: tree.main ? this.on ?? null : null, path: abs, root: slashes(tree.root), isRoot: !path, dir: Boolean(item.root || item.entry?.dir), at: Date.now() };
    if (moving) { this.pendingPick = value; return; }
    this.pendingPick = null;
    setShared("claude-files.picked", value);
  }

  publishPick() {
    const value = this.pendingPick;
    if (!value || Date.now() - value.at < 300) return;
    this.pendingPick = null;
    setShared("claude-files.picked", { ...value, at: Date.now() });
  }

  // A right-click opens a small menu at the pointer: a copy of this mod (see menuView). It copies paths itself and
  // asks this panel for the rest (see answer), since a closed menu's own work would be dropped.
  pressRight(key, cx) {
    const item = this.byKey?.get(key);
    if (!item || item.note || item.show) return;
    const { tree, path } = item, abs = path ? under(tree.root, path).replace(/\\/g, "/") : slashes(tree.root);
    // In groups, a line between them: open, copy, Claude, search, elsewhere, and what takes away last.
    // The file manager, the clipboard and the bin are this computer's: not for a space on another machine. A terminal
    // opens on that machine (a new tab in its space).
    const here = !(tree.main && this.on), dir = Boolean(item.root || item.entry?.dir);
    const groups = [
      [item.root ? ["fold", item.shut ? "Expand" : "Collapse"] : dir ? ["toggle", item.open ? "Collapse" : "Expand"] : ["open", "Open"]],
      // Git, only to look: agents work in the same checkout.
      this.inRepo(item) && !LOG.test(path ?? "") ? [!dir && ["diff", "Diff with last commit"], ["history", dir ? "History" : "File history"], !dir && ["blame", "Blame"], ["review", "Uncommitted in Review"]] : [],
      [["copy", "Copy path"], path && ["copy-relative", "Copy relative path"], here && ["copy-item", dir ? "Copy the folder itself" : "Copy the file itself"]],
      [["send", `Send to ${agentWord(agentPane(abs))}`]],
      // The search dialogs, on this folder and what is under it.
      dir ? [["find-file", "Find file here"], ["find-text", "Find in files here"]] : [],
      [here && ["reveal", labels()], ["terminal", "Open terminal here"]],
      // A root, also the terminal's own: out of this panel only, nothing on disk.
      [here && path && ["delete", "Delete…"], !path && ["remove", "Remove folder"]],
    ].map(g => g.filter(Boolean)).filter(g => g.length);
    const rows = groups.flatMap((g, i) => i ? [["-", ""], ...g] : g);
    this.pick(key, item);
    const lines = rows.filter(r => r[0] === "-").length;
    openOverlay({ mod: "claude-files", kind: "popup", width: 190, height: (rows.length - lines) * 27 + lines * 9 + 12,
      props: { menu: { rows, key, abs, path, from: this.panelId } } });
    cx.notify();
  }

  // The menu copy's view.
  menuView(t) {
    const { menu, overlay } = props();
    const go = (op, cx) => {
      if (op === "copy") { cx.write_to_clipboard(menu.abs); notify({ title: "Path copied", timeout: 2000 }); }
      else if (op === "copy-relative") { cx.write_to_clipboard(menu.path); notify({ title: "Path copied", timeout: 2000 }); }
      else setShared("claude-files", { ...(shared("claude-files") ?? {}), ask: { id: `${Date.now()}:${Math.random()}`, to: menu.from, op, key: menu.key } });
      closeOverlay(overlay);
    };
    return v_flex().id("files-menu").size_full().p(5).gap(1).text_color(t.foreground).text_size(12.5)
      .children(menu.rows.map(([op, label], i) => op === "-" ? h_flex().id(`menu-line-${i}`).h(8).flex_none().px(6).items_center().child(div().flex_1().h(1).bg(t.border)) : h_flex().id(`menu-${op}`).h(26).flex_none().px(9).rounded(5).items_center().cursor_pointer()
        .hover(s => s.bg(t.hover)).when(op === "remove" || op === "delete", el => el.text_color(t.ansi1)).on_click((_e, cx) => go(op, cx)).child(label)));
  }

  // What the menu asked for: only the panel that opened it acts, once, and not on an old request.
  answer(cx) {
    const ask = shared("claude-files")?.ask;
    if (!ask || ask.to !== this.panelId || ask.id === this.answered) return;
    this.answered = ask.id;
    const item = this.byKey?.get(ask.key);
    if (!item || Date.now() - parseInt(ask.id, 10) > 10000) return;
    const { tree, path } = item, dir = Boolean(item.root || item.entry?.dir);
    if (ask.op === "open") this.open(tree, path, cx);
    else if (ask.op === "history" && dir) run("mod.open", { name: "history" });
    else if (ask.op === "review") this.review(tree, path, dir, cx);
    else if (ask.op === "history" || ask.op === "blame" || ask.op === "diff") this.open(tree, path, cx, ask.op === "blame" ? "alt-b" : ask.op === "diff" ? "ctrl-d" : "alt-h");
    else if (ask.op === "toggle") this.toggle(tree, path, cx);
    else if (ask.op === "fold") { this.fold(tree.root, !item.shut); this.extrasAt = 0; }
    else if (ask.op === "remove") { if (tree.main) this.hideMain(true); else this.removeFolder(tree, cx); }
    else if (ask.op === "find-file" || ask.op === "find-text") {
      const abs = path ? under(tree.root, path).replace(/\\/g, "/") : slashes(tree.root), text = ask.op === "find-text";
      setShared("file-find.start", { mode: text ? "text" : "file", query: "", folder: abs, at: Date.now() });
      run("mod.open", { name: text ? "text-find" : "file-find" });
    }
    else if (["reveal", "copy-item", "terminal", "delete"].includes(ask.op)) {
      const abs = path ? under(tree.root, path).replace(/\\/g, "/") : slashes(tree.root), dir = Boolean(item.root || item.entry?.dir);
      if (ask.op === "reveal") reveal(abs, dir);
      // In the shown space, so on its machine.
      else if (ask.op === "terminal") run("tab.new", { folder: dir ? abs : abs.replace(/\/[^/]*$/, ""), space: location().space ?? undefined });
      else if (ask.op === "copy-item") cx.spawn(async () => {
        const failed = await copyItem(abs).catch(e => String(e?.message ?? e));
        notify({ title: failed ? `Not copied: ${failed}` : `${abs.split("/").pop()} copied: paste it in a folder`, level: failed ? "warning" : "info", timeout: 4000 });
      });
      else {
        setShared("claude-files", { ...(shared("claude-files") ?? {}), trash: { to: this.panelId, abs, dir, at: Date.now() } });
        openOverlay({ mod: "confirm", kind: "dialog", width: 460, height: 170, props: {
          title: `Delete ${abs.split("/").pop()}?`, detail: `${dir ? "The folder and everything in it go" : "It goes"} to ${trashName()}: ${abs}`,
          command: { name: "claude-files.delete" } } });
      }
    }
    else if (ask.op === "send") {
      this.send(tree, path, cx);
    }
    cx.notify();
  }

  // Whether a row is in a repository, as far as the panel knows: the tree's own, or one inside an added folder.
  inRepo({ tree, path, entry }) {
    return Boolean(tree.repo) || [...(tree.tops ?? [])].some(top => top && (path === top || path.startsWith(top + "/"))) || Boolean(entry?.dir && ahead.get(norm(under(tree.root, path)))?.repo);
  }

  // What is not committed in the row's repository, in the Review tab; a file's own diff in front.
  review(tree, path, dir, cx) {
    const abs = path ? under(tree.root, path).replace(/\\/g, "/") : slashes(tree.root), on = tree.main ? this.on ?? null : null, space = location().space;
    const cwd = dir ? abs : abs.replace(/\/[^/]*$/, "");
    cx.spawn(async () => {
      const top = await repoTop(cwd, on), inside = top && !dir && norm(abs).startsWith(norm(top) + "/");
      openReview({ cwd, on, space, mode: "local", path: inside ? abs.slice(slashes(top).length + 1) : null });
    });
  }

  send(tree, path, cx) {
    const abs = path ? under(tree.root, path).replace(/\\/g, "/") : slashes(tree.root);
    const sent = sendToAgent(cwd => `${reference(abs, cwd)} `, cx, abs);
    if (!sent) notify({ title: "No terminal in this space to send to", level: "warning", timeout: 4000 });
    else if (sent.blocked) notify({ title: `${paneName(sent.pane)} waits for an answer`, body: "Nothing was pasted: the reference is on the clipboard.", level: "warning" });
  }

  // A viewer may need several folder reads before its row exists. A click or key
  // in the meantime wins. Never select both copies of a path in overlapping roots.
  followViewer(viewedKey, items) {
    if (this.selectedKey !== viewedKey) {
      this.selectedKey = viewedKey;
      this.waitingForRow = viewedKey;
      if (viewedKey) { this.picked = null; this.pendingPick = null; this.lastClick = null; }
    } else if (items === this.items) return;
    if (!this.waitingForRow) return;
    const row = items.find(i => i.entry && !i.entry.dir && norm(under(i.tree.root, i.path)) === this.waitingForRow);
    if (row) { this.picked = row.key; this.waitingForRow = null; }
  }

  render(cx) {
    if (this.asMenu) return this.menuView(theme());
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const viewedFile = location().file ?? null, viewedKey = viewedFile ? norm(viewedFile) : null;
    if (viewedFile && viewedKey !== this.selectedKey) {
      if (this.file) this.show(null);
      this.reveal(viewedFile, cx, this.on ?? null);
    }
    const t = theme();
    const font = this.code ? settings() : null;
    const items = !this.file && this.root ? this.flatten() : [];
    this.followViewer(viewedKey, items);
    this.byKey = new Map(items.map(item => [item.key, item])); this.items = items;
    if (this.needScroll && this.revealIndex >= 0) { this.scroll.scroll_to_item(this.revealIndex, "center"); this.needScroll = false; }
    const bare = props()?.bare === true;
    return page(v_flex(), t).id("files").size_full().min_h(0).overflow_hidden().text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => { if (!this.file) this.keys(e, cx); })
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? ""))
        .when(!this.file && Boolean(this.root) && !this.on, el => el.child(h_flex().id("files-add").h(22).px(7).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
          .text_size(11.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Show another folder in this panel")
          .on_click((_e, cx) => this.addFolder(cx)).child("+ Add folder"))))
      .when(!this.file && !this.root, el => el.child(div().p(14).text_size(12).text_color(t.dim).child("No folder")))
      .when(!this.file && Boolean(this.root), el => el.child(div().id("files-tree").flex_1().min_h(0).relative().mt(6)
        .child(v_virtual_list("files-rows", items.length, items.map(item => item.h), index => items[index].key,
          range => items.slice(range.start, range.end).map(item => this.row(item, t)))
          .size_full().track_scroll(this.scroll)
          .on_item_click((key, cx) => this.press(key, cx))
          .on_item_secondary_click((key, _e, cx) => this.pressRight(key, cx)))
        .child(Scrollbar.vertical("files-rows").viewport_from_layout().absolute().inset_0())))
      .when(!this.file && (this.limited || (!this.on && this.extras.some(x => x.limited))), el => el.child(div().flex_none().px(14).py(5).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}

guard(Files);
