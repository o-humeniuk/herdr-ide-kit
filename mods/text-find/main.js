// One dialog, three mods (mode.js says which this copy is; the kit's src/sync.py copies this file to the other two):
// - file-find, "file": find a file by name, as an IDE's "go to file": part of a name, Enter opens it in the viewer.
// - text-find, "text": find text in files with git grep; Enter opens the file at the line.
// - recent-files, "recent": the files opened and written last; Enter goes back to the one before.
// Searches git repositories: the one of the space's terminal, all the repositories around it, or one chosen from them.
// In a space on another machine (a space's `machine`) git runs there, and files open in the viewer from there.
// Covered are tracked files, new files, and files kept out by .git/info/exclude.
// A dialog in the middle of the window, opened by `mod.open:<mod>` (keys.json) or the command palette.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, theme, props, home, closeOverlay, checking, shared, setShared, window } from "herdr";
import { openFile } from "./open.js";
import { fileType } from "./types.js";
import { MODE } from "./mode.js";

const ROW = 28, SHOWN = 60, PAGE = 14, PANEL = 270;
// Herdr stops a script step that runs long (about half a second), so a search works in steps of this many ms.
const FIRST = 30, NEXT = 45;
// Text search: lines shown, lines taken from one file, lines gathered in all, repositories searched at a time.
const TEXT_SHOWN = 120, PER_FILE = 20, TEXT_MAX = 600, AT_ONCE = 6;
const LABEL = {
  file: { hint: "File name: part of it, its capitals (FTO), or folder/name", keys: "↑↓ choose · Enter open · Tab repo scope · Esc close" },
  text: { hint: "Text to find in files (3 letters or more; capitals make it case-sensitive)", keys: "↑↓ choose · Enter open at the line · Tab repo scope · Esc close" },
  recent: { hint: "Recent files: type to narrow them", keys: "↑↓ choose · Enter open · Esc close" },
}[MODE];
const slash = path => path.replace(/\\/g, "/").replace(/\/+$/, "");
const lastPart = path => path.slice(path.lastIndexOf("/") + 1);
// What was listed before, shown at once the next time and then refreshed: scope -> { top, repos, files }, folder -> its repositories.
const CACHE = new Map(), AROUND = new Map();

// `on`: the machine, null for this computer.
async function git(args, cwd, on) {
  const r = await exec("git", ["-c", "core.quotepath=false", ...args], { cwd, on, timeout: 30000 }).catch(() => null);
  return r && r.code === 0 ? r.stdout : null;
}
const list = out => (out ?? "").split("\0").filter(Boolean);

// The folder to search from: the focused terminal's, else a terminal's in the shown space.
function startFolder() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const tabs = new Set((space?.tabs ?? []).map(t => t.id));
  const cwd = pane?.cwd || f?.cwd || panes().find(p => tabs.has(p.tab) && p.terminal && p.cwd)?.cwd || space?.folder || null;
  return { cwd: cwd ? slash(cwd) : null, space: space?.id, on: space?.machine ?? null };
}

// A machine's home folder, asked once (only finished answers are kept: copies of a mod share this module).
const HOMES = new Map();
async function homeOf(on) {
  if (!on) return slash(home());
  if (HOMES.has(on)) return HOMES.get(on);
  const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 15000 }).catch(() => null);
  const found = r && r.code === 0 && r.stdout ? slash(r.stdout) : null;
  if (found) HOMES.set(on, found);
  return found;
}

// Git repositories directly in a folder or one level below.
// Another machine is taken to be a Unix one (ssh machines are).
async function reposUnder(folder, on) {
  if (on || window()?.platform !== "windows") {
    const script = 'for d in "$1"/*/ "$1"/*/*/; do [ -e "$d.git" ] && printf "%s\\n" "${d%/}"; done';
    const r = await exec("sh", ["-c", script, "repos", folder], { on, timeout: 30000 }).catch(() => null);
    return r ? r.stdout.split("\n").map(l => slash(l.trim())).filter(Boolean) : [];
  }
  const quoted = folder.replace(/['‘’]/g, "''");
  const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-ChildItem -LiteralPath '${quoted}' -Directory -Depth 1 -ErrorAction SilentlyContinue | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName '.git') } | ForEach-Object { $_.FullName }`;
  const r = await exec("powershell", ["-NoProfile", "-Command", script], { timeout: 30000 }).catch(() => null);
  return r && r.code === 0 ? r.stdout.split(/\r?\n/).map(l => slash(l.trim())).filter(Boolean) : [];
}

// The folder that holds the repositories around `top`: its parent or the folder above that, preferring one with a
// CLAUDE.md or AGENTS.md. A drive's root and the home folder are never it. Null when there is none.
async function workspace(top, on) {
  const up = path => path.slice(0, path.lastIndexOf("/")), mine = (await homeOf(on) ?? "").toLowerCase();
  const fits = path => path.includes("/") && path.toLowerCase() !== mine;
  const near = up(top), far = fits(near) ? up(near) : "";
  const around = [far, near].filter(fits);
  for (const folder of around)
    for (const mark of ["CLAUDE.md", "AGENTS.md"]) if (await readTextFile(`${folder}/${mark}`, { on }).catch(() => null) !== null) return folder;
  return around[0] ?? null;
}

// Where a folder stands: its own repository (`top`), the folder holding the repositories around it (`root`), and those.
// Looking takes seconds, so the last answer is used at once (kept across restarts too) and looked up again behind it
// when it is over ten minutes old.
// A folder's key in these lists: the folder, and its machine when not this computer.
const placeKey = (cwd, on) => on ? `${on}|${cwd}` : cwd;
async function around(cwd, on) {
  const key = placeKey(cwd, on);
  let known = AROUND.get(key);
  if (!known) try { known = JSON.parse(localStorage.getItem(`around:${key}`) ?? "null"); if (known) AROUND.set(key, known); } catch { known = null; }
  if (!known) return lookAround(cwd, on);
  if (Date.now() - known.at > 10 * 60 * 1000 && !known.looking) { known.looking = true; lookAround(cwd, on).catch(() => { known.looking = false; }); }
  return known;
}
async function lookAround(cwd, on) {
  const found = (await git(["rev-parse", "--show-toplevel"], cwd, on))?.trim(), top = found ? slash(found) : null;
  const root = top ? await workspace(top, on) : cwd, here = top?.toLowerCase();
  let repos = root ? (await reposUnder(root, on)).map(r => ({ top: r, prefix: r.slice(root.length + 1) + "/", here: r.toLowerCase() === here, on })) : [];
  // A repository that the folder around it does not list stands alone.
  if (top && !repos.some(r => r.here)) repos = [];
  const out = { at: Date.now(), top, root: repos.length ? root : null, repos };
  AROUND.set(placeKey(cwd, on), out);
  try { localStorage.setItem(`around:${placeKey(cwd, on)}`, JSON.stringify(out)); } catch { /* kept in memory only */ }
  return out;
}

// Pictures and archives turn up last: they are rarely what is looked for.
const DULL = /\.(png|jpe?g|gif|webp|ico|zip|jar|war|class|pdf|docx?|xlsx?|out|log)$/;

// `base`: what every file of this repository starts from in the score (its own repository first, kept-out files later).
// `prefix` is "" or ends with "/".
const entry = (top, rel, prefix, base) => {
  const cut = rel.lastIndexOf("/"), name = rel.slice(cut + 1), dir = cut < 0 ? prefix.slice(0, -1) : prefix + rel.slice(0, cut), lname = name.toLowerCase();
  return { abs: `${top}/${rel}`, name, lname, dir, ldir: dir ? `/${dir.toLowerCase()}/` : "/", base: base - (DULL.test(lname) ? 150 : 0) };
};

// One repository's file names as git prints them. `more`: the files .git/info/exclude keeps out (notes, plans,
// drafts) instead of the tracked and new ones: slower, so it comes second.
async function repoList(repo, more) {
  if (!more) return await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], repo.top, repo.on) ?? "";
  const exclude = (await git(["rev-parse", "--git-path", "info/exclude"], repo.top, repo.on))?.trim();
  return exclude ? await git(["ls-files", "-z", "--others", "--ignored", `--exclude-from=${exclude}`], repo.top, repo.on) ?? "" : "";
}
// The folders .git/info/exclude keeps out, as git pathspecs for a text search: "docs/plans", or the top folder when it
// holds many. Build output and dependencies are left alone even when listed there.
const HEAVY = /^(node_modules|target|build|dist|out|\.gradle|\.m2|\.venv|venv)$/;
function keptOut(text) {
  const tops = new Map();
  for (const rel of list(text)) {
    const parts = rel.split("/"), top = tops.get(parts[0]) ?? { whole: false, under: new Set() };
    if (parts.length < 3) top.whole = true; else top.under.add(parts[1]);
    tops.set(parts[0], top);
  }
  const out = [];
  for (const [name, top] of tops) {
    if (HEAVY.test(name)) continue;
    if (top.whole || top.under.size > 6) out.push(name);
    else for (const sub of top.under) if (!HEAVY.test(sub)) out.push(`${name}/${sub}`);
  }
  return out.slice(0, 40);
}
// Kept per repository for a while: listing the kept-out files takes longer than searching them.
const KEPT = new Map();
async function keptOutOf(repo) {
  const known = KEPT.get(placeKey(repo.top, repo.on));
  if (known && Date.now() - known.at < 120000) return known.specs;
  const specs = keptOut(await repoList(repo, true));
  KEPT.set(placeKey(repo.top, repo.on), { at: Date.now(), specs });
  return specs;
}

// One line of `git grep -n --column -z`: path, line, column and text, parted by NUL. The text is cut to what is
// around the match.
function grepLine(record, repo, more) {
  const parts = record.split("\0");
  if (parts.length < 4) return null;
  const rel = parts[0], line = +parts[1], col = +parts[2], cut = rel.lastIndexOf("/"), full = parts.slice(3).join(" ");
  const lead = full.length - full.trimStart().length, from = Math.max(lead, col - 1 - 36);
  const text = (from > lead ? "…" : "") + full.slice(from, from + 220).replace(/\t/g, "  ").trimEnd();
  return { e: { abs: `${repo.top}/${rel}`, name: rel.slice(cut + 1), dir: cut < 0 ? repo.prefix.slice(0, -1) : repo.prefix + rel.slice(0, cut) }, line, text, note: more ? "kept out" : "" };
}

const repoFiles = (repo, text, more) => { const base = (repo.here ? 15 : 0) - (more ? 20 : 0); return list(text).map(rel => entry(repo.top, rel, repo.prefix, base)); };

const letter = c => (c > 47 && c < 58) || (c > 64 && c < 91) || (c > 96 && c < 123);
// Whether a word begins at `i`: after a separator, at a capital after a small letter, at a digit after a letter.
function startsAt(name, i) {
  const c = name.charCodeAt(i);
  if (!letter(c)) return false;
  if (i === 0) return true;
  const p = name.charCodeAt(i - 1);
  if (!letter(p)) return true;
  return (c > 64 && c < 91 && !(p > 64 && p < 91)) || (c < 58 && p > 57);
}

// "FTO" or "FiTrOb" for FileTransferObject: each letter continues a word or begins a later one.
// Only the places where the letter occurs are looked at (found natively), which keeps this cheap on a long list.
const humpAt = [];
function hump(q, e, i, prev) {
  if (i === q.length) return true;
  const name = e.lname, c = q[i];
  if (prev >= 0 && name.charCodeAt(prev + 1) === q.charCodeAt(i)) { humpAt[i] = prev + 1; if (hump(q, e, i + 1, prev + 1)) return true; }
  // The place right after the last letter was tried above, unless this is the first letter.
  for (let s = name.indexOf(c, prev + 1); s >= 0; s = name.indexOf(c, s + 1))
    if ((prev < 0 || s !== prev + 1) && startsAt(e.name, s)) { humpAt[i] = s; if (hump(q, e, i + 1, s)) return true; }
  return false;
}
const humps = (q, e) => hump(q, e, 0, -1) ? humpAt.slice(0, q.length) : null;
const inOrder = (q, name) => { let at = -1; for (let i = 0; i < q.length; i++) if ((at = name.indexOf(q[i], at + 1)) < 0) return false; return true; };

// Where the last fitted word sits in the name: a start index (the word as it is) or the places of its letters.
let fitAt = 0;
// How well a word fits a name, or null. `caps`: typed in capitals, so read as initials first, best where the name has those capitals.
function fit(q, e, caps) {
  const name = e.lname;
  if (caps && inOrder(q, name)) {
    const at = humps(q, e);
    if (at) { fitAt = at; return (at.every((i, n) => e.name[i] === q[n].toUpperCase()) ? 1100 : 900) - (at[at.length - 1] - at[0]) - name.length; }
  }
  const i = name.indexOf(q);
  if (i >= 0) {
    fitAt = i;
    // The whole name, or all of it before the extension.
    const whole = i === 0 && (name.length === q.length || (name.charCodeAt(q.length) === 46 && name.indexOf(".", q.length + 1) < 0));
    return (i === 0 ? 1000 : startsAt(e.name, i) ? 800 : 600) + (whole ? 300 : 0) - name.length;
  }
  if (q.length < 2 || !inOrder(q, name)) return null;
  const at = humps(q, e);
  if (!at) return null;
  fitAt = at;
  return 400 - (at[at.length - 1] - at[0]) - name.length;
}

// "name", "folder/name" or a folder's name alone, as typed; capitals alone are initials.
const words = query => query.trim().replace(/\\/g, "/").replace(/:\d*$/, "").split(/\s+/).filter(Boolean).map(w => {
  const low = w.toLowerCase(), cut = low.lastIndexOf("/");
  return { folder: cut < 0 ? "" : low.slice(0, cut + 1), name: cut < 0 ? low : low.slice(cut + 1), caps: /^[A-Z0-9]{2,}$/.test(w) && /[A-Z]/.test(w) };
});

// A file's score for the typed words, or null: every word must fit. `marks` collects the matched letters' places.
function match(typed, e, marks) {
  let score = e.base;
  for (let n = 0; n < typed.length; n++) {
    const w = typed[n];
    if (w.folder) { if (!e.ldir.includes(w.folder)) return null; score += 100; }
    if (!w.name) continue;
    const s = fit(w.name, e, w.caps);
    if (s !== null) {
      score += s;
      if (marks) { if (typeof fitAt === "number") for (let k = 0; k < w.name.length; k++) marks.push(fitAt + k); else marks.push(...fitAt); }
    } else if (!w.folder && e.ldir.includes(w.name)) score += 50;
    else return null;
  }
  return score;
}

// The best SHOWN of the scored files, in order, with the matched letters of each.
function best(typed, found, scores) {
  let pick = found.map((_e, i) => i);
  if (pick.length > SHOWN * 3) {
    const cut = Float64Array.from(scores).sort()[scores.length - SHOWN];
    pick = pick.filter(i => scores[i] >= cut).slice(0, SHOWN * 12);
  }
  pick.sort((a, b) => scores[b] - scores[a] || found[a].dir.length - found[b].dir.length || (found[a].abs < found[b].abs ? -1 : 1));
  return pick.slice(0, SHOWN).map(i => { const at = []; match(typed, found[i], at); return { e: found[i], at }; });
}

export default class FileFind extends View {
  init(_props, cx) {
    this.query = ""; this.at = 0; this.files = []; this.found = []; this.total = 0; this.state = "Looking for files…"; this.top = null; this.repos = 0;
    this.scroll = ScrollHandle.new(); this.handle = cx.focus_handle(); this.recent = [];
    this.turn = 0; this.typed = 0; this.searching = false; this.pools = []; this.took = null;
    // Text search: the lines found, whether there are more than were gathered, and the repositories to look in.
    this.hits = []; this.more = false; this.textRepos = null; this.searched = "";
    // Choosing a repository: a panel slides in on the right with its own filter box; the file list stays beside it.
    this.picking = false; this.choices = []; this.repoAt = 0; this.repoQuery = ""; this.repoScroll = ScrollHandle.new();
    this.repoInput = InputState.new({ placeholder: "Filter repositories" });
    this.repoInput.on("change", (_e, cx) => { this.repoQuery = this.repoInput.value(); this.repoAt = 0; this.repoScroll.scroll_to_item(0); cx.notify(); });
    this.repoInput.on("submit", (_e, cx) => this.choose(this.repoRows()[this.repoAt], cx));
    this.where = startFolder();
    // { kind: "one" | "all" | "repo", repo }: this repository, all around it, or a chosen one. Remembered between openings.
    // A chosen repository holds only on its own machine.
    const saved = shared("file-find.scope");
    this.scope = saved?.kind === "all" || (saved?.kind === "repo" && saved.repo && (saved.on ?? null) === this.where.on) ? saved : { kind: "one" };
    this.input = InputState.new({ placeholder: LABEL.hint });
    this.input.on("change", (_e, cx) => {
      const value = this.input.value();
      if (value === this.query) return; // set from code: the search is already under way
      this.query = value; this.word = false; this.search(cx);
    });
    this.input.on("submit", () => { const row = this.rows()[this.at]; if (row) this.open(row); });
    // A search handed over by the viewer (go to declaration, find usages): { mode, query, from, scope, word, at },
    // taken once while fresh. `word`: whole words only, until something else is typed.
    this.word = false;
    const start = shared("file-find.start");
    if (!checking() && start?.mode === MODE && Date.now() - start.at < 5000) {
      setShared("file-find.start", null);
      if (start.from) this.where = { ...this.where, cwd: slash(start.from) };
      if (start.scope) this.scope = { kind: start.scope };
      this.query = start.query ?? ""; this.word = Boolean(start.word);
      this.input.set_value(this.query);
    }
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    if (checking() || MODE === "recent") this.state = "";
    if (checking()) return;
    if (MODE !== "recent") cx.spawn(async cx => { await this.index(cx); });
    cx.spawn(async cx => {
      await this.loadRecent();
      if (MODE === "recent") {
        // The recent files are the whole list here; the one before the file in front is under the pointer.
        this.files = this.recent.map((r, i) => ({ ...r.e, lname: r.e.name.toLowerCase(), ldir: `/${r.e.dir.toLowerCase()}/`, base: -i }));
        const shown = shared("md-view")?.files?.[focused()?.tab];
        if (this.recent.length > 1 && shown && slash(shown).toLowerCase() === this.recent[0].e.abs.toLowerCase()) this.at = 1;
      }
      cx.notify();
    });
  }

  // Lists the files of the scope: at once from the last listing, then again from disk.
  async index(cx) {
    const { cwd, on } = this.where, turn = ++this.turn, stale = () => turn !== this.turn;
    const say = text => { this.state = text; cx.notify(); };
    if (!cwd) return say("No folder to search: open a terminal in a project first");
    const scope = this.scope, key = `${scope.kind}|${placeKey(scope.kind === "repo" ? scope.repo : cwd, on)}`, cached = CACHE.get(key);
    const use = files => { this.files = files; this.pools = []; this.state = files.length ? "" : "No files here"; this.search(cx); };
    if (cached) {
      this.top = cached.top; this.repos = cached.repos;
      if (this.files !== cached.files) use(cached.files);
      // A listing this fresh is not asked for again: many repositories mean many git runs.
      if (Date.now() - cached.at < (scope.kind === "all" ? 30000 : 3000)) return;
    } else if (MODE === "file") { this.files = []; this.pools = []; this.found = []; this.total = 0; say("Looking for files…"); }
    else { this.textRepos = null; this.hits = []; this.total = 0; say("Looking for repositories…"); }
    let repos, root = null;
    if (scope.kind === "repo") repos = [{ top: scope.repo, prefix: "", here: false, on }];
    else {
      // This repository alone needs no look around it, which takes seconds. A folder that is not a repository
      // is searched as the repositories in it.
      const found = scope.kind === "one" ? (await git(["rev-parse", "--show-toplevel"], cwd, on))?.trim() : null;
      if (stale()) return;
      if (found) repos = [{ top: slash(found), prefix: "", here: true, on }];
      else {
        const place = await around(cwd, on);
        if (stale()) return;
        repos = place.repos.length ? place.repos.map(r => ({ ...r, on })) : place.top ? [{ top: place.top, prefix: "", here: true, on }] : [];
        if (repos.length > 1) root = place.root;
      }
    }
    if (!repos.length) return say("No git repository in this folder");
    this.top = root ?? repos[0].top; this.repos = repos.length;
    if (MODE === "text") { this.textRepos = repos; this.state = ""; this.searched = ""; this.search(cx); return; }
    let done = 0;
    const each = more => Promise.all(repos.map(async r => {
      const text = await repoList(r, more);
      if (!cached && !more && repos.length > 1 && !stale()) say(`Looking for files… ${++done} of ${repos.length} repositories`);
      return text;
    }));
    // The lists become files a repository at a time, with a breath between, so a big workspace never holds the window.
    const build = async (texts, more) => {
      const out = [];
      for (let i = 0, n = 0; i < repos.length; i++) {
        const files = repoFiles(repos[i], texts[i], more);
        for (const f of files) out.push(f);
        if ((n += files.length) > 4000) { n = 0; await cx.sleep(1); }
      }
      return out;
    };
    const names = repos.map(r => r.top).join("\n");
    const main = await each(false);
    if (stale()) return;
    // Nothing new on disk: the files shown stay as they are, and so does what was found in them.
    const same = cached && cached.names === names && cached.main.every((text, i) => text === main[i]);
    const first = same ? cached.first : await build(main, false);
    if (stale()) return;
    if (!cached) use(first);
    const extra = await each(true);
    if (stale()) return;
    if (same && cached.extra.every((text, i) => text === extra[i])) { cached.at = Date.now(); return; }
    const files = first.concat(await build(extra, true));
    if (stale()) return;
    CACHE.set(key, { at: Date.now(), top: this.top, repos: repos.length, names, main, extra, first, files });
    use(files);
  }

  // With nothing typed: the files open in viewer tabs, then the ones Claude Code wrote last; those of the space's
  // machine only (md-view's .machines says where a tab's file is; its history is this computer's).
  async loadRecent() {
    const on = this.where.on, out = new Map(), add = (path, note) => { const abs = slash(path); if (!out.has(abs.toLowerCase())) out.set(abs.toLowerCase(), { abs, note }); };
    const viewer = shared("md-view") ?? {};
    const tabs = Object.entries(viewer.files ?? {}).filter(([tab]) => (viewer.machines?.[tab] ?? null) === on).map(([, path]) => path);
    const open = new Set(tabs.map(p => slash(p).toLowerCase()));
    if (!on) for (const path of viewer.history ?? []) add(path, open.has(slash(path).toLowerCase()) ? "open" : "");
    for (const path of tabs) add(path, "open");
    try {
      const where = await homeOf(on);
      const wrote = where ? JSON.parse(await readTextFile(`${where}/.claude/run/herdr-recent/recent.json`, { on }) ?? "[]") : [];
      for (const r of wrote.slice().reverse()) if (r?.path) add(r.path, r.kind === "edit" ? "edited" : "new");
    } catch { /* no list yet */ }
    this.recent = [...out.values()].slice(0, MODE === "recent" ? 50 : 30).map(({ abs, note }) => {
      const cut = abs.lastIndexOf("/");
      return { e: { abs, name: abs.slice(cut + 1), dir: abs.slice(0, cut) }, at: [], note };
    });
  }

  // Searches the listed files for what is typed, and is done at once when it can be.
  // - A longer text is looked for only in what the shorter one found (`pools`: one entry per finished search, so
  //   Backspace goes back to an earlier one without searching).
  // - Herdr stops a script step that runs long: the search works for FIRST ms right away and, if not done, goes on
  //   in steps of NEXT ms. A newer key starts over.
  search(cx) {
    if (MODE === "text") return this.grep(cx);
    const raw = this.query.trim().replace(/\\/g, "/").replace(/:\d*$/, ""), text = raw.toLowerCase();
    const typed = words(this.query), turn = ++this.typed, began = Date.now();
    this.at = 0; this.scroll.scroll_to_item(0);
    if (!typed.length) { this.found = []; this.total = 0; this.searching = false; this.took = null; cx.notify(); return; }
    // A word that gains a "/" may match files the shorter text did not: then the earlier finds do not hold.
    const within = pool => text.startsWith(pool.text) && !text.slice(pool.text.length).includes("/");
    while (this.pools.length && !within(this.pools[this.pools.length - 1])) this.pools.pop();
    const last = this.pools[this.pools.length - 1], again = last?.raw === raw;
    const pool = again ? [] : last ? last.found : this.files;
    const found = again ? last.found : [], scores = again ? last.scores : [];
    let i = 0;
    const scan = budget => {
      const until = Date.now() + budget;
      while (i < pool.length) {
        for (const end = Math.min(pool.length, i + 400); i < end; i++) { const s = match(typed, pool[i], null); if (s !== null) { found.push(pool[i]); scores.push(s); } }
        if (Date.now() >= until) break;
      }
      return i >= pool.length;
    };
    const finish = () => {
      if (!again) { this.pools.push({ raw, text, found, scores }); if (this.pools.length > 40) this.pools.shift(); }
      this.total = found.length; this.found = best(typed, found, scores); this.searching = false; this.took = Date.now() - began; cx.notify();
    };
    if (scan(FIRST)) return finish();
    this.searching = true; cx.notify();
    cx.spawn(async cx => {
      for (;;) {
        await cx.sleep(1);
        if (turn !== this.typed) return;
        if (scan(NEXT)) break;
      }
      finish();
    });
  }

  // Text search: asks git in every repository of the scope, a few at a time, once the typing pauses. Tracked and new
  // files come first, then the folders .git/info/exclude keeps out. A newer key starts over.
  grep(cx) {
    const q = this.query.trim(), turn = ++this.typed, began = Date.now(), repos = this.textRepos;
    this.at = 0; this.scroll.scroll_to_item(0);
    if (q.length < 3 || !repos) { this.hits = []; this.total = 0; this.more = false; this.searching = false; this.took = null; this.searched = ""; cx.notify(); return; }
    // Back at the text whose lines are shown: nothing to ask again.
    if (q === this.searched && this.word === this.searchedWord) { this.searching = false; cx.notify(); return; }
    this.searching = true; cx.notify();
    cx.spawn(async cx => {
      await cx.sleep(250);
      const stale = () => turn !== this.typed;
      if (stale()) return;
      const args = ["grep", "-n", "--column", "-I", "-z", "--no-color", "-F", `--max-count=${PER_FILE}`, ...(q === q.toLowerCase() ? ["-i"] : []),
        ...(this.word ? ["-w"] : []), "--untracked"];
      const hits = [], seen = new Set();
      const take = (repo, out, more) => {
        for (const record of (out ?? "").split("\n")) {
          if (hits.length >= TEXT_MAX) break;
          const hit = record ? grepLine(record, repo, more) : null, id = hit ? `${hit.e.abs.toLowerCase()}:${hit.line}` : "";
          if (hit && !seen.has(id)) { seen.add(id); hits.push(hit); }
        }
      };
      const show = () => { this.total = hits.length; this.more = hits.length >= TEXT_MAX; this.hits = hits.slice(0, TEXT_SHOWN); cx.notify(); };
      // This repository first, so its lines lead the list.
      const order = repos.slice().sort((a, b) => Number(b.here) - Number(a.here));
      for (const more of [false, true]) {
        for (let i = 0; i < order.length && hits.length < TEXT_MAX; i += AT_ONCE) {
          const part = order.slice(i, i + AT_ONCE);
          const outs = await Promise.all(part.map(async repo => {
            const specs = more ? await keptOutOf(repo) : null;
            if (more && !specs.length) return "";
            return git(more ? [...args, "--no-exclude-standard", "-e", q, "--", ...specs] : [...args, "-e", q], repo.top, repo.on);
          }));
          if (stale()) return;
          part.forEach((repo, n) => take(repo, outs[n], more));
          show();
        }
      }
      this.searching = false; this.searched = q; this.searchedWord = this.word; this.took = Date.now() - began;
      show();
    });
  }

  repoRows() {
    const q = this.repoQuery.trim().toLowerCase();
    return q ? this.choices.filter(r => r.prefix.toLowerCase().includes(q)) : this.choices;
  }

  rows() {
    if (MODE === "text") return this.hits;
    if (this.query.trim()) return this.found;
    // Folders under the searched place are shown from its root, like the results.
    const top = this.top ? this.top.toLowerCase() + "/" : null;
    return this.recent.map(r => top && r.e.dir.toLowerCase().concat("/").startsWith(top) ? { ...r, e: { ...r.e, dir: r.e.dir.slice(top.length) } } : r);
  }

  setScope(scope, cx) {
    this.picking = false;
    this.scope = scope; setShared("file-find.scope", scope);
    this.input.focus();
    cx.spawn(async cx => { await this.index(cx); });
    cx.notify();
  }

  // Slides the repositories around this one in from the right; typing then filters them until one is chosen.
  pick(cx) {
    if (this.picking) return this.unpick(cx);
    this.picking = true; this.repoQuery = ""; this.repoAt = 0;
    this.repoInput.set_value(""); this.repoInput.focus();
    cx.spawn(async cx => {
      const place = this.where.cwd ? await around(this.where.cwd, this.where.on) : null;
      this.choices = place?.repos ?? [];
      // The chosen repository under the pointer, else this one.
      const now = (this.scope.kind === "repo" ? this.scope.repo : place?.top)?.toLowerCase();
      this.repoAt = Math.max(0, this.repoRows().findIndex(r => r.top.toLowerCase() === now));
      this.repoScroll.scroll_to_item(this.repoAt);
      cx.notify();
    });
    cx.notify();
  }

  unpick(cx) {
    this.picking = false;
    this.input.focus();
    cx.notify();
  }

  choose(repo, cx) {
    if (repo) this.setScope({ kind: "repo", repo: repo.top, on: this.where.on }, cx);
  }

  // Tab: this repository, all of them, then the panel to choose one from.
  nextScope(cx) {
    if (this.picking) return this.unpick(cx);
    if (this.scope.kind === "one") this.setScope({ kind: "all" }, cx);
    else if (this.scope.kind === "all") this.pick(cx);
    else this.setScope({ kind: "one" }, cx);
  }

  close() { closeOverlay(props().overlay); }

  open(row) {
    this.close();
    openFile(row.e.abs, this.where.space, row.line, this.where.on ?? undefined);
  }

  moveRepo(by) {
    const n = this.repoRows().length;
    if (!n) return;
    this.repoAt = Math.abs(by) > 1 ? Math.max(0, Math.min(n - 1, this.repoAt + by)) : (this.repoAt + by + n) % n;
    this.repoScroll.scroll_to_item(this.repoAt);
  }

  move(by) {
    if (this.picking) return this.moveRepo(by);
    const n = this.rows().length;
    if (!n) return;
    this.at = Math.abs(by) > 1 ? Math.max(0, Math.min(n - 1, this.at + by)) : (this.at + by + n) % n;
    this.scroll.scroll_to_item(this.at);
  }

  icon(name, t) {
    const type = fileType(name);
    if (type?.icon) return svg(type.icon).size(14).flex_none().text_color(type.color);
    if (type?.text) return h_flex().w(14).h(14).flex_none().justify_center().items_center().text_size(type.text.length > 1 ? 8.5 : 11).font_bold().text_color(type.color).child(type.text);
    return svg("mods/claude-files/file.svg").size(14).flex_none().text_color(t.muted);
  }

  // The name with the matched letters in the accent color.
  name(row, t) {
    const hit = new Set(row.at), parts = [];
    for (let i = 0; i < row.e.name.length; i++) {
      const on = hit.has(i), last = parts[parts.length - 1];
      if (last && last.on === on) last.text += row.e.name[i]; else parts.push({ on, text: row.e.name[i] });
    }
    return h_flex().flex_none().max_w(420).overflow_hidden().text_color(t.foreground)
      .children(parts.map(p => p.on ? div().flex_none().font_bold().text_color(t.accent).child(p.text) : div().flex_none().child(p.text)));
  }

  // A found line: the file and line number, the text with what was typed marked, and the folder.
  textRow(r, i, t) {
    const q = this.query.trim().toLowerCase(), at = q ? r.text.toLowerCase().indexOf(q) : -1;
    const parts = at < 0 ? [[r.text, false]] : [[r.text.slice(0, at), false], [r.text.slice(at, at + q.length), true], [r.text.slice(at + q.length), false]];
    // A space at the edge of a piece would be dropped: keep it as a no-break space.
    const piece = ([text, on]) => { const el = div().flex_none().child(text.replace(/ /g, "\u00a0")); return on ? el.font_bold().text_color(t.accent) : el; };
    return h_flex().id(`ff-${i}`).h(ROW).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click(() => this.open(r))
      .child(this.icon(r.e.name, t))
      .child(h_flex().flex_none().max_w(260).overflow_hidden().child(div().flex_none().text_color(t.foreground).child(r.e.name)).child(div().flex_none().text_color(t.dim).child(`:${r.line}`)))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().text_size(12).text_color(t.muted).children(parts.filter(p => p[0]).map(piece)))
      .child(div().flex_none().max_w(210).truncate().text_size(11).text_color(t.dim).child(r.e.dir));
  }

  row(r, i, t) {
    if (MODE === "text") return this.textRow(r, i, t);
    return h_flex().id(`ff-${i}`).h(ROW).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click(() => this.open(r))
      .child(this.icon(r.e.name, t))
      .child(this.name(r, t))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(r.e.dir))
      .when(!!r.note, el => el.child(div().flex_none().text_size(10.5).text_color(r.note === "new" ? t.accent : r.note === "edited" ? t.ansi4 : t.dim).child(r.note)));
  }

  // The panel that slides in from the right: a filter box and the repositories, the searched one marked.
  repoPanel(t) {
    const rows = this.repoRows(), now = this.scope.kind === "repo" ? this.scope.repo.toLowerCase() : null;
    const line = (r, i) => {
      const name = lastPart(r.top), folder = r.prefix.slice(0, -name.length - 1).replace(/\/$/, ""), on = now ? r.top.toLowerCase() === now : r.here;
      return h_flex().id(`ff-repo-${i}`).h(ROW).flex_none().px(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(i === this.repoAt, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).on_click((_e, cx) => this.choose(r, cx))
        .child(svg("mods/claude-files/folder.svg").size(14).flex_none().text_color(on ? t.accent : t.muted))
        .child(div().flex_none().max_w(170).truncate().text_color(on ? t.accent : t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(folder));
    };
    // The width moves natively between 0 and PANEL; what is inside keeps its width and is cut off meanwhile.
    return div().id("ff-repos").h_full().flex_none().overflow_hidden().w(this.picking ? PANEL : 0).transition("width", { duration: 170, easing: "ease-out" })
      .child(v_flex().w(PANEL).h_full().pl(10).gap(6).border_l(1).border_color(t.border)
        .child(h_flex().h(28).flex_none().px(8).gap(6).items_center().rounded(7).border_1().border_color(t.border).bg(t.background)
          .child(Input.new(this.repoInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(rows.length
          ? v_flex().id("ff-repo-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.repoScroll).children(rows.map(line))
          : div().flex_1().px(8).text_size(11.5).text_color(t.dim).child(this.choices.length ? "No repository with that name" : "Looking for repositories…"))
        .child(div().flex_none().px(8).text_size(11).text_color(t.dim).child(`${rows.length} repositories · Enter chooses · Esc back`)));
  }

  render() {
    const t = theme(), rows = this.rows(), typed = !!this.query.trim(), kind = this.picking ? "pick" : this.scope.kind;
    const place = `${this.repos > 1 ? `${this.repos} repositories under ` : ""}${this.top ?? this.where.cwd ?? ""}`;
    const count = rows.length ? (this.total > rows.length ? `first ${rows.length} of ${this.total}${this.more ? "+" : ""}` : `${this.total} found`) : "Nothing matches";
    const note = this.state || (MODE === "text"
      ? this.query.trim().length < 3 ? `Text in ${place}` : (this.word ? "Whole word · " : "") + (this.searching ? (rows.length ? `${count} · still searching…` : "Searching…") : count + (this.took === null ? "" : ` · ${this.took} ms`))
      : typed
        ? this.searching ? "Searching…" : count + (this.took === null ? "" : ` · ${this.took} ms`)
        : MODE === "recent" ? `${this.recent.length} recent files` : `${this.files.length} files in ${place}`);
    const chip = (id, label, on, act) => h_flex().id(id).px(9).h(24).flex_none().max_w(190).rounded(6).items_center().cursor_pointer().text_size(11.5)
      .when(on, el => el.bg(t.selected).text_color(t.foreground)).when(!on, el => el.text_color(t.dim).hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => act(cx)).child(div().truncate().child(label));
    const chosen = this.scope.kind === "repo" ? `${lastPart(this.scope.repo)} ▾` : "Choose repo ▾";
    return v_flex().id(`${MODE}-find`).track_focus(this.handle).size_full().min_h(0).p(14).gap(8).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") { if (!this.picking) return this.close(); this.unpick(cx); }
        else if (k === "down") this.move(1);
        else if (k === "up") this.move(-1);
        else if (k === "pagedown") this.move(PAGE);
        else if (k === "pageup") this.move(-PAGE);
        else if (k === "tab" && MODE !== "recent") this.nextScope(cx);
        else if (k === "r" && e.modifiers?.alt && MODE !== "recent") this.pick(cx);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().flex_none().gap(8).items_center()
        .child(h_flex().h(36).flex_1().min_w(0).px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none().text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
        .when(MODE !== "recent", el => el.child(h_flex().flex_none().p(2).gap(2).rounded(8).border_1().border_color(t.border)
          .child(chip("ff-one", "This repo", kind === "one", cx => this.setScope({ kind: "one" }, cx)))
          .child(chip("ff-all", "All repos", kind === "all", cx => this.setScope({ kind: "all" }, cx)))
          .child(chip("ff-pick", chosen, kind === "repo" || kind === "pick", cx => this.pick(cx))))))
      .child(h_flex().flex_1().min_h(0).items_stretch()
        .child(v_flex().flex_1().min_w(0).min_h(0).gap(8)
          .when(MODE === "file" && !typed && rows.length > 0, el => el.child(div().flex_none().px(4).text_size(11).text_color(t.dim).child("Recently opened and written files")))
          .when(rows.length > 0, el => el.child(v_flex().id("ff-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
            .children(rows.map((r, i) => this.row(r, i, t)))))
          .when(rows.length === 0, el => el.child(div().flex_1())))
        .child(this.repoPanel(t)))
      .child(h_flex().flex_none().px(4).gap(10).items_center().text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(note))
        .child(div().flex_none().child(LABEL.keys)));
  }
}
