// The Review tab: every file a branch changed against its base, the diff of each, and review notes that go to the
// agent's prompt in one block. Ctrl+Shift+D (or the palette) opens it as a tiny dialog that only finds or makes the
// space's Review tab and points it at the agent's folder, then closes.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle, Editor, EditorState, TextView } from "gpui-base";
import { exec, readTextFile, writeTextFile, appHome, home, settings, props, openOverlay, closeOverlay, focused, panes, spaces, agents, run, shared, setShared, checking, window, watchFolder, knownAgents } from "herdr";
import { theme, page as pageOf, card as cardOf, pill, num, guard } from "./style.js";
import { agentPane, sendToAgent, reference, openFile, paneName, navGo, agentKind, agentWord, AGENT } from "./open.js";
import { homeOf, repoState, repoTop, watching } from "./repo.js";
import { ROW, CHAR, FONT, CONTEXTS, diffArgs, build, addedFile, newLine, palette, row } from "./diff.js";
import { notesKey, loadNotes, updateNotes, noteChanged, newId, notesBlock, quoteOf, followNotes, tipName } from "./notes.js";

// Reads that write nothing under .git and start no fsmonitor daemon.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const LIST = 340, FILE_ROW = 24, EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// A file's bar in the one scroll (with the gap above it), and its Viewed box and ⋯ from the right edge.
const BAR = 46, VIEWED_W = 86, MORE_W = 30, BAR_PAD = 10, REPO_BAR = 50;
// The most diff lines a fresh reviewer gets; the files left over are named only.
const REVIEW_LINES = 3000;
// Who a review can run on, as the Reviewer's view offers them: a Claude model (claude --model), or Codex with the model
// and effort of its own configuration. Only those whose program is installed are shown.
const REVIEWERS = { sonnet: { name: "Sonnet", tip: "Claude Sonnet: quick, and spares your plan's limits" },
  opus: { name: "Opus", tip: "Claude Opus: looks deeper, uses more of your plan" }, fable: { name: "Fable", tip: "Claude Fable" },
  codex: { name: "Codex", tip: "Codex, with the model and effort set in it; uses your Codex plan" } };
const reviewer = m => REVIEWERS[m]?.name ?? m;
// /code-review's levels, cheapest first, and its findings' severities in the view.
const CODE_LEVELS = { low: "Few findings, the surest ones; quickest", medium: "A balanced review", high: "More findings, some less certain",
  xhigh: "Many findings; takes longer", max: "Every finding it can make: starts many reviewer agents, the costliest" };
// Codex names its findings P0 (the worst) to P3.
const SEVERITY_COLOR = (t, sev) => sev === "important" || sev === "p0" || sev === "p1" ? t.ansi1 : sev === "pre_existing" || sev === "pre-existing" || sev === "p2" ? t.blocked : sev === "nit" || sev === "p3" ? t.dim : t.muted;
const LEVEL_COLOR = (t, level) => level === "high" ? t.ansi1 : level === "medium" ? t.blocked : t.dim;
const slash = p => p.replace(/\\/g, "/");
// Files by folder, then name: each folder heads a list once.
const folderOf = p => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
const byFolder = (a, b) => folderOf(a.path).localeCompare(folderOf(b.path)) || a.path.localeCompare(b.path);
const thousands = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
// What Changes compares, each with the line under it in the compare menu ("turn" is kept for what 1.9.0 stored).
// "The agent's edits" gets its name where it is shown (compareLabel).
const MODES = { session: "The agent's edits", turn: "The agent's edits", local: "Uncommitted", branch: "Branch", last: "Last commits", commit: "Commit", pr: "Pull request" };
const MODE_TIPS = { session: "Every turn of its session", turn: "Every turn of its session",
  local: "What is not committed yet, new files included", branch: "Everything since the branch left its base",
  last: "The last commits and what is not committed", commit: "One commit, by hash or name",
  pr: "A branch against the one it goes into, both fetched first" };
// Test files by their usual folders and names, code by its extension: code that changed with no test is marked.
const TEST_DIR = /(^|\/)(tests?|__tests__|specs?|e2e)\//i;
const TEST_NAME = /\.(test|spec)\.[^/]+$|(Test|Tests|IT)\.(java|kt|scala|groovy)$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/;
const CODE = /\.(java|kt|kts|scala|groovy|js|mjs|cjs|jsx|ts|tsx|py|go|rb|php|cs|c|cc|cpp|h|hpp|rs|swift|drl)$/i;
// What an empty base field means, shown in it.
const EMPTY = { branch: "empty: origin/HEAD", last: "how many? empty: 1", commit: "empty: HEAD", pr: "branch, or target...branch", local: "", turn: "", session: "" };
const STATUS = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "type changed", "?": "new, not in git" };
// Viewed marks kept over all branches, the oldest given up first, and contents kept per file.
const MARKS = 3000, CONTENTS = 5;
const zero = sha => /^0+$/.test(sha ?? "");
const clock = ms => new Date(ms).toTimeString().slice(0, 5);
// A time today as 14:02, on another day with its date.
const when = ms => new Date(ms).toDateString() === new Date().toDateString() ? clock(ms) : `${new Date(ms).toISOString().slice(0, 10)} ${clock(ms)}`;

// The summary's numbers, worked out once per list read and not in a render.
// How risky a change looks from its path and size alone, a guide for where to look first: { level, why }, level 2 high,
// 1 medium, 0 low. A file's words come from its folders and name, split at / . _ - and camel case.
const SECURITY = new Set(["auth", "authn", "authz", "authentication", "authorization", "login", "logon", "security", "permission",
  "permissions", "crypto", "cipher", "password", "passwords", "token", "tokens", "secret", "secrets", "credential", "credentials",
  "oauth", "oauth2", "jwt", "acl", "acls", "saml", "sso", "certificate", "keystore"]);
const SHARED = new Set(["service", "repository", "dao", "util", "utils", "helper", "helpers", "common", "shared"]);
const RISKY = [
  [2, "migration", /(^|\/)(migrations?|changelogs?|liquibase|flyway)\/|\.sql$/i],
  [2, "dependencies", /(^|\/)(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|requirements[\w-]*\.txt|pyproject\.toml|go\.(mod|sum)|Cargo\.(toml|lock)|[^/]+\.csproj)$/i],
  [2, "build and deploy", /(^|\/)(Jenkinsfile|\.gitlab-ci\.yml|bitbucket-pipelines\.yml|Dockerfile[^/]*|docker-compose[^/]*\.ya?ml)$|(^|\/)(\.github\/workflows|helm|k8s|kubernetes)\/|\.tf$/i],
  [1, "configuration", /(^|\/)(application[^/]*\.(properties|ya?ml)|\.env[^/]*|settings\.json|[^/]+\.(env|conf|ini|properties))$/i],
];
function riskOf(f, testsChanged) {
  const p = f.rel ?? f.path, why = [];
  const raise = (l, w) => why.push([l, w]);
  // Tests and docs are not where a change breaks something, however large.
  const test = TEST_DIR.test(p) || TEST_NAME.test(p), doc = /\.(md|markdown|txt|adoc|rst)$|(^|\/)docs?\//i.test(p);
  if (!test && !doc) {
    for (const [l, w, re] of RISKY) if (re.test(p)) raise(l, w);
    const words = p.split(/[\/._-]+|(?<=[a-z0-9])(?=[A-Z])/).map(x => x.toLowerCase());
    if (words.some(x => SECURITY.has(x))) raise(2, "security");
    else if (CODE.test(p) && words.some(x => SHARED.has(x))) raise(1, "shared code");
    if (f.status === "D") raise(2, "deleted");
    const lines = f.add + f.del;
    if (lines > 300) raise(2, `${lines} lines`);
    else if (lines > 100) raise(1, `${lines} lines`);
    if (!testsChanged && CODE.test(p)) raise(1, "no test changed");
  }
  // The weightiest reason first: it is the one a file's bar shows.
  why.sort((a, b) => b[0] - a[0]);
  return { level: why[0]?.[0] ?? 0, why: why.map(x => x[1]) };
}
// The risk of each file of a list, with whether any test changed in it.
const withRisk = files => { const tests = files.some(f => TEST_DIR.test(f.rel ?? f.path) || TEST_NAME.test(f.rel ?? f.path)); for (const f of files) f.risk = riskOf(f, tests); return files; };
const riskFirst = (a, b) => (a.repo ?? 0) - (b.repo ?? 0) || (b.risk?.level ?? 0) - (a.risk?.level ?? 0) || byFolder(a, b);

function statsOf(files) {
  const s = { files: files.length, add: 0, del: 0, added: 0, changed: 0, deleted: 0, renamed: 0, tests: 0, code: 0 };
  for (const f of files) {
    s.add += f.add; s.del += f.del;
    if (f.status === "A" || f.status === "?") s.added++;
    else if (f.status === "D") { s.deleted++; continue; }
    else if (f.status === "R" || f.status === "C") s.renamed++;
    else s.changed++;
    if (TEST_DIR.test(f.path) || TEST_NAME.test(f.path)) s.tests++;
    else if (CODE.test(f.path)) s.code++;
  }
  return s;
}

// The repository's entry in the hook's turns.json: { last, file, at }, or null.
async function turnsEntry(root, on) {
  const where = await homeOf(on);
  if (!where) return null;
  try {
    const all = JSON.parse(await readTextFile(`${where}/.claude/run/herdr-recent/turns.json`, { on }) ?? "{}");
    const key = Object.keys(all).find(k => k.toLowerCase() === root.replace(/\\/g, "/").toLowerCase());
    return key ? all[key] ?? null : null;
  } catch { return null; }
}

// The repository's sessions from the hook's sessions file: id -> { start, end, first, at, terminal, turns, paths, cut }.
async function sessionsOf(entry, on) {
  const where = entry?.file ? await homeOf(on) : null;
  if (!where) return {};
  try { return JSON.parse(await readTextFile(`${where}/.claude/run/herdr-recent/sessions/${entry.file}`, { on }) ?? "{}").sessions ?? {}; }
  catch { return {}; }
}

// Markdown cut into parts at headings, and at blank lines once a part is long, never inside a fenced code block.
function mdParts(text) {
  const parts = [];
  let part = [], fence = null;
  for (const line of String(text).replace(/\r\n/g, "\n").split("\n")) {
    const mark = line.match(/^\s*(```+|~~~+)/);
    if (mark) fence = fence === null ? mark[1][0] : line.trim().startsWith(fence) ? null : fence;
    const cut = fence === null && part.length && (/^#{1,3}\s/.test(line) || (part.length > 40 && !line.trim()));
    if (cut) { parts.push(part.join("\n")); part = []; }
    if (!(cut && !line.trim())) part.push(line);
  }
  if (part.length) parts.push(part.join("\n"));
  return parts.filter(p => p.trim());
}

// A terminal title without the marks Claude Code puts before it (✳, a spinner).
const bare = t => String(t ?? "").replace(/^[^\p{L}\p{N}/]+/u, "").trim();
// A plan file among the paths the agent wrote: under a plans/ folder, or a superpowers spec (as the turn hook finds them).
const PLAN_FILE = /(^|\/)(plans|superpowers\/specs)\/([^/]+\/){0,3}[^/]+\.md$/i;
// From one time to another, the second without its date on the same day.
const span = (from, to) => `${when(from)}–${new Date(from).toDateString() === new Date(to).toDateString() ? clock(to) : when(to)}`;


export default class Review extends View {
  init(_props, cx) {
    // A copy opened as the scope or the View menu is only that (menuView); it asks the tab through shared state.
    if (props()?.menu) { this.asMenu = true; return; }
    // Opened as a dialog: find or make the space's Review tab, then close.
    if (props()?.overlay) { this.launcher = true; if (!checking()) this.launch(); closeOverlay(props().overlay); return; }
    this.handle = cx.focus_handle();
    try { this.store = JSON.parse(localStorage.getItem("state") || "{}"); } catch { this.store = {}; }
    this.store.base ??= {}; this.store.viewed ??= {};
    this.where = null; this.seen = 0; this.root = null; this.branch = ""; this.on = null; this.label = ""; this.range = null;
    this.files = []; this.rows = []; this.error = null; this.loading = false; this.say = "";
    // `scope`: what the list shows, for the summary's sentence; `stats`: its numbers; `defaults`: the scope of a
    // repository none was picked for; `id`: this copy, for the answers of its menus.
    this.scope = null; this.stats = null; this.defaults = {}; this.id = `${Date.now()}:${Math.random()}`;
    // The repository's saved agent sessions, and the turn of one picked in the summary (null: all its turns).
    this.sessions = {}; this.sessionsFor = null; this.turnPick = null;
    // The session's other repositories (session-repos.json): [{ root, name, branch, s, i }], i from 1.
    this.others = []; this.othersKey = null; this.multi = false;
    // A fresh Claude's review of the session (reviewer.py keeps it per session), and the one under way.
    this.aiReview = null; this.reviewing = null; this.reviewError = null;
    // /code-review's answer for the session (reviewer.py --detach keeps it), and whether one is being started.
    this.codeReview = null; this.codeStarting = false;
    // One scroll of every file's diff (stream*): the diffs read so far by path, what to read next, the files opened or
    // folded by hand (else a viewed file is folded), and a count of changes that the rows are worked out again for.
    this.streamDiffs = new Map(); this.streamQueue = []; this.folded = new Map(); this.streamVer = 0; this.streamTag = 0;
    this.streamScroll = VirtualListScrollHandle.new();
    this.current = null; this.view = null; this.diffNote = ""; this.sel = null; this.shift = false;
    this.notes = []; this.notesAt = 0; this.editing = null; this.noting = false; this.typing = false;
    this.listScroll = VirtualListScrollHandle.new(); this.diffScroll = VirtualListScrollHandle.new();
    this.drafts = new Map(); // notes typed and left with Esc, by what they are on
    this.filter = InputState.new({ placeholder: "Filter paths (Ctrl+F)" });
    this.filter.on("change", (_e, cx) => { this.group(); cx.notify(); });
    // One field per mode, so that each can say what it takes: a field's placeholder is fixed when it is made.
    this.baseInputs = {};
    for (const m of Object.keys(MODES)) {
      const input = this.baseInputs[m] = InputState.new({ placeholder: EMPTY[m] });
      input.on("submit", (_e, cx) => this.setBase(m, input.value().trim(), cx));
    }
    this.noteInput = InputState.new({ placeholder: "Note for the agent, Enter saves" });
    this.noteInput.on("submit", (_e, cx) => this.saveNote(cx));
    for (const input of [this.filter, ...Object.values(this.baseInputs), this.noteInput]) {
      input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
      input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    }
    // The programs a review can run with (null until known: then all are offered).
    this.clis = null;
    if (checking()) return;
    cx.spawn(async cx => {
      try { this.clis = new Set((await knownAgents()).filter(a => a.installed).map(a => a.key)); cx.notify(); } catch { /* all are offered */ }
    });
    this.handle.focus();
    // The space this tab belongs to, given by the launcher: a copy cannot see its own pane, and it reloads.
    const want = shared("review")?.want;
    this.space = props()?.space ?? focused()?.space ?? null;
    this.target(want && want.space === this.space ? want : this.here(this.space), cx);
    cx.timer.every(15000, cx => { if (window()?.active !== false && this.shown()) this.refresh(cx); });
    // A /code-review under way runs on its own: its answer is read until it is done.
    cx.timer.every(3000, cx => { if (this.codeReview?.running) cx.spawn(async cx => { await this.readCodeReview(); cx.notify(); }); });
    // Read again at once when the tab comes into view (its tab to the front, or the window back), and when an agent
    // of this space stops working: what it changed shows without waiting for the 15 seconds.
    let seen = this.shown() && window()?.active !== false, working = new Set();
    cx.timer.every(1000, cx => {
      this.answer(cx);
      this.eye?.beat();
      const now = this.shown() && window()?.active !== false;
      const busy = new Set(agents().filter(a => a.space === this.space && a.status === "working").map(a => a.pane));
      const stopped = [...working].some(pane => !busy.has(pane));
      working = busy;
      if (now && (!seen || stopped)) this.refresh(cx);
      seen = now;
    });
    // The pane is headed "Review" rather than the mod's name (there is one Review tab per space).
    const named = () => {
      const tabs = new Set(spaces().find(s => s.id === this.space)?.tabs.map(t => t.id) ?? []);
      const pane = panes().find(p => p.mod === "review" && tabs.has(p.tab));
      if (pane && pane.name === null) run("pane.rename", { pane: pane.pane, name: "Review" });
    };
    named(); cx.timer.every(5000, named);
  }

  // The agent's folder in a space (the shown one by default), else a terminal's there, else the space's.
  here(id = focused()?.space) {
    const space = spaces().find(s => s.id === id) ?? spaces().find(s => s.active);
    const tabs = new Set((space?.tabs ?? []).map(t => t.id)), inSpace = panes().filter(p => p.terminal && tabs.has(p.tab));
    // The agent the person is in (or just clicked in the agents overview) first; else the one agentPane() picks.
    const f = focused(), mine = space?.id === f?.space ? inSpace.find(p => p.pane === f?.pane && p.app) : null;
    const pane = mine ?? (space?.id === f?.space ? agentPane() : null) ?? inSpace.find(p => p.app) ?? inSpace[0];
    return { cwd: pane?.cwd ?? space?.folder ?? null, on: space?.machine ?? null, space: space?.id ?? null, at: Date.now() };
  }

  launch() {
    const want = this.here(), space = spaces().find(s => s.id === focused()?.space) ?? spaces().find(s => s.active);
    setShared("review", { ...(shared("review") ?? {}), want });
    const tabs = new Set((space?.tabs ?? []).map(t => t.id));
    const mine = panes().find(p => p.mod === "review" && tabs.has(p.tab));
    if (mine) run("tab.select", { id: mine.tab });
    else run("tab.new", { mod: "review", name: "Review", ...(space ? { space: space.id, props: { space: space.id } } : {}) });
  }

  // True while this tab is the one in front.
  shown() {
    const tab = focused()?.tab;
    // This copy's own tab, in its own space: a Review in front in another space does not count.
    if (this.space && !spaces().find(s => s.id === this.space)?.tabs.some(t => t.id === tab)) return false;
    return Boolean(tab && panes().some(p => p.tab === tab && p.mod === "review"));
  }

  save() { try { localStorage.setItem("state", JSON.stringify(this.store)); } catch { /* not kept */ } }
  // A commit handed over by History is shown without being kept: the mode chosen here stays for the next opening.
  pref() { return (this.root && this.override?.root === this.root && this.override) || (this.root && this.store.base[this.root]) || { mode: this.defaults[this.root] ?? "branch", arg: "" }; }
  mode() { return this.pref().mode; }
  key() { return this.root ? notesKey(this.root, this.reviewed()) : null; }
  // The branch the notes and the Viewed marks belong to: a pull request's own, else the one checked out.
  reviewed() { return this.mode() === "pr" && this.pr?.root === this.root ? this.pr.source : this.branch; }
  git(args, timeout = 30000) { return this.gitIn(this.root ?? this.where?.cwd, args, timeout); }
  // Git in one repository: a session's other ones have their own.
  gitIn(cwd, args, timeout = 30000) {
    return exec("git", [...READ, ...args], { cwd, on: this.on, timeout })
      .catch(e => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
  }
  // A path of the list on disk: one of another repository of the session starts with that repository's name.
  absOfPath(p) {
    const o = (this.others ?? []).find(o => p.startsWith(`${o.name}/`));
    return o ? `${o.root}/${p.slice(o.name.length + 1)}` : `${this.root}/${p}`;
  }
  note(text, cx) {
    this.say = text;
    cx.spawn(async cx => { await cx.sleep(3000); if (this.say === text) { this.say = ""; cx.notify(); } });
    cx.notify();
  }

  target(where, cx) {
    this.where = where; this.seen = where?.at ?? Date.now(); this.on = where?.on ?? null; this.root = null;
    // History hands over a mode with its argument (a commit to show): taken once the repository is known.
    this.wantBase = where?.mode ? { mode: where.mode, arg: where.arg ?? "" } : null;
    if (this.wantBase) this.store.page = "changes";
    this.override = null;
    this.wantPath = where?.path ?? null; // and a file of it to open
    this.current = null; this.view = null; this.sel = null; this.files = []; this.rows = []; this.listed = null; this.scope = null; this.stats = null;
    this.turnPick = null; this.folded = new Map(); this.streamDiffs = new Map(); this.streamTag++; this.streamVer++;
    this.opening = true;
    this.refresh(cx);
  }

  setBase(mode, arg, cx) {
    if (!this.root) return;
    // What was typed is kept for each mode: a branch typed in Branch is there again after a look at Uncommitted.
    const was = this.pref(), stored = this.store.base[this.root];
    this.override = null; this.turnPick = null; this.folded = new Map();
    const args = { ...(stored?.args ?? {}), ...(stored ? { [stored.mode]: stored.arg } : {}), ...(was !== stored ? { [was.mode]: was.arg } : {}), [mode]: arg };
    this.store.base[this.root] = { mode, arg, args };
    this.save();
    this.baseInputs[mode].set_value(arg);
    // Asked for by name: what the remote has now, not what was fetched some time ago.
    if (mode === "pr") this.pr = null;
    this.refresh(cx);
    cx.notify();
  }

  // The branch a branch leaves from by default: the remote's own, else one of the usual names. "" when there is none.
  async defaultBase() {
    const sym = await this.git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    if (sym.code === 0 && sym.stdout.trim()) return sym.stdout.trim();
    for (const name of ["origin/main", "origin/master", "origin/develop", "main", "master", "develop"])
      if ((await this.git(["rev-parse", "--verify", "--quiet", `${name}^{commit}`])).code === 0) return name;
    return "";
  }

  // A pull request without its host: "branch" or "target...branch", fetched from the remote and found among its
  // branches. { root, arg, source, target, ref, into }: the two as typed, and the refs they are here.
  async findPr(root, arg) {
    const [first, second] = arg.split(/\s*\.{2,3}\s*/), typed = { source: second ?? first, target: second === undefined ? "" : first };
    if (!typed.source) throw new Error("Type the pull request's branch and press Enter, or pick one from Branches");
    // A name that starts with a dash would be an option to git.
    if ([typed.source, typed.target].some(n => n.startsWith("-") || /[\s:^~?*[\\]/.test(n))) throw new Error(`Not a branch name: ${arg}`);
    const remotes = (await this.git(["remote"])).stdout.split(/\r?\n/).filter(Boolean);
    if (!typed.target) typed.target = await this.defaultBase();
    if (!typed.target) throw new Error("No default branch found: type target...branch");
    const split = name => {
      const own = remotes.find(r => name.startsWith(`${r}/`));
      return { remote: own ?? (remotes.includes("origin") ? "origin" : remotes[0]), name: own ? name.slice(own.length + 1) : name };
    };
    const ends = [split(typed.source), split(typed.target)];
    // Only the two branches, and never a question for a password: this runs where nobody could answer it.
    const failed = [];
    for (const end of ends) {
      if (!end.remote) continue;
      const r = await this.git(["-c", "credential.interactive=false", "-c", "core.askPass=", "fetch", "--quiet", "--no-tags", end.remote, `+refs/heads/${end.name}:refs/remotes/${end.remote}/${end.name}`], 90000);
      if (r.code !== 0) failed.push(`${end.name}: ${r.stderr.trim().split(/\r?\n/)[0] || "git did not answer"}`);
    }
    const found = async (end, typedName) => {
      for (const ref of [end.remote && `refs/remotes/${end.remote}/${end.name}`, `refs/heads/${typedName}`])
        if (ref && (await this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0) return ref;
      throw new Error(failed.length ? `Could not fetch ${failed[0]}` : `No branch ${typedName}`);
    };
    const ref = await found(ends[0], typed.source), into = await found(ends[1], typed.target);
    return { root, arg, source: ends[0].name, target: ends[1].name, ref, into, failed: failed[0] ?? null };
  }

  // The remote's branches, the one committed to last first, for the Branches menu.
  async openBranches(cx) {
    const r = await this.git(["for-each-ref", "refs/remotes", "--sort=-committerdate", "--count=16", "--format=%(refname:lstrip=2)%09%(symref)%09%(committerdate:relative)%09%(authorname)%09%(subject)"]);
    this.branches = r.code === 0 ? r.stdout.split(/\r?\n/).filter(Boolean).map(l => l.split("\t")).filter(b => !b[1]).slice(0, 14).map(([name, , at, who, subject]) => ({ name, at, who, subject })) : [];
    this.openMenu("branches", cx);
  }

  // Every branch of every remote, for a list that lacks a new one.
  fetchAll(cx) {
    cx.spawn(async cx => {
      this.note("Fetching the branches…", cx);
      const r = await this.git(["-c", "credential.interactive=false", "-c", "core.askPass=", "fetch", "--quiet", "--all"], 120000);
      if (r.code === 0) await this.openBranches(cx); else this.note(`Not fetched: ${r.stderr.trim().split(/\r?\n/)[0] || "git did not answer"}`, cx);
    });
  }

  // [id, session] by its id; with none, the newest of this space's agent, else the repository's newest.
  sessionFor(id) {
    const list = Object.entries(this.sessions ?? {}).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0));
    if (id) return list.find(([k]) => k === id) ?? null;
    const here = agents().filter(a => a.space === this.space).map(a => a.address);
    return list.find(([, s]) => s.terminal && here.some(at => at === s.terminal || at.endsWith(`/${s.terminal}`))) ?? list[0] ?? null;
  }

  // Watches the repository, so that git runs only when something in it changed (repo.js).
  watchRepo(root, cx) {
    if (this.on || this.eye?.root === root) return;
    this.eye?.pending?.cancel(); this.eye?.end();
    const eye = this.eye = { root, ...watching(root) };
    cx.spawn(async cx => {
      try {
        while (this.eye === eye) { eye.pending = watchFolder(root); eye.changed(await eye.pending); }
      } catch { eye.end(); await cx.sleep(15000); if (this.eye === eye) this.eye = null; }
    });
  }

  // The changed files against the base: committed on the branch, staged, unstaged and untracked.
  // `force`: asked for by the person, so git is asked too.
  refresh(cx, force = false) {
    if (!this.where?.cwd) { this.error = "No folder: open a terminal in a repository first"; return; }
    // Asked for while a read runs (a new base, another folder): read again when it ends.
    if (this.loading) { this.again = true; return; }
    this.loading = true; this.again = false;
    cx.spawn(async cx => {
      try {
        const root = await repoTop(this.where.cwd, this.on);
        if (!root) { this.root = null; this.files = []; this.group(); this.error = `Not a git repository: ${this.where.cwd}`; return; }
        this.watchRepo(root, cx);
        // Another repository: what was listed last no longer counts (`seen` is the request taken, not this).
        if (root !== this.root) { this.root = root; this.baseInputs[this.mode()].set_value(this.pref().arg); this.listed = null; }
        if (this.wantBase) {
          const { mode: m, arg: a } = this.wantBase, was = this.store.base[root];
          this.override = { root, mode: m, arg: a, args: { ...(was?.args ?? {}), ...(was ? { [was.mode]: was.arg } : {}), [m]: a } };
          this.baseInputs[m].set_value(a); this.wantBase = null;
        }
        // What the hook saved here: the sessions (read again only when the hook wrote since). The session the pages are
        // about: the one picked in the header, else (or once it is gone) the newest of this space's agent.
        const entry = await turnsEntry(root, this.on);
        if (this.sessionsFor?.root !== root || this.sessionsFor.at !== entry?.at) { this.sessions = await sessionsOf(entry, this.on); this.sessionsFor = { root, at: entry?.at }; }
        let picked = this.store.sess?.[root] ?? "";
        // Opened (a new tab, Ctrl+Shift+D): a session picked before whose agent no longer runs gives way to the newest.
        if (this.opening) {
          this.opening = false;
          const was = picked ? this.sessionFor(picked) : null;
          if (was && !this.agentOf(was[1])) { delete this.store.sess[root]; this.save(); picked = ""; }
        }
        this.session = this.sessionFor(picked) ?? (picked ? this.sessionFor("") : null);
        // Nothing picked to compare yet: Claude's edits in the session, else what is not committed.
        if (!this.store.base[root] && this.override?.root !== root && !(root in this.defaults)) this.defaults[root] = this.session ? "session" : "local";
        let { mode, arg } = this.pref();
        // The last turn was a scope of its own up to 1.9.0: it is a turn of the session now. No session: Uncommitted.
        if (mode === "turn") mode = "session";
        if (mode === "session" && !this.session) mode = "local";
        await this.readOthers();
        await this.readSessionFiles();
        await this.readLedgers();
        await this.readAiReview();
        await this.readCodeReview();
        // What the list depends on, read at once (the timer refreshes every 15 seconds): the branch, HEAD, the base
        // ref's commit, git status, and the line counts against the base found last time, which holds while HEAD and
        // the base ref stay where they were. When none of it moved, the list stands and only the diff on show is read
        // again. The base branch's name is the one found last time for this base.
        if (mode === "pr" && (this.pr?.root !== root || this.pr.arg !== arg)) { this.pr = null; this.listed = null; this.pr = await this.findPr(root, arg); }
        const ref = mode === "pr" ? this.pr.ref : mode === "commit" ? arg || "HEAD" : mode === "branch" ? (arg || (this.refFor === root ? this.refName : null)) : null;
        const last = this.listed?.root === root ? this.listed : null;
        const session = mode === "session" ? this.session : null;
        const state = await repoState(root, this.on, cx, { force });
        if (!state) throw new Error("git status failed");
        // The state read last time still stands: nothing changed, so the base and the counts did not either.
        const rested = last && last.started === state.started && last.ref === ref && !this.error;
        const [refRun, counts] = rested ? [last.refRun, { code: 0, stdout: last.counts }] : await Promise.all([
          ref ? this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) : null,
          // Between two saved trees nothing can change.
          last?.range.length === 2 ? { code: 0, stdout: last.counts } : last ? this.git(["diff", "-z", "--numstat", "-M", ...last.range], 60000) : null]);
        const { branch, head: commit, fresh } = state, head = commit?.slice(0, 9) ?? "";
        this.branch = branch || (head ? `detached at ${head}` : "");
        const known = mode === "last" || mode === "local" || mode === "turn" || mode === "session" || ref !== null;
        const saved = session ? `${session[0]}|${session[1].end}|${this.turnPick}|${this.others.map(o => o.s.end).join(",")}` : null;
        const seen = known ? [mode, arg, ref, refRun?.stdout, state.print, saved].join("\n") : null;
        if (seen && last && seen === last.seen && counts?.code === 0 && counts.stdout === last.counts && !this.error) {
          if (!rested && last.range.length === 1) {
            // A changed line changed again leaves the status and the counts as they were: the diffs are asked again.
            this.streamTag++;
            await this.checkViewed(this.files); this.streamVer++;
            if (this.current && !this.stream()) this.load(this.current, cx, { keep: true });
          }
          last.started = state.started; last.ref = ref; last.refRun = refRun;
          return;
        }
        // `only`: the paths a session's turns changed; what only others changed between its turns is left out.
        let base = null, tip = null, label = "", scope = { mode }, only = null;
        const verify = async ref => { const r = await this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]); return r.code === 0 ? r.stdout.trim() : null; };
        if (mode === "session") {
          const [id, s] = session, pick = this.turnPick !== null ? s.turns?.[this.turnPick] ?? null : null;
          // The whole session: its first turn's start to its last turn's end; a picked turn: that turn.
          base = pick ? pick.before : s.start; tip = pick ? pick.after : s.end;
          const [ok, ok2] = await Promise.all([base, tip].map(id => this.git(["cat-file", "-e", `${id}^{tree}`])));
          if (ok.code !== 0 || ok2.code !== 0) throw new Error("This session's saved work trees are gone from git (cleaned up)");
          label = pick ? `turn ${this.turnPick + 1} of the session "${this.nameOf(s)}"` : `the session "${this.nameOf(s)}"`;
          scope = { mode, id, s, pick: pick ? this.turnPick : null };
          if (!pick && !s.cut) only = new Set(s.paths ?? []);
        } else if (mode === "local") {
          // The work tree against HEAD (nothing committed yet: against nothing).
          base = commit ?? EMPTY_TREE;
          label = "uncommitted changes";
        } else if (mode === "last") {
          const n = Math.max(1, parseInt(arg, 10) || 1);
          base = await verify(`HEAD~${n}`) ?? EMPTY_TREE;
          label = `the last ${n} commit${n > 1 ? "s" : ""} and uncommitted changes`;
          scope = { mode, n };
        } else if (mode === "commit") {
          const ref = arg || "HEAD";
          tip = refRun?.code === 0 ? refRun.stdout.trim() : null;
          if (!tip) throw new Error(`No commit ${ref}`);
          base = await verify(`${tip}^`) ?? EMPTY_TREE;
          label = `commit ${tip.slice(0, 9)}`;
          const subject = await this.git(["log", "-1", "--format=%s", tip]);
          scope = { mode, tip, subject: subject.code === 0 ? subject.stdout.trim() : "" };
        } else if (mode === "pr") {
          const { source, target, into, failed } = this.pr;
          tip = refRun?.code === 0 ? refRun.stdout.trim() : null;
          if (!tip) throw new Error(`No branch ${source}`);
          const [mb, many] = await Promise.all([this.git(["merge-base", into, tip]), this.git(["rev-list", "--count", `${into}..${tip}`])]);
          if (mb.code !== 0) throw new Error(`${source} and ${target} have no commit in common`);
          base = mb.stdout.trim();
          label = `the pull request of ${source} into ${target} (merge base ${base.slice(0, 9)})`;
          scope = { mode, source, target, tip, n: +many.stdout.trim() || 0, failed };
        } else {
          let ref = arg;
          if (!ref) {
            ref = await this.defaultBase();
            this.refFor = root; this.refName = ref;
          }
          if (!ref || !(await verify(ref))) throw new Error(ref ? `No branch ${ref}: type another base and press Enter` : "No default branch found: type a base and press Enter");
          const mb = await this.git(["merge-base", "HEAD", ref]);
          if (mb.code !== 0) throw new Error(`${ref} and HEAD have no commit in common`);
          base = mb.stdout.trim();
          label = `changes against ${ref} (merge base ${base.slice(0, 9)})`;
          scope = { mode, ref, base };
        }
        const range = tip ? [base, tip] : [base];
        // New files come from the git status read above: no second walk of the work tree.
        const { files, num } = await this.filesBetween(range);
        const others = tip ? null : fresh;
        if (others) {
          for (const path of others) files.push({ path, old: null, status: "?", sig: "0", add: 0, del: 0, fresh: true });
        }
        if (only) files.splice(0, files.length, ...files.filter(f => only.has(f.path) || (f.old && only.has(f.old))));
        // The session's other repositories: their files under the repository's name, each read in its own, all turns
        // or the same turn there (a turn starts at the same time in each).
        if (mode === "session") {
          const turn = scope.pick !== null ? session[1].turns[scope.pick] : null;
          for (const o of this.others) {
            const t = turn ? (o.s.turns ?? []).find(x => x.from === turn.from) : null;
            if (turn && !t) continue;
            const r = t ? [t.before, t.after] : [o.s.start, o.s.end], keep = t || o.s.cut ? null : new Set(o.s.paths ?? []);
            let got;
            try { got = (await this.filesBetween(r, o.root)).files; } catch { continue; }
            for (const x of got) {
              if (keep && !keep.has(x.path) && !(x.old && keep.has(x.old))) continue;
              files.push({ ...x, root: o.root, rel: x.path, oldRel: x.old, path: `${o.name}/${x.path}`, old: x.old ? `${o.name}/${x.old}` : null, range: r, repo: o.i });
            }
          }
        }
        // By repository, folder, then name (by path, a root file after docs/ made its folder's heading come twice).
        withRisk(files);
        files.sort(this.store.riskSort ? riskFirst : (a, b) => (a.repo ?? 0) - (b.repo ?? 0) || byFolder(a, b));
        this.multi = files.some(x => x.repo);
        await this.checkViewed(files);
        this.files = files; this.range = range; this.base = base; this.label = label; this.error = null;
        this.scope = scope; this.stats = statsOf(files); this.streamTag++; this.streamVer++;
        const listed = new Set(files.map(f => f.path));
        for (const path of this.streamDiffs.keys()) if (!listed.has(path)) this.streamDiffs.delete(path);
        this.listed = seen && num.code === 0 ? { root, range, seen, counts: num.stdout, started: state.started, ref, refRun } : null;
        this.group();
        // The diff on show follows the file; a file that is gone from the list closes.
        const still = this.current && files.find(f => f.path === this.current.path);
        if (still) { this.current = still; if (!this.stream()) this.load(still, cx, { keep: true }); }
        else if (this.current) { this.current = null; this.view = null; }
        if (this.wantPath) { const want = files.find(f => f.path === this.wantPath); this.wantPath = null; if (want) { if (this.stream()) this.jumpTo(want.path, cx); else this.load(want, cx); } }
        // Nothing on show: the first file, so that the diff side is not empty.
        if (!this.current && !this.stream() && this.rows.some(r => r.file)) this.load(this.rows.find(r => r.file).file, cx);
        if (this.notesAt === 0 || this.notesFor !== this.key()) await this.reloadNotes();
        if (this.notes.length) await this.followLines();
      } catch (e) { this.error = String(e?.message ?? e); this.files = []; this.scope = null; this.stats = null; this.group(); }
      finally { this.loading = false; if (this.again) this.refresh(cx); cx.notify(); }
    });
  }

  // A viewed file stays viewed only while its content is the one that was looked at.
  async sigs(files) {
    const worktree = files.filter(f => f.status !== "D" && (zero(f.sig) || f.fresh)), out = {}, byRoot = new Map();
    for (const f of worktree) { const r = f.root ?? this.root; if (!byRoot.has(r)) byRoot.set(r, []); byRoot.get(r).push(f); }
    for (const [root, list] of byRoot) for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200), r = await this.gitIn(root, ["hash-object", "--", ...chunk.map(f => f.rel ?? f.path)]);
      const lines = r.code === 0 ? r.stdout.trim().split(/\r?\n/) : [];
      chunk.forEach((f, k) => { out[f.path] = lines[k] ?? null; });
    }
    for (const f of files) if (!(f.path in out)) out[f.path] = f.sig;
    return out;
  }

  // Every comparison of the branch shares the marks: one for another comparison's content stays, and does not show.
  async checkViewed(files) {
    const viewed = this.store.viewed[this.key()];
    if (!viewed) return;
    const marked = files.filter(f => viewed[f.path]), now = await this.sigs(marked);
    for (const f of files) f.viewed = Boolean(viewed[f.path] && now[f.path] && viewed[f.path].split(" ").includes(now[f.path]));
  }

  // The contents of a file looked at, newest last, under its path: "sha sha". Kept bounded, see MARKS.
  keepMark(key, path, sig, on) {
    const all = this.store.viewed, marks = all[key] ?? {}, had = (marks[path] ?? "").split(" ").filter(x => x && x !== sig);
    // Set anew, so that the branch and the file marked last come last.
    delete all[key]; delete marks[path];
    if (on && sig) had.push(sig);
    if (had.length) marks[path] = had.slice(-CONTENTS).join(" ");
    if (Object.keys(marks).length) all[key] = marks;
    let over = Object.values(all).reduce((n, m) => n + Object.keys(m).length, 0) - MARKS;
    for (const k of Object.keys(all)) {
      for (const p of Object.keys(all[k])) { if (over <= 0) break; delete all[k][p]; over--; }
      if (!Object.keys(all[k]).length) delete all[k];
    }
    this.save();
  }

  // `goOn` (the V key): a file marked viewed gives way to the next one that is not.
  toggleViewed(file, cx, goOn = false) {
    if (!file) return;
    const key = this.key(), on = file.viewed = !file.viewed;
    cx.spawn(async cx => {
      this.keepMark(key, file.path, (await this.sigs([file]))[file.path], on);
      // The list was read meanwhile, without this mark.
      const now = this.files.find(f => f.path === file.path);
      if (now && Boolean(now.viewed) !== on) { now.viewed = on; this.streamVer++; cx.notify(); }
    });
    if (this.stream()) { this.folded.delete(file.path); this.streamVer++; }
    const shown = this.rows.filter(r => r.file).map(r => r.file), at = shown.indexOf(file);
    const next = goOn && on ? [...shown.slice(at + 1), ...shown.slice(0, Math.max(0, at))].find(f => !f.viewed) : null;
    if (this.stream()) {
      const to = this.streamItems().starts.get((next ?? file).path);
      if (on && to !== undefined) { if (next) this.streamLand(to, cx); else this.streamScrollTo(to); }
    } else if (next) {
      this.load(next, cx);
      this.listScroll.scroll_to_item(this.rows.findIndex(r => r.file === next));
    }
    cx.notify();
  }

  // The list: a heading per folder, then its files, filtered by path.
  group() {
    const q = (this.filter?.value() ?? "").trim().toLowerCase(), rows = [];
    let dir = null;
    for (const f of this.files) {
      if (q && !f.path.toLowerCase().includes(q)) continue;
      const cut = f.path.lastIndexOf("/"), d = cut < 0 ? "" : f.path.slice(0, cut);
      if (this.store.riskSort) { rows.push({ file: f, name: f.path }); continue; }
      if (d !== dir) { rows.push({ dir: d }); dir = d; }
      rows.push({ file: f, name: f.path.slice(cut + 1) });
    }
    this.rows = rows; this.streamVer++;
  }

  opts() {
    return { split: this.store.split === true, ignoreSpace: this.store.ws === true, context: CONTEXTS[this.store.ctx ?? 0] ?? 3 };
  }

  // Loads a file's diff. `keep`: a refresh, so the place in it stays; `first`/`last`: show that change once loaded.
  load(file, cx, { keep = false, first = false, last = false } = {}) {
    if (!keep) { this.sel = null; this.view = null; }
    const before = this.diffNote;
    this.current = file; this.diffNote = "Loading…";
    const range = this.range, root = this.root, on = this.on, o = this.opts(), tip = this.tipOf(file);
    // What the diff on show was built from: when a refresh reads the same again, the built view stands.
    const sig = [file.path, file.old, file.fresh, range?.join(".."), JSON.stringify(o)].join("|");
    let got = null;
    const same = out => { got = out; return keep && this.view && this.built?.view === this.view && this.built.sig === sig && this.built.out === out; };
    cx.spawn(async cx => {
      let view = null, note = "";
      // A large diff is built in parts; the pane says how far it got. A newer file or refresh stops this one.
      const pause = async (done, total) => {
        if (this.current !== file) throw new Error("stale");
        if (!keep || !this.view) { this.diffNote = `Loading… ${Math.round(done * 100 / total)}%`; cx.notify(); }
        await cx.sleep(1);
      };
      try {
        if (file.fresh) {
          const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
          if (same(text)) { this.diffNote = before; return; }
          if (text === null) note = "Cannot read this file (too large or unreadable)";
          else if (text.includes("\0")) note = "A binary file: no text to compare";
          else { view = await addedFile(text, file.path, pause); file.add = view.unified.length - 1; }
        } else {
          const paths = file.old ? [file.oldRel ?? file.old, file.rel ?? file.path] : [file.rel ?? file.path];
          const r = await this.gitIn(file.root ?? root, [...diffArgs(o), "-M", ...(file.range ?? range), "--", ...paths], 60000);
          if (r.code === 0 && same(r.stdout)) { this.diffNote = before; return; }
          const lines = r.code === 0 ? r.stdout.replace(/\r\n/g, "\n").split("\n") : null, at = lines ? lines.findIndex(l => l.startsWith("@@")) : -1;
          if (!lines) note = r.stderr || "git could not compare this file";
          else if (at < 0) note = file.binary ? "A binary file changed" : o.ignoreSpace ? "Only whitespace changed" : file.old ? `Renamed from ${file.old}, content unchanged` : "No text changes";
          else { const all = lines.slice(at); if (all[all.length - 1] === "") all.pop(); view = await build(all, file.path, pause); }
        }
      } catch (e) { note = String(e?.message ?? e); }
      if (this.current !== file) return;
      if (view) view.tip = tip;
      this.view = view; this.diffNote = note;
      this.built = view ? { sig, out: got, view } : null;
      const rows = this.diffRows();
      if (this.sel && (this.sel.a >= rows.length || this.sel.b >= rows.length)) this.sel = null;
      const hunks = this.hunks();
      const to = view && (first || last) && hunks.length ? (first ? hunks[0] : hunks[hunks.length - 1]) : null;
      if (to !== null) this.diffScroll.scroll_to_item(to, "top");
      else if (view && !keep) this.diffScroll.scroll_to_item(0, "top");
      cx.notify();
      if (to !== null) await this.landed(to, cx);
    });
    cx.notify();
  }

  // Remembers the change scrolled to, and where the scroll ended up once it has run.
  async landed(row, cx) {
    const mark = this.stepped = { view: this.view, split: this.opts().split, row, top: null };
    await cx.sleep(80);
    if (this.stepped === mark) mark.top = Math.round(this.diffScroll.offset().y / ROW);
  }

  // Whose lines a file's diff shows on its new side: a commit or a session's saved work tree, with the file's content
  // there; null for the file on disk. Kept on the built diff, for the list may move on while it is still on show.
  tipOf(file) {
    const tip = (file.range ?? this.range)?.[1];
    return tip ? { sha: tip, tree: this.scope?.mode === "session", sig: file.sig } : null;
  }

  diffRows() { return this.view ? (this.opts().split ? this.view.split : this.view.unified) : []; }
  hunks() { return this.view ? (this.opts().split ? this.view.hunks.split : this.view.hunks.unified) : []; }

  pick(path, cx) {
    if (this.stream()) return this.jumpTo(path, cx);
    const file = this.files.find(f => f.path === path);
    if (file) { this.load(file, cx); this.handle.focus(); }
  }

  // F7 / Shift+F7: the next or previous change, on into the next or previous file. Steps on from the change gone to
  // last while the diff has not been scrolled since: near the end the scroll cannot move, so the offset alone repeats.
  step(dir, cx) {
    if (this.stream()) return this.streamStep(dir, cx);
    const hunks = this.hunks(), top = Math.round(this.diffScroll.offset().y / ROW), s = this.stepped;
    const from = s && s.view === this.view && s.split === this.opts().split && (s.top === null || s.top === top) ? s.row : top;
    const next = dir > 0 ? hunks.find(h => h > from) : [...hunks].reverse().find(h => h < from);
    if (next !== undefined) { this.diffScroll.scroll_to_item(next, "top"); cx.spawn(async cx => this.landed(next, cx)); cx.notify(); return; }
    const shown = this.rows.filter(r => r.file).map(r => r.file), i = shown.indexOf(this.current), other = shown[i + dir];
    if (other) {
      this.load(other, cx, dir > 0 ? { first: true } : { last: true });
      const at = this.rows.findIndex(r => r.file === other);
      if (at >= 0) this.listScroll.scroll_to_item(at);
    }
  }

  // The selected rows as new-side lines.
  selectedLines() {
    if (!this.sel || !this.view) return null;
    const rows = this.diffRows(), a = Math.min(this.sel.a, this.sel.b), b = Math.max(this.sel.a, this.sel.b);
    const from = newLine(rows, a), to = Math.max(from, newLine(rows, b));
    return { from, to };
  }

  clickRow(index, cx) {
    this.handle.focus();
    if (this.shift && this.sel) this.sel = { a: this.sel.a, b: index };
    else this.sel = { a: index, b: index };
    this.aimNote(); cx.notify();
  }

  moveSel(dir, extend, cx) {
    // A file F7 or V went to before its diff was read.
    if (this.stream() && this.current && !this.view) this.view = this.streamDiffs.get(this.current.path)?.view ?? null;
    const rows = this.diffRows();
    if (!rows.length) return;
    if (this.stream()) return this.streamMove(rows, dir, extend, cx);
    const at = Math.max(0, Math.min(rows.length - 1, (this.sel?.b ?? -1) + dir));
    this.sel = extend && this.sel ? { a: this.sel.a, b: at } : { a: at, b: at };
    this.diffScroll.scroll_to_item(at);
    this.aimNote(); cx.notify();
  }

  // ---- Notes ----

  // The notes' lines found again in the files as they are now (an agent's edits move them), and saved when they moved.
  async followLines() {
    const key = this.key(), root = this.root, on = this.on;
    if (!key || !this.notes.length) return;
    const { notes, changed } = await followNotes(this.notes, path => readTextFile(this.absOfPath(path), { on }));
    if (!changed) return;
    const moved = new Map(notes.map(n => [n.id, n]));
    try {
      this.notes = await updateNotes(key, list => list.map(n => moved.has(n.id) ? { ...n, from: moved.get(n.id).from, to: moved.get(n.id).to, lost: moved.get(n.id).lost } : n));
      this.notesAt = noteChanged();
    } catch { this.notes = notes; }
  }

  async reloadNotes() {
    const key = this.key();
    this.notes = key ? await loadNotes(key) : [];
    this.sentCount = key ? (await loadNotes(`${key}|sent`)).length : 0;
    this.notesFor = key; this.notesAt = noteChanged() || Date.now();
  }

  // What a note on the selected lines is about, taken when it is begun: the list can be read again while it is typed.
  // Null with no lines selected in the diff on show.
  noteTarget() {
    const lines = this.selectedLines(), f = this.current;
    if (!f || !lines || (this.stream() && this.streamDiffs.get(f.path)?.view !== this.view)) return null;
    const tip = this.view.tip ?? null, key = this.key();
    return { key, path: f.path, ...lines, tip, cwd: f.root ?? this.root, rel: f.rel ?? f.path, quote: tip ? this.quoteShown() : undefined,
      id: [key, f.path, lines.from, lines.to, tip?.sha].join("|") };
  }

  // The selected lines as the diff shows them: those of its new side, or the removed ones when it has none there.
  quoteShown() {
    const rows = this.diffRows().slice(Math.min(this.sel.a, this.sel.b), Math.max(this.sel.a, this.sel.b) + 1);
    const lines = rows.flatMap(r => r.kind === "@" ? ["…"] : (r.right ?? r).n != null ? [(r.right ?? r).text] : []);
    const text = lines.some(l => l !== "…") ? lines : rows.map(r => r.left ?? r).filter(s => s.kind === "-").map(s => `-${s.text}`);
    return quoteOf(text.join("\n"), 1, text.length);
  }

  // Another selection while the bar is open: the note goes on it.
  aimNote() { if (this.noting && !this.editing) this.noting = this.noteTarget() ?? this.noting; }

  startNote(cx, note = null) {
    const to = note ? { key: this.key(), id: note.id } : this.noteTarget();
    if (!to) { this.note("Select lines in the diff first: click a line, Shift+click the last", cx); return; }
    this.keepDraft();
    this.noting = to; this.editing = note?.id ?? null;
    this.noteInput.set_value(this.drafts.get(to.id) ?? note?.text ?? "");
    this.noteInput.focus(); cx.notify();
  }

  // What is typed in the bar, for the next note on the same lines (or the next edit of the same note).
  keepDraft() {
    if (!this.noting) return;
    const text = this.noteInput.value();
    if (text.trim()) this.drafts.set(this.noting.id, text); else this.drafts.delete(this.noting.id);
  }

  // Esc keeps what was typed; Cancel drops it.
  stopNote(cx, drop = false) {
    this.keepDraft();
    if (drop && this.noting) this.drafts.delete(this.noting.id);
    this.noting = null; this.editing = null; this.handle.focus(); cx.notify();
  }

  saveNote(cx) {
    const text = this.noteInput.value().trim(), to = this.noting, editing = this.editing, on = this.on;
    if (!to?.key) return;
    const { key, path, from, to: last } = to;
    this.stopNote(cx);
    if (!text) return;
    cx.spawn(async cx => {
      let tip = to.tip, quote = to.quote;
      // A session's last saved work tree is mostly the files as they still are: then the note is on the file, and moves with it.
      if (tip?.tree) {
        const r = await this.gitIn(to.cwd, ["hash-object", "--", to.rel]);
        if (r.code === 0 && r.stdout.trim() === tip.sig) tip = null;
      }
      if (!editing && !tip) quote = quoteOf(await readTextFile(`${to.cwd}/${to.rel}`, { on }).catch(() => null), from, last);
      try {
        this.notes = await updateNotes(key, list => editing
          ? list.map(n => n.id === editing ? { ...n, text } : n)
          : [...list, { id: newId(), path, from, to: last, text, at: Date.now(), quote, ...(tip ? { tip: tip.sha, tree: tip.tree || undefined } : {}) }]);
        this.notesAt = noteChanged(); this.drafts.delete(to.id);
        this.note(editing ? "Note changed" : `Note added on ${path.split("/").pop()}:${from}${last > from ? `-${last}` : ""}`, cx);
      } catch (e) { this.note(String(e?.message ?? e), cx); }
      cx.notify();
    });
  }

  removeNote(id, cx) {
    const key = this.key();
    cx.spawn(async cx => {
      try { this.notes = await updateNotes(key, list => list.filter(n => n.id !== id)); this.notesAt = noteChanged(); }
      catch (e) { this.note(String(e?.message ?? e), cx); }
      cx.notify();
    });
  }

  goNote(note, cx) {
    cx.spawn(async cx => { await this.followLines(); this.showNote(this.notes.find(m => m.id === note.id) ?? note, cx); cx.notify(); });
  }

  showNote(n, cx) {
    const file = this.files.find(f => f.path === n.path);
    // A note on a commit's lines, and another comparison on show: its line numbers say nothing here.
    if (n.tip && !(file && this.tipOf(file)?.sha === n.tip)) {
      if (file) this.pick(file.path, cx);
      this.note(`This note is on ${tipName(n)}, not on show here`, cx); return;
    }
    if (!file) { openFile(this.absOfPath(n.path), null, n.from); return; }
    if (this.stream()) return this.streamNote(file, n, cx);
    const show = () => {
      const rows = this.diffRows(), at = rows.findIndex(r => ((r.right ?? r).n ?? -1) >= n.from && (r.right ?? r).kind !== "@");
      if (at >= 0) { this.diffScroll.scroll_to_item(Math.max(0, at - 3), "top"); this.sel = { a: at, b: at }; }
    };
    if (this.current === file && this.view) { show(); cx.notify(); return; }
    this.load(file, cx);
    cx.spawn(async cx => { for (let i = 0; i < 40 && (!this.view || this.current !== file); i++) await cx.sleep(50); show(); cx.notify(); });
  }

  sendReview(cx) {
    if (!this.notes.length) { this.note("No notes to send", cx); return; }
    // The lines are found again first: what Claude reads names the lines as they are now.
    cx.spawn(async cx => { await this.followLines(); this.sendNow(cx); cx.notify(); });
  }

  sendNow(cx) {
    if (!this.notes.length) return;
    const notes = this.notes, root = this.root, key = this.key(), branch = this.reviewed(), label = this.label.replace(/ \(merge base.*$/, "");
    const block = cwd => notesBlock(notes.map(n => ({ ...n, path: reference(this.absOfPath(n.path), cwd) })), branch, label);
    // Several lines pasted into a plain shell would run as commands: only an agent's prompt gets them.
    if (!agentPane(root)?.app) { cx.write_to_clipboard(block(null)); this.note("No agent in this space: the notes are on the clipboard", cx); return; }
    const sent = sendToAgent(block, cx, root);
    if (!sent) { this.note("No terminal in this space to send to", cx); return; }
    if (sent.blocked) { this.note(`${paneName(sent.pane)} waits for an answer: nothing pasted, the notes are on the clipboard`, cx); return; }
    this.note(`${notes.length} note${notes.length > 1 ? "s" : ""} sent to ${paneName(sent.pane)}`, cx);
    // The sent notes are kept apart until the next send, so "Restore sent notes" brings them back if the paste was lost.
    cx.spawn(async cx => {
      try { await updateNotes(`${key}|sent`, () => notes); this.notes = await updateNotes(key, () => []); this.sentCount = notes.length; this.notesAt = noteChanged(); } catch { /* kept */ }
      cx.notify();
    });
  }

  restoreSent(cx) {
    const key = this.key();
    cx.spawn(async cx => {
      try {
        const sent = await loadNotes(`${key}|sent`);
        this.notes = await updateNotes(key, list => [...list, ...sent.filter(n => !list.some(m => m.id === n.id))]);
        await updateNotes(`${key}|sent`, () => []); this.sentCount = 0; this.notesAt = noteChanged();
      } catch (e) { this.note(String(e?.message ?? e), cx); }
      cx.notify();
    });
  }

  openInViewer() {
    if (!this.current || this.current.status === "D") return;
    const lines = this.selectedLines();
    openFile(this.absOfPath(this.current.path), null, lines?.from ?? null);
  }

  // ---- Keys and drawing ----

  key_(e, cx) {
    const k = (e.key ?? "").toLowerCase(), m = e.modifiers ?? {}, ctrl = m.control || m.platform;
    if (ctrl && !m.shift && !m.alt && (k === "f" || k === "e" || k === "f4")) {
      if (k === "f") { if (this.root) { if (this.page() !== "changes") this.setPage("changes", cx); this.filter.focus(); cx.notify(); } }
      else if (k === "e") run("mod.open", { name: "recent-files" });
      else if (this.noting && this.noteInput.value().trim()) this.note("A note is not saved: Enter saves it, Esc puts it aside", cx);
      else this.closeTab();
      cx.stop_propagation(); return;
    }
    if (this.typing) { if (k === "escape") { if (this.noting) this.stopNote(cx); else this.handle.focus(); cx.stop_propagation(); } return; }
    if (k === "f7") this.step(m.shift ? -1 : 1, cx);
    else if (k === "down" || k === "up") this.moveSel(k === "down" ? 1 : -1, m.shift, cx);
    else if (k === "n" && !ctrl) this.startNote(cx);
    else if (k === "v" && !ctrl) this.toggleViewed(this.stream() ? this.streamFile() : this.current, cx, true);
    else if (k === "s" && !ctrl) this.toggleSplit(cx);
    else if (k === "w" && !ctrl) this.toggleSpace(cx);
    else if ((k === "enter" || k === "f4") && !ctrl) this.openInViewer();
    else if ((k === "left" || k === "right") && ctrl && m.alt) { if (!navGo(k === "left" ? -1 : 1)) this.note(k === "left" ? "No place to go back to" : "No place to go forward to", cx); }
    else if (k === "escape" && this.noting) this.stopNote(cx);
    else if (k === "escape" && this.sel) { this.sel = null; cx.notify(); }
    else if (k === "f5" || (k === "r" && ctrl)) this.refresh(cx, true);
    else return;
    cx.stop_propagation();
  }

  // Ctrl+F4, as in the viewer: only when the tab holds nothing but this.
  closeTab() {
    const tab = focused()?.tab, inTab = panes().filter(p => p.tab === tab);
    if (tab && inTab.length && inTab.every(p => p.mod === "review" && !p.terminal)) run("tab.close", { id: tab });
  }

  toggleSplit(cx) {
    // The selection stands for lines of the old layout: start again.
    this.store.split = !this.store.split; this.save(); this.sel = null; cx.notify();
  }
  toggleSpace(cx) { this.store.ws = !this.store.ws; this.save(); this.streamTag++; this.streamVer++; if (this.current && !this.stream()) this.load(this.current, cx, { keep: true }); cx.notify(); }
  moreContext(cx) {
    this.store.ctx = ((this.store.ctx ?? 0) + 1) % CONTEXTS.length; this.save(); this.streamTag++; this.streamVer++;
    if (this.current && !this.stream()) this.load(this.current, cx, { keep: true });
    cx.notify();
  }

  // The title is the button's tooltip: what it does and its key.
  // `primary`: the one action that stands out (Send review with notes waiting).
  button(id, label, t, onClick, on = false, title = null, primary = false) {
    return pill(h_flex(), on, t).id(id).px(10).h(24).flex_none().cursor_pointer().text_size(12)
      .items_center().when(primary, el => el.bg(t.accent).text_color(t.accent_foreground).font_medium()).hover(s => primary ? s.opacity(0.85) : s.bg(t.hover))
      .when(Boolean(title), el => el.tooltip(title).accessibility_label(title))
      .on_click((e, cx) => { onClick(e, cx); cx.notify(); }).child(label);
  }

  fileRow(r, t, sel) {
    if (r.dir !== undefined) return h_flex().h(FILE_ROW).flex_none().px(10).items_center().text_size(11.5).text_color(t.dim).child(div().truncate().child(r.dir || "/"));
    const f = r.file, color = f.status === "A" || f.status === "?" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "R" || f.status === "C" ? t.ansi4 : t.blocked;
    return h_flex().h(FILE_ROW).flex_none().pl(18).pr(10).gap(6).items_center().rounded(5).text_size(12.5)
      .when(sel, el => el.bg(t.selected))
      .child(div().w(12).flex_none().text_color(t.ansi2).child(f.viewed ? "✓" : ""))
      .child(div().w(12).flex_none().text_size(11).text_color(color).child(f.status === "?" ? "A" : f.status))
      .child(div().flex_1().min_w(0).truncate().text_color(f.viewed ? t.dim : t.foreground).child(r.name))
      .when((f.risk?.level ?? 0) > 0, el => el.child(div().flex_none().text_size(11).text_color(f.risk.level > 1 ? t.ansi1 : t.blocked).child(f.risk.level > 1 ? "⚠" : "•")))
      .when(f.add > 0, el => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
      .when(f.del > 0, el => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
  }

  listPanel(t) {
    // The totals are in the summary; here only how many the filter leaves.
    const rows = this.rows, shownFiles = rows.filter(r => r.file).length, filtering = Boolean((this.filter?.value() ?? "").trim());
    const empty = { session: this.scope?.pick != null ? "This turn changed no files" : "The session changed no files", turn: "Its last turn changed no files", local: "Nothing is uncommitted", branch: "No changes on this branch yet", commit: "This commit changes no files", pr: "The branch changes nothing its target does not have" };
    return v_flex().w(LIST).flex_none().min_h(0).border_r(1).border_color(t.border)
      .when(!this.stream(), el => el.child(h_flex().h(34).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(Input.new(this.filter).flex_1().h(24).px(8).rounded(7).border_1().border_color(t.input).bg(t.soft).text_size(12.5).text_color(t.foreground))))
      .when(filtering, el => el.child(div().h(22).flex_none().px(10).text_size(11.5).text_color(t.dim).child(`${shownFiles} of ${this.files.length} files match`)))
      .child(div().flex_1().min_h(0).relative().px(4).pt(4)
        .child(rows.length
          ? v_virtual_list("review-files", rows.length, FILE_ROW, i => rows[i].file ? `f:${rows[i].file.path}` : `d:${rows[i].dir}`,
              range => rows.slice(range.start, range.end).map(r => this.fileRow(r, t, r.file && r.file === this.current)))
              .track_scroll(this.listScroll).size_full()
              .on_item_click((key, cx) => { if (key.startsWith("f:")) this.pick(key.slice(2), cx); })
          : div().p(10).text_size(12.5).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? (this.loading ? "Reading the changes…" : !this.root ? "No repository" : filtering ? "No file matches the filter" : empty[this.scope?.mode] ?? "No changes")))
        .child(Scrollbar.vertical("review-files").viewport_from_layout().absolute().inset_0()))
      .child(this.notesPanel(t));
  }

  // Whose session the pages are about ("Claude" or "Codex"): sessions saved before 1.12.0 are Claude's.
  who() { return AGENT[this.session?.[1]?.agent] ?? "Claude"; }
  // The reviewers there are here, and the one a review runs on: the one picked, else the session's own agent's.
  reviewers() {
    const all = Object.keys(REVIEWERS).filter(m => !this.clis || this.clis.has(m === "codex" ? "codex" : "claude"));
    return all.length ? all : Object.keys(REVIEWERS);
  }
  reviewModel() {
    const all = this.reviewers(), own = this.session?.[1]?.agent === "codex" ? "codex" : "sonnet";
    return all.includes(this.store.reviewModel) ? this.store.reviewModel : all.includes(own) ? own : all[0];
  }

  notesPanel(t) {
    const word = agentWord(this.root ? agentPane(this.root) : null), to = word === "agent" ? "the agent" : word;
    const notes = [...this.notes].sort((a, b) => a.path.localeCompare(b.path) || a.from - b.from);
    return v_flex().flex_none().max_h(260).border_t(1).border_color(t.border)
      .child(h_flex().h(32).flex_none().px(10).gap(6).items_center()
        .child(div().flex_1().font_semibold().text_size(12.5).child(notes.length ? `Notes for ${to} (${notes.length})` : `Notes for ${to}`))
        .when(Boolean(this.sel), el => el.child(this.button("review-note-add", "Add note", t, (_e, cx) => this.startNote(cx), false, "A note on the selected lines (N)")))
        .when(!notes.length && this.sentCount > 0, el => el.child(this.button("review-restore", "Restore sent", t, (_e, cx) => this.restoreSent(cx), false, "Bring back the notes sent last")))
        .when(notes.length > 0, el => el.child(this.button("review-send", "Send review", t, (_e, cx) => this.sendReview(cx), false, "Put the notes into the agent's prompt, without sending it", true))))
      .when(notes.length > 0, el => el.child(v_flex().id("review-notes").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6)
        .children(notes.map(n => v_flex().flex_none().px(6).py(4).rounded(5).hover(s => s.bg(t.hover))
          .child(h_flex().gap(4).items_center()
            // The file's name and line first, then its folder, dim, which is what gets cut in a narrow list.
            .child(h_flex().id(`review-go-${n.id}`).flex_1().min_w(0).gap(6).items_baseline().text_size(11.5).cursor_pointer()
              .on_click((_e, cx) => this.goNote(n, cx))
              .child(div().flex_none().text_color(n.lost ? t.blocked : t.accent).child(`${n.path.split("/").pop()}:${n.from}${n.to > n.from ? `-${n.to}` : ""}`))
              .when(Boolean(n.lost), el => el.child(div().flex_none().text_size(10.5).text_color(t.blocked).child("lines changed")))
              .when(Boolean(n.tip), el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(tipName(n))))
              .when(n.path.includes("/"), el => el.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim)
                .child(n.path.slice(0, n.path.lastIndexOf("/"))))))
            .child(this.button(`review-edit-${n.id}`, "Edit", t, (_e, cx) => this.startNote(cx, n), false, "Edit this note"))
            .child(this.button(`review-del-${n.id}`, "✕", t, (_e, cx) => this.removeNote(n.id, cx), false, "Delete this note")))
          .child(div().text_size(12).text_color(t.foreground).child(n.text))))))
      .when(!notes.length, el => el.child(div().px(10).pb(8).text_size(11.5).text_color(t.dim)
        .child(`Click a line in the diff (Shift+click the last) and press N. Send review puts all notes into ${to}'s prompt.`)));
  }

  diffPanel(t, dark) {
    const f = this.current, o = this.opts(), rows = this.diffRows(), colors = palette(t, dark);
    const lines = this.selectedLines(), lo = this.sel ? Math.min(this.sel.a, this.sel.b) : -1, hi = this.sel ? Math.max(this.sel.a, this.sel.b) : -1;
    const noted = f ? this.notes.filter(n => n.path === f.path) : [];
    const isNoted = r => { const s = r.right ?? r; return s.n != null && s.kind !== "@" && noted.some(n => (!n.tip || n.tip === this.view?.tip?.sha) && s.n >= n.from && s.n <= n.to); };
    const digits = this.view?.digits ?? 3, gw = Math.ceil(digits * CHAR) + 10;
    const minW = o.split ? 300 : Math.max(300, (this.view?.wide ?? 0) * CHAR + gw * 2 + 40);
    // In a narrow window the buttons go to a second line rather than squeezing the file's name away.
    const header = h_flex().min_h(36).flex_none().flex_wrap().px(10).py(4).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(160).truncate().text_size(12.5).child(f ? (f.old ? `${f.old} → ${f.path}` : f.path) : "Select a file"))
      .when(Boolean(f), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(STATUS[f.status] ?? f.status)))
      .when(Boolean(lines), el => el.child(div().flex_none().text_size(11.5).text_color(t.accent).child(`line${lines.to > lines.from ? `s ${lines.from}-${lines.to}` : ` ${lines.from}`}`)))
      // Per file: move between changes, mark it viewed, open it; how the diff looks is in the View menu.
      .when(Boolean(f), el => el
        .child(this.button("review-prev", "↑", t, (_e, cx) => this.step(-1, cx), false, "Previous change (Shift+F7)"))
        .child(this.button("review-next", "↓", t, (_e, cx) => this.step(1, cx), false, "Next change (F7)"))
        .child(this.button("review-viewed", f?.viewed ? "Viewed ✓" : "Viewed", t, (_e, cx) => this.toggleViewed(this.current, cx), Boolean(f?.viewed), "Mark the file as looked at, until it changes again (V, which goes on to the next one not viewed)"))
        .child(this.button("review-open", "Open", t, () => this.openInViewer(), false, "Open the file in the viewer (Enter or F4)")));
    const body = !this.view
      ? div().p(16).text_size(12.5).text_color(t.dim).child(f ? this.diffNote : this.files.length ? "Select a file on the left. F7 goes from change to change." : "")
      : div().flex_1().min_h(0).relative().font_family(settings()?.font_family ?? "JetBrains Mono").text_size(FONT)
          .on_mouse_down("left", (e, _cx) => { this.shift = Boolean(e.modifiers?.shift); })
          .child(div().id("review-diff-x").size_full().overflow_x_scrollbar()
            .child(div().w_full().min_w(minW).h_full()
              .child(v_virtual_list("review-diff", rows.length, ROW, i => `${o.split ? "s" : "u"}${i}`,
                range => rows.slice(range.start, range.end).map((r, k) => row(r, { t, colors, digits, split: o.split,
                  selected: range.start + k >= lo && range.start + k <= hi, noted: isNoted(r) })))
                .track_scroll(this.diffScroll).size_full()
                .on_item_click((key, cx) => this.clickRow(Number(key.slice(1)), cx)))))
          .child(Scrollbar.vertical("review-diff").viewport_from_layout().absolute().inset_0());
    return v_flex().flex_1().min_w(0).min_h(0).child(header).when(Boolean(this.noting), el => el.child(this.noteBarOf(t))).child(body);
  }

  page() { return !this.root ? "changes" : this.store.page ?? (this.session ? "overview" : "changes"); }

  render(cx) {
    if (this.asMenu) return this.menuView(theme());
    if (this.launcher) return div();
    // Ctrl+Shift+D again in this tab's space, maybe from another folder: follow it.
    const want = shared("review")?.want;
    if (want && want.at > this.seen && want.space === this.space) this.target(want, cx);
    if (this.root && noteChanged() > this.notesAt) { this.notesAt = noteChanged(); cx.spawn(async cx => { await this.reloadNotes(); cx.notify(); }); }
    this.answer(cx);
    const t = theme(), dark = settings()?.dark !== false, pref = this.pref();
    const repo = this.root ? this.root.split("/").pop() : "";
    const page = this.page();
    return pageOf(v_flex(), t).id("review").size_full().min_h(0).overflow_hidden().text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.key_(e, cx))
      .on_modifiers_changed((e, _cx) => { this.shift = Boolean(e.modifiers?.shift); })
      // What is reviewed: the repository, its branch, and the agent session the pages are about.
      .child(h_flex().min_h(40).flex_none().flex_wrap().px(12).py(4).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().flex_none().child(repo ? `Review · ${repo}` : "Review"))
        .when(Boolean(this.branch), el => el.child(div().flex_none().text_size(12).text_color(t.accent).child(this.branch)))
        .when(Boolean(this.root), el => el.child(this.dropdown("review-session", this.session ? this.nameOf(this.session[1]) : "No agent session", t, cx => this.openMenu("session", cx), "The agent session the pages are about")))
        .child(div().flex_1())
        .when(Boolean(this.say), el => el.child(div().flex_none().max_w(380).truncate().text_size(12).text_color(t.accent).child(this.say)))
        .child(this.button("review-refresh", this.loading ? "Reading…" : "Refresh", t, (_e, cx) => this.refresh(cx, true), false, "Read the changes again (F5)")))
      .when(Boolean(this.error && this.files.length === 0 && this.root), el => el.child(div().px(12).py(6).text_size(12).text_color(t.ansi1).border_b(1).border_color(t.border).child(this.error)))
      // Three pages, as the Claude app shows a session: what it did, the changes (compared as the toolbar says), its plan.
      .when(Boolean(this.root), el => el.child(this.tabs(t, page)))
      .when(page === "overview", el => el.child(this.overview(t)))
      .when(page === "plan", el => el.child(this.planPage(t, cx)))
      .when(page === "changes", el => el
        .when(Boolean(this.root && !this.error), el => el.child(this.summary(t)))
        .when(Boolean(this.root), el => el.child(this.changesBar(t)))
        .child(h_flex().flex_1().min_h(0).items_stretch()
          .when(!this.stream() || this.store.files === true, el => el.child(this.listPanel(t)))
          .child(this.stream() ? this.streamPanel(t, dark) : this.diffPanel(t, dark))));
  }

  // The files that differ between two trees or commits (or one and the work tree), with their line counts.
  async filesBetween(range, root = this.root) {
    const [raw, num] = await Promise.all([
      this.gitIn(root, ["diff", "-z", "--raw", "--no-abbrev", "-M", ...range], 60000), this.gitIn(root, ["diff", "-z", "--numstat", "-M", ...range], 60000)]);
    if (raw.code !== 0) throw new Error(raw.stderr || "git diff failed");
    const stats = {}, p = num.stdout.split("\0");
    for (let i = 0; i < p.length;) {
      const rec = p[i++];
      if (!rec) continue;
      const [a, d, path] = rec.split("\t");
      let name = path;
      if (path === "") { i++; name = p[i++]; }
      stats[name] = { add: a === "-" ? 0 : +a, del: d === "-" ? 0 : +d, binary: a === "-" };
    }
    const files = [], parts = raw.stdout.split("\0");
    for (let i = 0; i < parts.length;) {
      const meta = parts[i++];
      if (!meta.startsWith(":")) continue;
      const f = meta.slice(1).split(" "), status = f[4][0];
      let old = null, path = parts[i++];
      if (status === "R" || status === "C") { old = path; path = parts[i++]; }
      files.push({ path, old, status, sig: status === "D" ? `D${f[2]}` : f[3], ...(stats[path] ?? { add: 0, del: 0 }) });
    }
    return { files, num };
  }

  // The session's other repositories, from session-repos.json, each with its record of the session there. Read again
  // when the hook wrote the session since.
  async readOthers() {
    const id = this.session?.[0];
    if (!id) { this.others = []; this.othersKey = null; return; }
    const where = await homeOf(this.on);
    let index = {};
    try { index = JSON.parse(await readTextFile(`${where}/.claude/run/herdr-recent/session-repos.json`, { on: this.on }) ?? "{}"); } catch { index = {}; }
    const e = index[id], key = `${id}|${e?.at ?? ""}|${this.root}`;
    if (this.othersKey === key) return;
    const out = [];
    for (const root of (e?.roots ?? []).filter(r => r.toLowerCase() !== (this.root ?? "").toLowerCase())) {
      const s = (await sessionsOf(await turnsEntry(root, this.on), this.on))[id];
      if (!s) continue;
      const b = await this.gitIn(root, ["branch", "--show-current"]);
      out.push({ root, name: root.split("/").pop(), branch: b.code === 0 ? b.stdout.trim() : "", s, i: out.length + 1 });
    }
    this.others = out; this.othersKey = key;
  }

  // The session's own changes in each of its repositories, for the Overview whatever Changes compares; read again
  // when the session moved on.
  async readSessionFiles() {
    const got = this.session, key = got ? `${got[0]}|${got[1].start}|${got[1].end}|${this.othersKey}` : null;
    if (this.sessionView?.key === key) return;
    if (!got) { this.sessionView = null; return; }
    const groups = [];
    const read = async (root, s, name, branch, i) => {
      const only = s.cut ? null : new Set(s.paths ?? []), { files } = await this.filesBetween([s.start, s.end], root);
      const kept = (only ? files.filter(f => only.has(f.path) || (f.old && only.has(f.old))) : files).sort(byFolder)
        .map(f => i ? { ...f, path: `${name}/${f.path}`, rel: f.path, root } : f);
      groups.push({ i, name, branch, files: kept, stats: statsOf(kept) });
    };
    let gone = false;
    try { await read(this.root, got[1], (this.root ?? "").split("/").pop(), this.branch, 0); } catch { gone = true; }
    for (const o of this.others) { try { await read(o.root, o.s, o.name, o.branch, o.i); } catch { /* its trees are gone */ } }
    const all = groups.flatMap(g => g.files);
    this.sessionView = { key, files: withRisk(all), stats: statsOf(all), groups, gone: gone && !all.length };
  }

  // ---- A fresh reviewer ----

  // The reviewer's answer kept for the session: shown until asked anew.
  async readAiReview() {
    const id = this.session?.[0];
    if (!id || this.on) { this.aiReview = null; this.aiByPath = new Map(); return; }
    const text = await readTextFile(`${slash(home())}/.claude/run/herdr-recent/review/${id}.json`).catch(() => null);
    try { this.aiReview = text ? JSON.parse(text) : null; } catch { this.aiReview = null; }
    this.aiByPath = new Map((this.aiReview?.files ?? []).map(x => [x.path, x]));
  }

  // A fresh Claude reads the session's goal, its prompts, the changed files and their diffs (riskiest first, up to
  // REVIEW_LINES lines) and says what is risky. reviewer.py runs it, as exec takes no stdin and a command line is too
  // short for a diff; it writes the answer where readAiReview finds it.
  askReview(cx) {
    const got = this.session, sv = this.sessionView;
    if (!got || !sv || this.reviewing || this.on) return;
    const [id, s] = got, model = this.reviewModel();
    this.reviewing = { at: Date.now(), model }; this.reviewError = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const files = [...sv.files].sort((a, b) => (b.risk?.level ?? 0) - (a.risk?.level ?? 0) || (b.add + b.del) - (a.add + a.del));
        const parts = [], left = [];
        let budget = REVIEW_LINES;
        for (const x of files) {
          if (budget <= 0) { left.push(x.path); continue; }
          const o = this.others.find(o => o.root === x.root), range = o ? [o.s.start, o.s.end] : [s.start, s.end];
          const paths = x.old ? [x.oldRel ?? x.old, x.rel ?? x.path] : [x.rel ?? x.path];
          const r = await this.gitIn(x.root ?? this.root, ["diff", "-U3", "-M", ...range, "--", ...paths], 60000);
          const body = r.code === 0 ? r.stdout.replace(/\r\n/g, "\n").split("\n").filter(l => !/^(diff --git|index |--- |\+\+\+ |similarity |rename )/.test(l)) : [];
          const take = body.slice(0, budget);
          budget -= take.length;
          parts.push(`### File: ${x.path} (${x.status})\n${take.join("\n")}${take.length < body.length ? "\n… (cut)" : ""}`);
        }
        const turns = s.turns ?? [];
        const prompt = [
          "You review the changes an AI coding agent made in one working session, as a careful senior reviewer.",
          "Say which changes are risky: they could break something, lose data, weaken security, or need a closer look. Use short sentences, under 25 words each.",
          s.goal?.text ? `The session's goal:\n${s.goal.text}` : "",
          turns.length ? `The person's prompts, in order (each cut to its start):\n${turns.map((x, i) => `${i + 1}. ${x.prompt || "(not saved)"}`).join("\n")}` : "",
          `The changed files (path, status, +added -deleted):\n${files.map(x => `${x.path} ${x.status} +${x.add} -${x.del}`).join("\n")}`,
          `The diffs, riskiest first${left.length ? `; left out for lack of room: ${left.join(", ")}` : ""}:\n\n${parts.join("\n\n")}`,
          'Answer with JSON only, no other text: {"summary": "two or three sentences on the overall risk", "files": [{"path": "a path from the list above, exactly", "level": "high" or "medium" or "low", "why": "one sentence", "check": "what to verify, one sentence", "lines": [first, last]}]}. List only the files worth a look, the riskiest first, at most 12. "lines" are line numbers in the new version of the file; leave them out when they do not apply.',
        ].filter(Boolean).join("\n\n");
        const req = `${slash(appHome())}/herdr-ide-kit-review.json`, was = await readTextFile(req).catch(() => null);
        await writeTextFile(req, JSON.stringify({ prompt, model, session: id, turns: turns.length, out: `${slash(home())}/.claude/run/herdr-recent/review/${id}.json` }), was);
        const python = window()?.platform === "windows" ? "python" : "python3";
        await exec(python, ["-I", `${slash(appHome())}/mods/review/reviewer.py`, req], { timeout: 600000 });
      } catch (e) { this.reviewError = String(e?.message ?? e); }
      finally { this.reviewing = null; await this.readAiReview(); cx.notify(); }
    });
  }

  // The reviewer's points as review notes, for Send review.
  aiNotes(cx) {
    const ai = this.aiReview;
    this.addNotes((ai?.files ?? []).filter(x => (this.sessionView?.files ?? []).some(f => f.path === x.path))
      .map(x => ({ path: x.path, lines: x.lines, text: `${x.why}${x.check ? ` Check: ${x.check}` : ""}` })), cx);
  }
  // /code-review's findings as review notes.
  codeNotes(cx) {
    this.addNotes((this.codeReview?.findings ?? []).map(x => ({ path: x.path, lines: [x.line, x.end ?? x.line], text: `${x.severity}: ${x.text}` })), cx);
  }
  // Review notes from a review's points: { path, lines, text } each, with the lines quoted.
  addNotes(points, cx) {
    const key = this.key();
    if (!points.length || !key) { this.note("Nothing to make notes of here", cx); return; }
    cx.spawn(async cx => {
      const fresh = [];
      for (const x of points) {
        const [from, to] = x.lines ?? [1, 1];
        const quote = quoteOf(await readTextFile(this.absOfPath(x.path), { on: this.on }).catch(() => null), from, to);
        fresh.push({ id: newId(), path: x.path, from, to, text: x.text, at: Date.now(), quote });
      }
      try { this.notes = await updateNotes(key, list => [...list, ...fresh]); this.notesAt = noteChanged(); }
      catch (e) { this.note(String(e?.message ?? e), cx); return; }
      this.note(`${fresh.length} note${fresh.length > 1 ? "s" : ""} added: Send review puts them into the agent's prompt`, cx);
      cx.notify();
    });
  }

  // /code-review's answer kept for the session.
  async readCodeReview() {
    const id = this.session?.[0];
    if (!id || this.on) { this.codeReview = null; return; }
    const text = await readTextFile(`${slash(home())}/.claude/run/herdr-recent/review/${id}-code.json`).catch(() => null);
    try { this.codeReview = text ? JSON.parse(text) : null; } catch { this.codeReview = null; }
    // One that never finished (the machine slept, it was stopped) is no longer shown as running after 4 hours.
    if (this.codeReview?.running && Date.now() - this.codeReview.at > 4 * 3600000) { this.codeReview.running = false; this.codeReview.error = "It never finished"; }
  }

  // Claude Code's own /code-review, at the chosen level and model, in the agent's repository. reviewer.py starts it in a
  // process of its own and returns at once; the timer reads the answer until it is done.
  runCodeReview(cx) {
    const id = this.session?.[0];
    if (!id || !this.root || this.on || this.codeStarting || this.codeReview?.running) return;
    const model = this.reviewModel(), level = CODE_LEVELS[this.store.codeLevel] ? this.store.codeLevel : "medium";
    this.codeStarting = true; cx.notify();
    cx.spawn(async cx => {
      try {
        const req = `${slash(appHome())}/herdr-ide-kit-code-review.json`, was = await readTextFile(req).catch(() => null);
        await writeTextFile(req, JSON.stringify({ cwd: this.root, model, level, session: id, out: `${slash(home())}/.claude/run/herdr-recent/review/${id}-code.json` }), was);
        const python = window()?.platform === "windows" ? "python" : "python3";
        const r = await exec(python, ["-I", `${slash(appHome())}/mods/review/reviewer.py`, "--detach", req], { timeout: 30000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "the review did not start");
      } catch (e) { this.note(`No code review: ${String(e?.message ?? e)}`, cx); }
      finally { this.codeStarting = false; await this.readCodeReview(); cx.notify(); }
    });
  }

  // ---- Which session the pages are about, and what Changes compares ----

  pickSession(id, cx) {
    this.store.sess = { ...(this.store.sess ?? {}), [this.root]: id }; this.save();
    this.turnPick = null; this.listed = null; this.sessionView = null; this.planPick = null;
    this.refresh(cx); cx.notify();
  }
  // Claude's edits: every turn of the session.
  compareSession(cx) {
    const mode = this.pref().mode;
    if (mode !== "session" && mode !== "turn") this.setBase("session", "", cx);
    else if (this.turnPick !== null || this.scope?.mode !== "session") { this.turnPick = null; this.listed = null; this.refresh(cx); }
    cx.notify();
  }
  // One turn of the session.
  compareTurn(i, cx) {
    const mode = this.pref().mode;
    if (mode !== "session" && mode !== "turn") this.setBase("session", "", cx);
    this.turnPick = i; this.listed = null; this.refresh(cx); cx.notify();
  }
  // A file of the Overview, in Changes among Claude's edits.
  openFromOverview(path, cx) {
    this.setPage("changes", cx);
    if (this.scope?.mode === "session" && this.turnPick === null && this.files.some(f => f.path === path)) return this.pick(path, cx);
    this.wantPath = path; this.compareSession(cx);
  }
  compareLabel(mode) { return mode === "session" ? (this.turnPick === null ? `${this.who()}'s edits` : `Turn ${this.turnPick + 1}`) : MODES[mode] ?? mode; }

  dropdown(id, label, t, open, tip) {
    return pill(h_flex(), true, t).id(id).h(26).px(10).gap(6).flex_none().items_center().cursor_pointer()
      .text_size(12.5).hover(x => x.bg(t.hover)).tooltip(tip).on_click((_e, cx) => open(cx))
      .child(div().max_w(280).truncate().child(label)).child(div().text_color(t.dim).child("▾"));
  }

  // ---- One scroll: every file's diff under its bar, as the Claude app shows a change set ----

  stream() { return this.store.stream !== false; }
  // A file is open unless it is viewed, or was opened or folded by hand.
  isOpen(f) { return this.folded.has(f.path) ? this.folded.get(f.path) : !f.viewed; }

  // The rows of the one scroll: a bar per file, then its diff's lines when it is open (or a line while it is read).
  // Worked out again only when something they depend on changed (streamVer): every row's height crosses into Herdr.
  streamItems() {
    const o = this.opts(), key = `${this.streamVer}|${o.split}`;
    if (this.streamCache?.key === key && this.streamCache.rows === this.rows) return this.streamCache;
    const items = [], heights = [], tops = [], starts = new Map(), hunks = [];
    let y = 0;
    const add = (item, h) => { items.push(item); heights.push(h); tops.push(y); y += h; };
    let repo = null;
    for (const r of this.rows) {
      if (!r.file) continue;
      const f = r.file;
      // A session's several repositories: a heading where the next one starts.
      if (this.multi && (f.repo ?? 0) !== repo) { repo = f.repo ?? 0; add({ k: "g", repo, key: `g:${repo}` }, REPO_BAR); }
      starts.set(f.path, items.length);
      add({ k: "h", f, key: `h:${f.path}` }, BAR);
      if (!this.isOpen(f)) continue;
      const got = this.streamDiffs.get(f.path), lines = got?.view ? (o.split ? got.view.split : got.view.unified) : null;
      if (!lines) { add({ k: "w", f, key: `w:${f.path}`, text: got?.note || "Loading…" }, ROW + 14); continue; }
      const base = items.length;
      for (const h of o.split ? got.view.hunks.split : got.view.hunks.unified) hunks.push(base + h);
      for (let i = 0; i < lines.length; i++) add({ k: "r", f, i, key: `r:${f.path}:${i}` }, ROW);
    }
    return this.streamCache = { key, rows: this.rows, items, heights, tops, starts, hunks };
  }

  // Brings a row to the top of the scroll. The handle's "top" only brings a row below the view to its bottom edge, and
  // leaves one in view where it is: then the row one view further down is brought in, which puts this one at the top.
  streamScrollTo(index) {
    const s = this.streamItems(), h = this.streamScroll.viewport_size().height, y = this.streamScroll.offset().y, top = s.tops[index] ?? 0;
    if (!h || top <= y) { this.streamScroll.scroll_to_item(index, "top"); return; }
    let k = index;
    while (k + 1 < s.tops.length && s.tops[k + 1] + s.heights[k + 1] <= top + h) k++;
    this.streamScroll.scroll_to_item(k, "top");
  }

  // The row at the top of the scroll: the first not mostly above it (streamScrollTo lands up to a line short).
  streamTop() {
    const s = this.streamItems(), y = this.streamScroll.offset().y + 24;
    let lo = 0, hi = s.tops.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (s.tops[mid] + s.heights[mid] > y) hi = mid; else lo = mid + 1; }
    return Math.max(0, lo);
  }
  // The file clicked in or gone to last, else the one at the top.
  streamFile() {
    if (this.current && this.rows.some(r => r.file === this.current)) return this.current;
    return this.streamItems().items[this.streamTop()]?.f ?? null;
  }

  // The diffs of the files in sight and a little below are read, one at a time.
  streamWant(range, cx) {
    const items = this.streamCache?.items ?? [];
    for (let i = Math.max(0, range.start - 2); i < Math.min(items.length, range.end + 12); i++) {
      const f = items[i].f, got = f ? this.streamDiffs.get(f.path) : null;
      if (!f) continue;
      if (this.isOpen(f) && (!got || got.tag !== this.streamTag) && !this.streamQueue.includes(f.path)) this.streamQueue.push(f.path);
    }
    if (this.streamQueue.length && !this.pumping) this.pumpStream(cx);
  }

  pumpStream(cx) {
    this.pumping = true;
    cx.spawn(async cx => {
      try {
        while (this.streamQueue.length) {
          const tag = this.streamTag, group = [];
          while (this.streamQueue.length && group.length < 6) {
            const path = this.streamQueue[0], file = this.files.find(f => f.path === path);
            if (!file || !this.isOpen(file) || this.streamDiffs.get(path)?.tag === tag) { this.streamQueue.shift(); continue; }
            // Renames, new files, other repositories and unusually large patches keep the single-file path.
            const simple = !file.old && !file.fresh && !file.binary && !file.root && !file.range && !file.rel
              && file.add + file.del < 1500 && !/[\x00-\x1f"\\]/.test(path) && (this.opts().context ?? 3) < 100000;
            if (group.length && !simple) break;
            this.streamQueue.shift(); group.push(file);
            if (!simple) break;
          }
          if (!group.length) continue;
          const patches = group.length > 1 ? await this.batchDiff(group) : null;
          let drawn = false;
          for (const file of group) {
            if (tag !== this.streamTag) break;
            const got = await this.diffOf(file, cx, patches?.get(file.path));
            if (tag !== this.streamTag) break;
            // Read again and the same: its rows stand, and so do the lines selected in them.
            if (got.same) { got.same.tag = tag; if (file.fresh) cx.notify(); continue; }
            this.streamDiffs.set(file.path, { ...got, tag });
            this.streamVer++; drawn = true;
            if (!patches) cx.notify();
          }
          if (patches && drawn && tag === this.streamTag) cx.notify();
        }
      } finally { this.pumping = false; }
    });
  }

  // Match complete headers, independent of Git's path order. Fall back if Git
  // quoted a path, combined a rename, omitted a patch or hit the output limit.
  async batchDiff(group) {
    const paths = group.map(f => f.path);
    const r = await this.git(["--literal-pathspecs", ...diffArgs(this.opts()), "--no-renames",
      "--src-prefix=a/", "--dst-prefix=b/", ...this.range, "--", ...paths], 60000);
    if (r.code !== 0 || r.stdout.length > 2000000) return null;
    const headers = new Map(paths.map(p => [`diff --git a/${p} b/${p}`, p])), out = new Map();
    for (const patch of r.stdout.split(/(?=^diff --git )/m)) {
      const path = headers.get(patch.slice(0, patch.indexOf("\n")).trimEnd());
      if (!path || out.has(path)) return null;
      out.set(path, { code: 0, stdout: patch });
    }
    return out.size === group.length ? out : null;
  }

  // One file's diff as the one-file view builds it: { view, fresh, text } with the text it was built from, { note }, or
  // { same } when the text is that of the diff kept already.
  async diffOf(file, cx, patch) {
    const range = this.range, root = this.root, on = this.on, o = this.opts(), tag = this.streamTag, tip = this.tipOf(file);
    const had = this.streamDiffs.get(file.path), fresh = Boolean(file.fresh);
    const same = text => had?.view && had.fresh === fresh && had.text === text;
    const pause = async () => { if (this.streamTag !== tag) throw new Error("stale"); await cx.sleep(1); };
    try {
      if (file.fresh) {
        const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
        if (text === null) return { note: "Cannot read this file (too large or unreadable)" };
        if (text.includes("\0")) return { note: "A binary file: no text to compare" };
        const kept = same(text), view = kept ? had.view : await addedFile(text, file.path, pause);
        file.add = view.unified.length - 1;
        return kept ? { same: had } : { view, fresh, text };
      }
      const paths = file.old ? [file.oldRel ?? file.old, file.rel ?? file.path] : [file.rel ?? file.path];
      const r = patch ?? await this.gitIn(file.root ?? root, ["--literal-pathspecs", ...diffArgs(o), "-M", ...(file.range ?? range), "--", ...paths], 60000);
      const lines = r.code === 0 ? r.stdout.replace(/\r\n/g, "\n").split("\n") : null, at = lines ? lines.findIndex(l => l.startsWith("@@")) : -1;
      if (!lines) return { note: r.stderr || "git could not compare this file" };
      if (at < 0) return { note: file.binary ? "A binary file changed" : o.ignoreSpace ? "Only whitespace changed" : file.old ? `Renamed from ${file.old}, content unchanged` : "No text changes" };
      const all = lines.slice(at);
      if (all[all.length - 1] === "") all.pop();
      // From the first change on: the header differs between one file asked alone and several at once.
      const text = all.join("\n");
      if (same(text)) { had.view.tip = tip; return { same: had }; }
      const view = await build(all, file.path, pause);
      view.tip = tip;
      return { view, fresh, text };
    } catch (e) { return { note: String(e?.message ?? e) }; }
  }

  // A click in the one scroll: on a bar the Viewed box, ⋯ or the bar (fold, open); on a line, the selection.
  streamClick(key, cx) {
    this.handle.focus();
    const rest = key.slice(2);
    if (key.startsWith("h:")) {
      const f = this.files.find(x => x.path === rest);
      if (!f) return;
      const { x, w } = this.downAt ?? { x: 0, w: 0 }, right = w - x;
      if (w && right <= BAR_PAD + MORE_W) return this.fileMenu(f, cx);
      if (w && right <= BAR_PAD + MORE_W + 10 + VIEWED_W) return this.toggleViewed(f, cx);
      this.folded.set(f.path, !this.isOpen(f)); this.current = f; this.streamVer++; cx.notify();
      return;
    }
    if (!key.startsWith("r:")) return;
    const cut = rest.lastIndexOf(":"), path = rest.slice(0, cut), i = Number(rest.slice(cut + 1));
    const f = this.files.find(x => x.path === path), got = this.streamDiffs.get(path);
    if (!f || !got?.view) return;
    const same = this.current === f && this.view === got.view;
    this.current = f; this.view = got.view;
    this.sel = this.shift && this.sel && same ? { a: this.sel.a, b: i } : { a: i, b: i };
    this.aimNote(); cx.notify();
  }

  fileMenu(f, cx) {
    const abs = this.absOfPath(f.path).replace(/\\/g, "/");
    const rows = [{ op: `file-viewed:${f.path}`, label: f.viewed ? "Not viewed" : "Viewed", key: "V" },
      { op: `file-fold:${f.path}`, label: this.isOpen(f) ? "Collapse" : "Expand" },
      ...(f.status === "D" ? [] : [{ op: `file-open:${f.path}`, label: "Open in viewer" }]), { op: `copy:${abs}`, label: "Copy path" }];
    openOverlay({ mod: "review", kind: "popup", width: 200, height: rows.length * 27 + 12, props: { menu: { kind: "file", rows, from: this.id } } });
    cx.notify();
  }

  // A file in the scroll: opened, at the top.
  jumpTo(path, cx) {
    const f = this.files.find(x => x.path === path);
    if (!f) return;
    if (!this.isOpen(f)) { this.folded.set(path, true); this.streamVer++; }
    const at = this.streamItems().starts.get(path);
    if (at !== undefined) this.streamLand(at, cx); else this.streamOn(f);
    this.handle.focus(); cx.notify();
  }

  // The file V, Enter and the arrows act on.
  streamOn(f) {
    if (this.current !== f) { this.current = f; this.sel = null; this.view = this.streamDiffs.get(f.path)?.view ?? null; }
  }

  // Goes to a row of the scroll and into its file. The row is kept by file and line (diffs read meanwhile move the
  // rows), with where the scroll ended up: near the end it cannot bring a row to the top.
  streamLand(to, cx) {
    const it = this.streamItems().items[to];
    this.streamOn(it.f); this.streamScrollTo(to);
    const mark = this.stepped = { path: it.f.path, i: it.k === "r" ? it.i : -1, split: this.opts().split, y: null };
    cx.spawn(async cx => { await cx.sleep(80); mark.y = this.streamScroll.offset().y; });
    cx.notify();
  }
  // The row gone to last, while the scroll is still there; -1 when it is not.
  streamLanded() {
    const m = this.stepped, s = this.streamItems(), at = m?.path ? s.starts.get(m.path) : undefined;
    if (at === undefined || m.split !== this.opts().split || (m.y !== null && Math.abs(m.y - this.streamScroll.offset().y) > ROW)) return -1;
    return s.items[at + 1 + m.i]?.f?.path === m.path ? at + 1 + m.i : at;
  }

  // F7 / Shift+F7 across the files: the next change of a read file, else the next open file's bar (which reads it).
  streamStep(dir, cx) {
    // On from the change gone to last while the scroll is still there, else from the top.
    const s = this.streamItems(), last = this.streamLanded(), from = last >= 0 ? last : this.streamTop();
    // A read file's changes; the bar of an open one not read yet, which reads it.
    const bars = [...s.starts].filter(([p]) => { const f = this.files.find(x => x.path === p); return f && this.isOpen(f) && !this.streamDiffs.get(p)?.view; }).map(([, i]) => i);
    const marks = [...s.hunks, ...bars].sort((a, b) => a - b);
    const to = dir > 0 ? marks.find(i => i > from) : [...marks].reverse().find(i => i < from);
    if (to !== undefined) this.streamLand(to, cx);
  }

  streamMove(rows, dir, extend, cx) {
    // With no line selected: from the change F7 went to.
    const from = this.stepped?.path === this.current?.path ? this.stepped?.i ?? -1 : -1;
    const at = Math.max(0, Math.min(rows.length - 1, (this.sel?.b ?? from) + dir));
    this.sel = extend && this.sel ? { a: this.sel.a, b: at } : { a: at, b: at };
    const start = this.current ? this.streamItems().starts.get(this.current.path) : undefined;
    if (start !== undefined) this.streamScroll.scroll_to_item(start + 1 + at);
    this.aimNote(); cx.notify();
  }

  // A note's lines in the scroll, once its file's diff is read.
  streamNote(file, n, cx) {
    this.jumpTo(file.path, cx);
    cx.spawn(async cx => {
      for (let i = 0; i < 60 && !this.streamDiffs.get(file.path)?.view; i++) await cx.sleep(50);
      const got = this.streamDiffs.get(file.path);
      if (!got?.view) return;
      const rows = this.opts().split ? got.view.split : got.view.unified;
      const at = rows.findIndex(r => ((r.right ?? r).n ?? -1) >= n.from && (r.right ?? r).kind !== "@");
      if (at < 0) return;
      this.current = file; this.view = got.view; this.sel = { a: at, b: at };
      const start = this.streamItems().starts.get(file.path);
      if (start !== undefined) this.streamScrollTo(start + 1 + Math.max(0, at - 3));
      cx.notify();
    });
  }

  // The Changes toolbar, as the app's: what is compared (Claude's edits, one turn, or git's), how many files were viewed
  // and the lines; in one scroll also the file list, the filter and notes waiting; the View menu.
  changesBar(t) {
    const pref = this.pref(), mode = this.scope?.mode ?? pref.mode, stream = this.stream();
    const shown = this.rows.filter(r => r.file).map(r => r.file), viewed = shown.filter(f => f.viewed).length;
    const add = shown.reduce((n, f) => n + f.add, 0), del = shown.reduce((n, f) => n + f.del, 0), notes = this.notes.length;
    return h_flex().h(40).flex_none().px(10).gap(10).items_center().border_b(1).border_color(t.border).text_size(12.5)
      .when(stream, el => el.child(this.button("review-files", "≡", t, (_e, _cx) => { this.store.files = !this.store.files; this.save(); }, this.store.files === true, "The file list and the notes, on the left")))
      .child(this.dropdown("review-compare", this.compareLabel(mode), t, cx => this.openMenu("compare", cx), "What the changes are compared with"))
      .when(["branch", "last", "commit", "pr"].includes(pref.mode), el => el.child(Input.new(this.baseInputs[pref.mode]).w(pref.mode === "pr" ? 260 : 150).flex_none().h(26).px(8).rounded(7).border_1().border_color(t.input).bg(t.soft).text_size(12.5).text_color(t.foreground)))
      .when(pref.mode === "pr", el => el
        .child(this.button("review-branches", "Branches ▾", t, (_e, cx) => { cx.spawn(cx => this.openBranches(cx)); }, false, "Pick the pull request's branch among the remote's"))
        .child(this.button("review-fetch", "Fetch", t, (_e, cx) => this.setBase("pr", pref.arg ?? "", cx), false, "Fetch both branches again")))
      .child(div().flex_none().text_color(t.foreground).child(`${viewed} of ${shown.length} file${shown.length === 1 ? "" : "s"} viewed`))
      .when(add > 0, el => el.child(div().flex_none().text_color(t.ansi2).child(`+${thousands(add)}`)))
      .when(del > 0, el => el.child(div().flex_none().text_color(t.ansi1).child(`−${thousands(del)}`)))
      .child(div().flex_1())
      .when(stream, el => el.child(Input.new(this.filter).w(200).flex_none().h(26).px(8).rounded(7).border_1().border_color(t.input).bg(t.soft).text_size(12.5).text_color(t.foreground)))
      .when(stream && notes > 0 && this.store.files !== true, el => el
        .child(div().flex_none().text_color(t.blocked).child(`${notes} note${notes === 1 ? "" : "s"}`))
        .child(this.button("review-send-bar", "Send review", t, (_e, cx) => this.sendReview(cx), false, "Put the notes into the agent's prompt, without sending it", true)))
      .child(this.button("review-view-bar", "View ▾", t, (_e, cx) => this.openMenu("view", cx), false, "One scroll or one file, side by side (S), whitespace (W), lines around a change"));
  }

  // A file's bar: fold mark, path, + and −, what happened to it, the Viewed box and ⋯ (their widths are fixed: a click
  // is told apart by where it lands, see streamClick).
  fileBar(f, t) {
    // Under its repository's heading a file is named as in that repository.
    const shown = f.rel ?? f.path, open = this.isOpen(f), cut = shown.lastIndexOf("/"), name = shown.slice(cut + 1);
    let dir = cut < 0 ? "" : shown.slice(0, cut + 1);
    if (dir.length > 70) dir = `…${dir.slice(-69)}`;
    const word = { A: "New", "?": "New", D: "Deleted", R: "Renamed", C: "Copied" }[f.status] ?? "";
    const picked = this.current === f, mono = settings()?.font_family ?? "JetBrains Mono";
    return div().h(BAR).flex_none().pt(10).child(h_flex().id(`bar-${f.path}`).h(BAR - 10).px(BAR_PAD).gap(10).items_center().cursor_pointer()
      .bg(t.raised).border_t(1).border_b(1).border_color(picked ? t.accent : t.border).hover(x => x.bg(t.hover))
      .child(div().w(12).flex_none().text_color(t.dim).child(open ? "▾" : "▸"))
      .child(h_flex().flex_1().min_w(0).items_baseline().font_family(mono)
        .child(div().min_w(0).truncate().text_color(t.dim).child(dir))
        .child(div().flex_none().text_color(f.viewed ? t.muted : t.foreground).child(name)))
      .when(f.add > 0, el => el.child(div().flex_none().text_color(t.ansi2).child(`+${f.add}`)))
      .when(f.del > 0, el => el.child(div().flex_none().text_color(t.ansi1).child(`−${f.del}`)))
      .when(Boolean(this.aiByPath?.get(f.path)), el => el.child(div().flex_none().text_size(11.5)
        .text_color(LEVEL_COLOR(t, this.aiByPath.get(f.path).level)).child(`✦ ${this.aiByPath.get(f.path).level}`)))
      .when((f.risk?.level ?? 0) > 0, el => el.child(div().flex_none().px(6).py(1).rounded(4).text_size(11.5)
        .text_color(f.risk.level > 1 ? t.ansi1 : t.blocked).border_1().border_color(f.risk.level > 1 ? t.ansi1 : t.blocked)
        .child(`${f.risk.level > 1 ? "⚠ " : ""}${f.risk.why[0]}${f.risk.why.length > 1 ? ` +${f.risk.why.length - 1}` : ""}`)))
      .when(Boolean(word), el => el.child(div().flex_none().text_size(12).text_color(t.muted).child(word)))
      .child(h_flex().w(VIEWED_W).flex_none().gap(7).items_center().text_size(12.5)
        .child(h_flex().w(16).h(16).flex_none().rounded(4).border_1().items_center().justify_center()
          .border_color(f.viewed ? t.accent : t.dim).when(f.viewed, el => el.bg(t.accent)).text_size(11).text_color(t.accent_foreground).child(f.viewed ? "✓" : ""))
        .child(div().text_color(f.viewed ? t.foreground : t.muted).child("Viewed")))
      .child(div().w(MORE_W).flex_none().text_color(t.dim).child("⋯")));
  }

  // A repository's heading in the one scroll: its name, branch, files and lines.
  repoBar(i, t) {
    const r = i ? this.others.find(o => o.i === i) : { name: (this.root ?? "").split("/").pop(), branch: this.branch };
    const files = this.files.filter(f => (f.repo ?? 0) === i), add = files.reduce((n, f) => n + f.add, 0), del = files.reduce((n, f) => n + f.del, 0);
    return div().h(REPO_BAR).flex_none().pt(14).child(h_flex().h(REPO_BAR - 14).px(10).gap(10).items_center().border_b(2).border_color(t.accent)
      .child(div().flex_none().font_semibold().text_size(14).child(r?.name ?? ""))
      .when(Boolean(r?.branch), el => el.child(div().flex_none().text_size(12).text_color(t.accent).child(r.branch)))
      .child(div().flex_1())
      .child(div().flex_none().text_size(12).text_color(t.muted).child(`${files.length} file${files.length === 1 ? "" : "s"}`))
      .when(add > 0, el => el.child(div().flex_none().text_size(12).text_color(t.ansi2).child(`+${add}`)))
      .when(del > 0, el => el.child(div().flex_none().text_size(12).text_color(t.ansi1).child(`−${del}`))));
  }

  streamRow(it, t, colors, lo, hi) {
    if (it.k === "g") return this.repoBar(it.repo, t);
    if (it.k === "h") return this.fileBar(it.f, t);
    if (it.k === "w") return h_flex().h(ROW + 14).flex_none().px(16).items_center().text_size(12).text_color(t.dim).child(it.text);
    const got = this.streamDiffs.get(it.f.path), o = this.opts(), lines = got?.view ? (o.split ? got.view.split : got.view.unified) : null, r = lines?.[it.i];
    if (!r) return div().h(ROW).flex_none();
    const noted = (this.notesBy?.get(it.f.path) ?? []).some(n => { const x = r.right ?? r; return (!n.tip || n.tip === got.view.tip?.sha) && x.n != null && x.kind !== "@" && x.n >= n.from && x.n <= n.to; });
    const selected = this.current === it.f && this.view === got.view && it.i >= lo && it.i <= hi;
    return row(r, { t, colors, digits: got.view.digits, split: o.split, selected, noted }).font_family(settings()?.font_family ?? "JetBrains Mono");
  }

  streamPanel(t, dark) {
    const s = this.streamItems(), colors = palette(t, dark), items = s.items;
    this.notesBy = new Map();
    for (const n of this.notes) { if (!this.notesBy.has(n.path)) this.notesBy.set(n.path, []); this.notesBy.get(n.path).push(n); }
    const lo = this.sel ? Math.min(this.sel.a, this.sel.b) : -1, hi = this.sel ? Math.max(this.sel.a, this.sel.b) : -1;
    const empty = { session: this.scope?.pick != null ? "This turn changed no files" : "The session changed no files", turn: "Its last turn changed no files",
      local: "Nothing is uncommitted", branch: "No changes on this branch yet", commit: "This commit changes no files", pr: "The branch changes nothing its target does not have" };
    const body = !items.length
      ? div().p(16).text_size(12.5).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? (this.loading ? "Reading the changes…" : (this.filter?.value() ?? "").trim() ? "No file matches the filter" : empty[this.scope?.mode] ?? "No changes"))
      : div().flex_1().min_h(0).relative().text_size(FONT)
        // Where a press lands on a bar tells its Viewed box and ⋯ from the rest; Shift extends a selection.
        .on_mouse_down("left", (e, _cx) => { this.shift = Boolean(e.modifiers?.shift); this.downAt = { x: e.local_position?.x ?? 0, w: e.bounds?.width ?? 0 }; })
        .child(v_virtual_list("review-stream", items.length, s.heights, i => items[i].key, (range, cx) => {
          this.streamWant(range, cx);
          return items.slice(range.start, range.end).map(it => this.streamRow(it, t, colors, lo, hi));
        }).track_scroll(this.streamScroll).size_full().on_item_click((key, cx) => this.streamClick(key, cx)))
        .child(Scrollbar.vertical("review-stream").viewport_from_layout().absolute().inset_0());
    return v_flex().flex_1().min_w(0).min_h(0).when(Boolean(this.noting), el => el.child(this.noteBarOf(t))).child(body);
  }

  // The bar a note is typed in, over the diff.
  noteBarOf(t) {
    const n = this.noting;
    return h_flex().h(38).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(12).text_color(t.dim).child(this.editing ? "Edit note" : `Note on ${n.path.split("/").pop()}:${n.from}${n.to > n.from ? `-${n.to}` : ""}`))
      .child(Input.new(this.noteInput).flex_1().h(26).px(8).rounded(7).border_1().border_color(t.accent).bg(t.soft).text_size(12.5).text_color(t.foreground))
      .child(this.button("review-note-save", "Save", t, (_e, cx) => this.saveNote(cx), true, "Save the note (Enter)"))
      .child(this.button("review-note-cancel", "Cancel", t, (_e, cx) => this.stopNote(cx, true), false, "Drop what is typed; Esc keeps it for the next note on these lines"));
  }

  // ---- Session pages ----

  // The page on show for a session: kept for the next session too.
  setPage(page, cx) {
    this.store.page = page; this.save();
    cx.notify();
  }

  tabs(t, page) {
    const tab = (id, label) => pill(h_flex(), page === id, t).id(`review-page-${id}`).h(26).px(12).flex_none().items_center().cursor_pointer().text_size(12.5)
      .hover(st => st.bg(t.hover)).on_click((_e, cx) => this.setPage(id, cx)).child(label);
    return h_flex().h(38).flex_none().px(12).gap(4).items_center().border_b(1).border_color(t.border)
      .child(tab("overview", "Overview")).child(tab("changes", this.files.length ? `Changes · ${this.files.length}` : "Changes")).child(tab("plan", "Plan"));
  }

  // The agent of a session while it runs. An earlier session of the same terminal (before /clear) is not the one
  // running there, so it gets neither the agent's name nor its status.
  agentOf(s) {
    if (!s?.terminal) return null;
    if (Object.values(this.sessions ?? {}).some(o => o !== s && o.terminal === s.terminal && (o.at ?? 0) > (s.at ?? 0))) return null;
    return agents().find(a => a.address === s.terminal || a.address.endsWith(`/${s.terminal}`)) ?? null;
  }

  // A session's name: its own /rename (in Codex the thread's name), else its running agent's name, else Claude's title for it, else its first
  // prompt, else "New session" with when it began. A name /clear carried over from the session before is none of
  // these: Claude Code writes it into the new session again and again, and the terminal keeps showing it.
  nameOf(s) {
    const a = this.agentOf(s);
    const prev = Object.values(this.sessions ?? {}).filter(o => o !== s && s?.terminal && o.terminal === s.terminal && (o.at ?? 0) <= (s.first ?? 0))
      .sort((x, y) => (y.at ?? 0) - (x.at ?? 0))[0];
    const taken = new Set([s?.inherited, prev?.title, prev?.ai_title, prev?.inherited].filter(Boolean).map(bare));
    const mine = n => (n = bare(n)) && !taken.has(n) ? n : "";
    const name = mine(s?.title) || mine(a?.pane_name || a?.title) || mine(s?.ai_title) || s?.turns?.[0]?.prompt || "";
    return name ? (name.length > 48 ? `${name.slice(0, 47)}…` : name) : `New session · ${when(s?.first ?? 0)}`;
  }

  // The plan files of a session, newest last: those the hook found, and plan files among what Claude wrote. The shown
  // session's progress ledgers (readLedgers) come first, so that the plan itself is what the Plan tab opens.
  plansOf(s, ledgers = true) {
    const out = ledgers && s && s === this.session?.[1] ? [...(this.ledgers ?? [])] : [];
    for (const p of [...(s?.plans ?? []), ...(s?.edits ?? []).filter(p => PLAN_FILE.test(p))]) if (!out.includes(p)) out.push(p);
    return out;
  }

  // superpowers' subagent-driven runs keep a plan's ledger in .superpowers/sdd/<plan name>[-<its folder>]/progress.md,
  // written by shell commands the hook does not see: found here from the plan files, by the plan its first line names.
  async readLedgers() {
    const want = this.plansOf(this.session?.[1], false), key = want.join("|");
    // A ledger starts when the run does: looked for again until each plan has one (specs never do; a few small reads).
    if (key === this.ledgersKey && (this.ledgers?.length ?? 0) >= want.length) return this.readLedgerShown();
    const roots = [this.root, ...this.others.map(o => o.root)].filter(Boolean).map(slash), found = [];
    for (const p of want) {
      const root = roots.find(r => p.toLowerCase().startsWith(`${r.toLowerCase()}/`));
      if (!root) continue;
      const slug = p.split("/").pop().replace(/\.md$/i, ""), parent = p.split("/").slice(-2, -1)[0];
      for (const dir of [slug, `${slug}-${parent}`]) {
        const at = `${root}/.superpowers/sdd/${dir}/progress.md`;
        const text = await readTextFile(at, { on: this.on }).catch(() => null);
        if (text && text.split("\n", 1)[0].includes(p.slice(root.length + 1))) { found.push(at); break; }
      }
    }
    this.ledgersKey = key; this.ledgers = found;
    await this.readLedgerShown();
  }

  // The ledger on show in the Plan tab grows as tasks finish: its text is read again with each refresh.
  async readLedgerShown() {
    const path = this.planPath;
    if (!path || !(this.ledgers ?? []).includes(path) || this.planText === null) return;
    const text = await readTextFile(path, { on: this.on }).catch(() => null);
    if (text === null || text === this.planText || this.planPath !== path) return;
    this.planText = text; this.planParts = mdParts(text); this.planSeq = (this.planSeq ?? 0) + 1;
    this.planState?.release(); this.planState = this.store.planSource ? EditorState.new({ language: "markdown", readonly: true, value: text, soft_wrap: true }) : null;
  }

  // What the session did and where it stands: status, goal, changes, turns, background tasks, the session itself.
  overview(t) {
    if (!this.session) return v_flex().flex_1().p(24).gap(8).text_size(12.5).text_color(t.dim)
      .child(div().text_size(16).text_color(t.foreground).child("No agent session saved here yet"))
      .child(div().child("The kit's turn hook saves one as Claude or Codex works in this repository. Until then Changes shows what is not committed."));
    const [id, s] = this.session, sv = this.sessionView, st = sv?.stats, svFiles = sv?.files ?? [];
    const root = (this.root ?? "").replace(/\\/g, "/"), a = this.agentOf(s);
    const status = a ? ({ working: "Working", blocked: "Waits for your answer", done: "Done", idle: "Idle" }[a.status] ?? a.status) : "Not running";
    const dotColor = a ? ({ working: t.working, blocked: t.blocked, done: t.done }[a.status] ?? t.dim) : t.dim;
    const section = (title, right = null) => h_flex().gap(8).items_baseline().mt(6)
      .child(div().font_semibold().text_size(14).child(title)).child(div().flex_1()).when(Boolean(right), el => el.child(right));
    const line = (id, left, text, right, go, color = t.foreground) => h_flex().id(id).h(24).flex_none().px(8).gap(10).items_center().rounded(5)
      .when(Boolean(go), el => el.cursor_pointer().hover(x => x.bg(t.hover)).on_click((_e, cx) => go(cx)))
      .child(div().w(30).flex_none().text_size(11.5).text_color(t.dim).child(left))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(color).child(text))
      .when(Boolean(right), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(right)));
    const card = () => cardOf(v_flex(), t).gap(1).p(6);
    const fact = (k, v) => h_flex().gap(12).py(3).text_size(12.5).child(div().w(110).flex_none().text_color(t.dim).child(k)).child(div().flex_1().min_w(0).truncate().child(v));
    const files = n => n ? `${n} file${n === 1 ? "" : "s"}` : "no files";
    const turns = s.turns ?? [], goal = s.goal, tasks = s.background?.tasks ?? [];
    // A turn's files in all the session's repositories (a turn starts at the same time in each).
    const turnFiles = t => t.files + this.others.reduce((n, o) => n + ((o.s.turns ?? []).find(x => x.from === t.from)?.files ?? 0), 0);
    const roots = [root, ...this.others.map(o => o.root)].filter(Boolean).map(r => r.toLowerCase() + "/");
    const outside = (s.edits ?? []).filter(p => !roots.some(r => p.toLowerCase().startsWith(r))).reverse();
    // Written here but not among git's changes: git ignores it (a spec under docs/superpowers/), or it is as it was.
    const plans = this.plansOf(s).reverse(), rel = p => p.slice((roots.find(r => p.toLowerCase().startsWith(r)) ?? "").length);
    const listed = new Set([...svFiles.map(x => slash(this.absOfPath(x.path))), ...plans].map(p => p.toLowerCase()));
    const unseen = sv ? (s.edits ?? []).filter(p => roots.some(r => p.toLowerCase().startsWith(r)) && !listed.has(p.toLowerCase())).reverse() : [];
    const groups = (sv?.groups ?? []).filter(g => g.files.length);
    const ai = this.aiReview?.session === id ? this.aiReview : null, model = this.reviewModel(), who = this.who(), byCodex = model === "codex";
    const reviewing = Boolean(this.reviewing) || Boolean(ai?.running && Date.now() - ai.at < 600000), since = ai ? turns.length - (ai.turns ?? turns.length) : 0;
    const code = this.codeReview?.session === id ? this.codeReview : null, findings = code?.findings ?? [];
    const level = CODE_LEVELS[this.store.codeLevel] ? this.store.codeLevel : "medium", codeRunning = this.codeStarting || Boolean(code?.running);
    const risky = svFiles.filter(x => (x.risk?.level ?? 0) > 0)
      .sort((a, b) => b.risk.level - a.risk.level || (b.add + b.del) - (a.add + a.del)).slice(0, 6);
    const goalLines = (goal?.text ?? "").split("\n"), goalShort = !this.goalOpen && goalLines.length > 8;
    const running = tasks.filter(x => x.status === "running" || x.status === "pending").length;
    const box = v_flex().w_full().max_w(980).gap(8)
      // Who and where.
      .child(v_flex().gap(4)
        .child(div().text_size(18).font_semibold().child(this.nameOf(s)))
        .child(h_flex().gap(6).items_center().text_size(12.5).text_color(t.muted)
          .child(div().w(8).h(8).flex_none().rounded(4).bg(dotColor)).child(status)
          .child(div().text_color(t.dim).child(`· ${this.on ? this.on : "This computer"}${this.branch ? ` · ${this.branch}` : ""}${this.others.length ? ` · ${this.others.length + 1} repositories` : ""}${s.model ? ` · ${s.model}` : ""}`))))
      // The goal set with /goal.
      .when(Boolean(goal), el => el.child(section("Goal", div().text_size(12).text_color(goal.met ? t.ansi2 : t.blocked).child(goal.met ? "met" : "not met yet")))
        .child(cardOf(v_flex(), t).id("review-goal").p(10).text_size(12.5).gap(1)
          .children((goalShort ? goalLines.slice(0, 8) : goalLines).map((l, i) => div().id(`goal-${i}`).min_h(16).child(l || " ")))
          .when(goalLines.length > 8, el => el.child(h_flex().id("review-goal-more").mt(4).text_size(12).text_color(t.accent).cursor_pointer()
            .on_click((_e, cx) => { this.goalOpen = !this.goalOpen; cx.notify(); }).child(goalShort ? `Show all ${goalLines.length} lines` : "Show less")))))
      // The plan it worked from (a superpowers spec, a plan file), newest first: one opens in the Plan tab.
      .when(plans.length > 0, el => el.child(section("Plan", div().text_size(11.5).text_color(t.dim).child("the specs, plans and task ledgers it wrote or read")))
        .child(card().children(plans.slice(0, 6).map((p, i) => line(`ov-plan-${i}`, /superpowers\/specs\//i.test(p) ? "spec" : /\/\.superpowers\/sdd\//i.test(p) ? "tasks" : "plan",
          p.split("/").pop(), rel(p).split("/").slice(0, -1).join("/"), cx => { this.planPick = p; this.setPage("plan", cx); })))))
      // What changed: the numbers, the files, and what the agent wrote outside the repository.
      .child(section("Changes", st?.files ? h_flex().gap(6).text_size(12.5).when(st.add > 0, el => el.child(div().text_color(t.ansi2).child(`+${st.add}`))).when(st.del > 0, el => el.child(div().text_color(t.ansi1).child(`−${st.del}`))) : null))
      .child(card()
        .when(!svFiles.length, el => el.child(div().p(6).text_size(12.5).text_color(t.dim)
          .child(!sv ? "Reading the changes…" : sv.gone ? "Its saved work trees are gone from git (cleaned up)"
            : unseen.length ? `No change git tracks: what ${who} wrote here is below` : "No files changed in this repository")))
        // Several repositories: each under its name and branch.
        .children((groups.length > 1 ? groups : [{ files: svFiles }]).flatMap(g => [
          ...(groups.length > 1 ? [h_flex().id(`ov-repo-${g.i}`).h(26).flex_none().px(8).gap(8).items_center().mt(g.i ? 6 : 0)
            .child(div().font_semibold().text_size(12.5).child(g.name)).when(Boolean(g.branch), el => el.child(div().text_size(11.5).text_color(t.accent).child(g.branch)))
            .child(div().flex_1()).child(div().text_size(11.5).text_color(t.dim).child(files(g.files.length)))] : []),
          ...g.files.slice(0, groups.length > 1 ? 6 : 10).map((x, i) => line(`ov-file-${g.i ?? 0}-${i}`, x.status, groups.length > 1 ? (x.rel ?? x.path) : x.path,
            `${x.add ? `+${x.add}` : ""}${x.del ? ` −${x.del}` : ""}`, cx => this.openFromOverview(x.path, cx)))]))
        .when(svFiles.length > 0, el => el.child(line("ov-files-all", "", svFiles.length > 10 ? `All ${svFiles.length} files in Changes` : "Open in Changes", null,
          cx => { this.setPage("changes", cx); this.compareSession(cx); }, t.accent))))
      // The turn under way is saved when it ends: until then its changes are not here.
      .when(a?.status === "working", el => el.child(div().text_size(12).text_color(t.dim).mt(2).child("The turn under way shows here when it ends")))
      .when(unseen.length > 0, el => el.child(div().text_size(12).text_color(t.dim).mt(2).child(`Written by ${who} here, not in git's changes: ignored by git, or back as it was`))
        .child(card().children(unseen.slice(0, 10).map((p, i) => line(`ov-unseen-${i}`, "", rel(p), null, () => openFile(p, null, null))))))
      .when(outside.length > 0, el => el.child(div().text_size(12).text_color(t.dim).mt(2).child(`Also written by ${who}, outside this repository`))
        .child(card().children(outside.slice(0, 10).map((p, i) => line(`ov-out-${i}`, "", p, null, () => openFile(p, null, null))))))
      // Two reviews on request, on the model chosen here: a fresh Claude on the diff, or Claude Code's own /code-review.
      .child(section("Reviewer's view", h_flex().gap(4).items_center()
        .children(this.reviewers().map(m => this.button(`review-ai-model-${m}`, REVIEWERS[m].name, t, (_e, _cx) => { this.store.reviewModel = m; this.save(); }, model === m, REVIEWERS[m].tip)))))
      .child(cardOf(v_flex(), t).id("review-ai").p(10).gap(8).text_size(12.5)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_none().font_medium().child("Quick review"))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(byCodex ? "a fresh Codex reads the diff, the goal and the prompts, read only" : "a fresh Claude reads the diff, the goal and the prompts, with no tools"))
          .child(this.button("review-ai-ask", reviewing ? "Reviewing…" : ai ? "Ask again" : "Ask for a review", t, (_e, cx) => this.askReview(cx), false,
            `A fresh ${byCodex ? "Codex" : "Claude"}, not the agent, says what is risky and what to check. Uses your plan.`, !reviewing && !this.on)))
        .when(reviewing, el => el.child(div().text_color(t.muted).child(`Reviewing with ${reviewer(this.reviewing?.model ?? ai?.model)}, started ${when(this.reviewing?.at ?? ai.at)}: a minute or so.`)))
        .when(!reviewing && Boolean(this.reviewError || ai?.error), el => el.child(div().text_color(t.ansi1).child(`No review: ${this.reviewError || ai.error}`)))
        .when(!reviewing && !ai && !this.reviewError && Boolean(this.on), el => el.child(div().text_color(t.dim).child("On this computer only for now.")))
        .when(!reviewing && Boolean(ai?.summary), el => el.child(div().child(ai.summary)))
        .when(!reviewing && (ai?.files?.length ?? 0) > 0, el => el.children(ai.files.map((x, i) => v_flex().id(`ai-file-${i}`).px(6).py(4).gap(2).rounded(5)
          .cursor_pointer().hover(h => h.bg(t.hover)).on_click((_e, cx) => this.openFromOverview(x.path, cx))
          .child(h_flex().gap(8).items_center()
            .child(div().flex_none().text_color(LEVEL_COLOR(t, x.level)).child(`✦ ${x.level}`))
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(`${x.path}${x.lines ? `:${x.lines[0]}${x.lines[1] > x.lines[0] ? `-${x.lines[1]}` : ""}` : ""}`)))
          .when(Boolean(x.why), el => el.child(div().text_color(t.muted).child(x.why)))
          .when(Boolean(x.check), el => el.child(div().text_color(t.dim).child(`Check: ${x.check}`))))))
        .when(!reviewing && Boolean(ai?.done), el => el.child(h_flex().gap(8).items_center().text_size(11.5).text_color(t.dim)
          .child(div().flex_1().child(`Asked ${when(ai.at)} with ${reviewer(ai.model)}${since > 0 ? ` · ${since} turn${since === 1 ? "" : "s"} since` : ""}`))
          .when((ai?.files?.length ?? 0) > 0, el => el.child(this.button("review-ai-notes", "Add as notes", t, (_e, cx) => this.aiNotes(cx), false, "Make review notes of its points, for Send review"))))))
      .child(cardOf(v_flex(), t).id("review-code").p(10).gap(8).text_size(12.5)
        .child(h_flex().gap(4).items_center()
          .child(div().flex_none().font_medium().mr(6).child(byCodex ? "codex review" : "/code-review"))
          // Codex's review has no levels: it looks as hard as its own effort says.
          .children(byCodex ? [] : Object.entries(CODE_LEVELS).map(([l, tip]) => this.button(`review-code-${l}`, l, t, (_e, _cx) => { this.store.codeLevel = l; this.save(); }, level === l, tip)))
          .child(div().flex_1())
          .child(this.button("review-code-run", codeRunning ? "Reviewing…" : code?.done ? "Run again" : byCodex ? "Run codex review" : "Run /code-review", t, (_e, cx) => this.runCodeReview(cx), false,
            `${byCodex ? "Codex" : "Claude Code"}'s own review, in the agent's repository: the branch against origin/HEAD and what is not committed. Read only; uses your plan${byCodex ? "" : ", more at a higher level"}.`, !codeRunning && !this.on)))
        .when(codeRunning, el => el.child(div().text_color(t.muted).child(`Running ${(code?.model ?? model) === "codex" ? "codex review" : `/code-review ${code?.level ?? level} with ${reviewer(code?.model ?? model)}`}${code?.at ? `, started ${when(code.at)}` : ""}. A thorough review can take many minutes; it goes on if this tab closes.`)))
        .when(!codeRunning && Boolean(code?.error), el => el.child(div().text_color(t.ansi1).child(`No review: ${code.error}`)))
        .when(!codeRunning && !code, el => el.child(div().text_color(t.dim)
          .child(this.on ? "On this computer only for now." : byCodex ? "Codex's own review in the repository, with your settings: the branch against origin/HEAD and what is not committed. It can read files and run git, not change them." : "Claude Code's own review in the repository, with your settings: the branch against origin/HEAD and what is not committed. It can read files and run git, not change them. The level sets how hard it looks, and how long and how much of your plan it takes.")))
        .when(!codeRunning && Boolean(code?.done) && !code?.error, el => el
          .child(div().child(findings.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"}` : "No findings"))
          .children(findings.map((x, i) => v_flex().id(`code-finding-${i}`).px(6).py(4).gap(2).rounded(5)
            .cursor_pointer().hover(h => h.bg(t.hover)).on_click((_e, cx) => this.openFromOverview(x.path, cx))
            .child(h_flex().gap(8).items_center()
              .child(div().flex_none().text_color(SEVERITY_COLOR(t, x.severity)).child(x.severity))
              .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(`${x.path}:${x.line}${x.end ? `-${x.end}` : ""}`)))
            .child(div().text_color(t.muted).child(x.text))))
          .when(!findings.length && Boolean(code.text), el => el.child(div().text_color(t.muted).child(code.text)))
          .child(h_flex().gap(8).items_center().text_size(11.5).text_color(t.dim)
            .child(div().flex_1().child(`Ran ${when(code.at)}${code.model === "codex" ? "" : ` · ${code.level}`} · ${reviewer(code.model)}`))
            .when(findings.length > 0, el => el.child(this.button("review-code-notes", "Add as notes", t, (_e, cx) => this.codeNotes(cx), false, "Make review notes of its findings, for Send review"))))))
      // The riskiest of the session's files, with why: where to look first.
      .when(risky.length > 0, el => el.child(section("Where to look first", div().text_size(11.5).text_color(t.dim).child("from the paths and sizes alone")))
        .child(card().children(risky.map((x, i) => line(`ov-risk-${i}`, x.risk.level > 1 ? "⚠" : "•", x.path, x.risk.why.join(", "),
          cx => this.openFromOverview(x.path, cx), x.risk.level > 1 ? t.ansi1 : t.blocked)))))
      // The turns, newest first: one opens in Changes.
      .child(section(`Turns · ${turns.length}`))
      .child(card().children(turns.map((_, i) => turns.length - 1 - i).map(i => line(`ov-turn-${i}`, `#${i + 1}`,
        `${when(turns[i].at)}   ${turns[i].prompt || "(no prompt saved)"}`, files(turnFiles(turns[i])),
        cx => { this.setPage("changes", cx); this.compareTurn(i, cx); }))))
      // What ran beside the agent, as its last turn ended. Codex does not tell.
      .when(s.agent !== "codex", el => el.child(section("In the background", s.background ? div().text_size(11.5).text_color(t.dim).child(`as of ${when(s.background.at)}`) : null))
      .child(card()
        .when(!tasks.length, el => el.child(div().p(6).text_size(12.5).text_color(t.dim).child(s.background ? "Nothing ran beside it" : "Not known yet: the hook notes it at the end of a turn")))
        .when(tasks.length > 0, el => el.child(div().px(8).py(2).text_size(12).text_color(t.dim).child(`${running} running · ${tasks.length - running} finished`)))
        .children(tasks.map((x, i) => line(`ov-task-${i}`, x.type === "shell" ? ">_" : x.type === "subagent" ? "◆" : "•", x.what || x.type,
          x.status === "running" || x.status === "pending" ? "running" : x.status === "completed" || x.status === "done" ? "done" : x.status || "", null,
          x.status === "running" || x.status === "pending" ? t.foreground : t.muted)))))
      // The session itself.
      .child(section("Session"))
      .child(card().px(10)
        .child(fact("Agent", s.agent === "codex" ? "Codex" : "Claude Code"))
        .child(fact("Runs on", this.on ? this.on : "This computer"))
        .child(fact("Folder", this.root ?? ""))
        .when(Boolean(this.branch), el => el.child(fact("Branch", this.branch)))
        .child(fact("Started", when(s.first)))
        .child(fact("Last turn", when(s.at)))
        .when(Boolean(s.model), el => el.child(fact("Model", s.model)))
        .child(fact("Session", id)));
    return v_flex().id("review-overview").flex_1().min_h(0).overflow_y_scrollbar().px(20).py(16).items_center().child(box);
  }

  // The plan prepared for the session: the plan files it wrote, read or was pointed at, newest first.
  planPage(t, cx) {
    const plans = this.plansOf(this.session?.[1]).reverse();
    if (!plans.length) return v_flex().flex_1().p(20).gap(6).text_size(12.5).text_color(t.dim)
      .child(div().text_color(t.foreground).text_size(14).child("No plan for this session yet"))
      .child(div().child("A plan it writes or reads shows here: a Markdown file under a plans/ folder, a superpowers spec, or plan mode's plan."));
    const path = plans.includes(this.planPick) ? this.planPick : plans[0];
    if (path !== this.planPath) this.loadPlan(path, cx);
    const name = p => p.split("/").pop();
    return v_flex().flex_1().min_h(0)
      .child(h_flex().min_h(40).flex_none().flex_wrap().px(12).py(4).gap(6).items_center().border_b(1).border_color(t.border)
        .children(plans.map((p, i) => this.button(`review-plan-${i}`, name(p), t, (_e, cx) => { this.planPick = p; cx.notify(); }, p === path, p)))
        .child(div().flex_1())
        .child(this.button("review-plan-source", "Source", t, (_e, cx) => this.planSource(!this.store.planSource, cx), this.store.planSource === true, "The plan's Markdown as it is written"))
        .child(this.button("review-plan-open", "Open in viewer", t, () => openFile(path, null, null), false, "Open the plan in a viewer tab")))
      .child(this.planText === null
        ? div().p(16).text_size(12.5).text_color(t.dim).child(this.planError ?? "Reading the plan…")
        : this.store.planSource && this.planState
        ? Editor.new(this.planState).font_family(settings()?.font_family ?? "JetBrains Mono").text_size(FONT).flex_1().min_h(0)
        // To read: the Markdown drawn, in a column of a comfortable width.
        : v_flex().id("review-plan-read").flex_1().min_h(0).overflow_y_scrollbar().px(24).py(18).items_center()
          .child(v_flex().w_full().max_w(860).gap(10).text_size(14)
            .children(this.planParts.map((part, i) => TextView.markdown(`review-plan-${this.planSeq}-${i}`, part).text_color(t.foreground).selectable(true)))));
  }

  // Source or the drawn plan; the source's editor is made when it is first asked for.
  planSource(on, cx) {
    this.store.planSource = on; this.save();
    if (on && !this.planState && this.planText !== null) this.planState = EditorState.new({ language: "markdown", readonly: true, value: this.planText, soft_wrap: true });
    cx.notify();
  }

  loadPlan(path, cx) {
    this.planPath = path; this.planState?.release(); this.planState = null; this.planError = null; this.planText = null; this.planParts = [];
    cx.spawn(async cx => {
      const text = await readTextFile(path, { on: this.on }).catch(() => null);
      if (this.planPath !== path) return;
      if (text === null) this.planError = "This plan file is gone";
      else {
        // The parts' ids change with each plan read, so that a TextView never shows the text of the one before.
        this.planText = text; this.planParts = mdParts(text); this.planSeq = (this.planSeq ?? 0) + 1;
        if (this.store.planSource) this.planState = EditorState.new({ language: "markdown", readonly: true, value: text, soft_wrap: true });
      }
      cx.notify();
    });
  }

  // ---- Summary ----

  // What the list shows, in a sentence.
  sentence() {
    const s = this.scope;
    if (!s) return this.loading ? "Reading the changes…" : "";
    if (s.mode === "session") {
      const turns = s.s.turns ?? [], n = turns.length, pick = s.pick !== null ? turns[s.pick] : null;
      if (pick) return `Turn ${s.pick + 1} of ${n}, ${span(pick.from, pick.at)}: ${pick.prompt || "(no prompt saved)"}`;
      const repos = this.multi ? new Set(this.files.map(f => f.repo ?? 0)).size : 1;
      return `What “${this.nameOf(s.s)}” did ${repos > 1 ? `in ${repos} repositories` : "here"} in ${n} turn${n === 1 ? "" : "s"}, ${span(s.s.first, s.s.at)}${s.s.cut ? ", with all else that changed (too many files to tell apart)" : ""}`;
    }
    if (s.mode === "local") return "What is not committed yet";
    if (s.mode === "last") return `The last ${s.n === 1 ? "commit" : `${s.n} commits`} and what is not committed yet`;
    if (s.mode === "commit") return `Commit ${s.tip.slice(0, 9)}${s.subject ? `: ${s.subject}` : ""}`;
    if (s.mode === "pr") return `${s.source} into ${s.target}: ${s.n} commit${s.n === 1 ? "" : "s"}${s.failed ? ` · as fetched before, now ${s.failed}` : ""}`;
    return `Everything on ${this.branch || "this branch"} since it left ${s.ref}`;
  }

  // The space's agent: working first, then one waiting for an answer, else the first.
  agentNow(t) {
    const list = agents().filter(a => a.space === this.space);
    const a = list.find(a => a.status === "working") ?? list.find(a => a.status === "blocked") ?? list[0];
    if (!a) return null;
    const what = { working: "working: this updates when it stops", blocked: "waits for your answer", done: "done", idle: "idle" }[a.status] ?? a.status;
    return { text: `${a.pane_name || a.title || "Agent"} · ${what}`, color: { working: t.working, blocked: t.blocked, done: t.done }[a.status] ?? t.dim };
  }

  // A sentence and the numbers: files, lines, kinds of change, tests, how many were viewed, notes to send.
  summary(t) {
    const s = this.files.length ? statsOf(this.files) : this.stats, agent = this.agentNow(t);
    const top = h_flex().gap(12).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(13.5).child(this.sentence()))
      .when(Boolean(agent), el => el.child(h_flex().flex_none().max_w(320).gap(6).items_center().text_size(12).text_color(t.dim)
        .child(div().w(7).h(7).flex_none().rounded(4).bg(agent.color)).child(div().min_w(0).truncate().child(agent.text))));
    const box = v_flex().flex_none().px(12).py(8).gap(5).border_b(1).border_color(t.border).child(top);
    if (!s || !s.files) return box;
    const dot = () => div().text_color(t.dim).child("·");
    const kinds = [[s.added, "new"], [s.changed, "changed"], [s.deleted, "deleted"], [s.renamed, "renamed"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(", ");
    const viewed = this.files.filter(f => f.viewed).length, share = viewed / s.files;
    const notes = this.notes.length;
    // Code that changed with no test file beside it is worth a look: in the warning colour.
    const tests = s.tests ? [`${s.tests} test file${s.tests === 1 ? "" : "s"} changed`, t.ansi2] : s.code ? ["no test changed", t.blocked] : null;
    const high = this.files.filter(f => f.risk?.level === 2).length, medium = this.files.filter(f => f.risk?.level === 1).length;
    return box.child(h_flex().flex_wrap().gap(8).items_center().text_size(12).text_color(t.muted)
      .child(div().text_color(t.foreground).font_medium().child(`${s.files} file${s.files === 1 ? "" : "s"}`))
      .when(s.add > 0, el => el.child(div().text_color(t.ansi2).child(`+${s.add}`))).when(s.del > 0, el => el.child(div().text_color(t.ansi1).child(`−${s.del}`)))
      .child(dot()).child(div().child(kinds))
      .when(Boolean(tests), el => el.child(dot()).child(div().text_color(tests[1]).child(tests[0])))
      .when(high + medium > 0, el => el.child(dot()).child(h_flex().gap(6)
        .when(high > 0, el => el.child(div().text_color(t.ansi1).child(`⚠ ${high} high risk`)))
        .when(medium > 0, el => el.child(div().text_color(t.blocked).child(`${medium} medium`)))))
      .when(!this.stream(), el => el.child(dot())
        .child(h_flex().gap(6).items_center()
          .child(div().w(64).h(5).flex_none().rounded(3).bg(t.border).child(div().h_full().w(Math.round(64 * share)).rounded(3).bg(t.ansi2)))
          .child(div().child(`${viewed} of ${s.files} viewed`))))
      .when(notes > 0, el => el.child(dot()).child(div().text_color(t.blocked).child(`${notes} note${notes === 1 ? "" : "s"} to send`))));
  }

  // ---- Menus ----

  // The header's session menu, the Changes toolbar's compare menu and the View menu: a copy of this mod at the pointer.
  openMenu(kind, cx) {
    const pref = this.pref(), o = this.opts(), mode = this.scope?.mode ?? pref.mode;
    const about = s => `${(s.turns ?? []).length} turn${(s.turns ?? []).length === 1 ? "" : "s"} · ${span(s.first, s.at)}`;
    let rows;
    if (kind === "session") {
      const current = this.sessionFor(""), picked = this.store.sess?.[this.root] ?? "";
      // Each agent of the space with the session it runs now; the default one (the newest) picks with an empty id.
      const byAt = Object.entries(this.sessions ?? {}).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0));
      const live = byAt.filter(([, s]) => { const a = this.agentOf(s); return a && a.space === this.space; });
      const others = byAt.filter(([id]) => !live.some(([l]) => l === id)).slice(0, 6);
      rows = [{ op: "#", label: live.length > 1 ? "This space's agents" : "This space's agent" },
        ...(live.length ? live.map(([id, s]) => id === current?.[0]
          ? { op: "sess:", label: this.nameOf(s), tip: `Its current session · ${about(s)}`, on: !picked || picked === id }
          : { op: `sess:${id}`, label: this.nameOf(s), tip: `Its current session · ${about(s)}`, on: picked === id })
          : [current ? { op: "sess:", label: this.nameOf(current[1]), tip: `Its current session · ${about(current[1])}`, on: !picked || picked === current[0] } : { op: "#", label: "No session saved here yet" }]),
        ...(others.length ? [{ op: "#", label: "Earlier sessions here" }, ...others.map(([id, s]) => ({ op: `sess:${id}`, label: this.nameOf(s), tip: about(s), on: picked === id }))] : []),
        { op: "-" }, { op: "here", label: "Back to the agent's folder", tip: "Review the repository this space's agent works in" }];
    } else if (kind === "compare") {
      const s = this.session?.[1], turns = s?.turns ?? [];
      rows = [...(s ? [{ op: "cmp:session", label: `${this.who()}'s edits`, tip: `Every turn of the session (${turns.length})`, on: mode === "session" && this.turnPick === null },
          ...turns.map((_, i) => turns.length - 1 - i).slice(0, 8).map(i => ({ op: `cmp:turn:${i}`, label: `Turn ${i + 1} · ${when(turns[i].at)}`,
            tip: turns[i].prompt || "(no prompt saved)", on: mode === "session" && this.turnPick === i })),
          { op: "-" }] : [{ op: "#", label: "No agent session here yet" }]),
        ...["local", "branch", "last", "commit", "pr"].map(m => ({ op: `cmp:${m}`, label: MODES[m], tip: MODE_TIPS[m], on: mode === m }))];
    } else if (kind === "branches") {
      rows = [...((this.branches ?? []).length ? this.branches.map(b => ({ op: `pr:${b.name}`, label: b.name, tip: `${b.at} · ${b.who} · ${b.subject}`, on: this.pr?.ref === `refs/remotes/${b.name}` }))
        : [{ op: "#", label: "No remote branches here yet" }]), { op: "-" }, { op: "pr-all", label: "Fetch all branches", tip: "When the one you look for is not in the list" }];
    } else rows = [{ op: "stream", label: "One scroll: every file", on: this.stream() }, { op: "single", label: "One file at a time", on: !this.stream() }, { op: "-" },
      { op: "risk", label: "Riskiest files first", on: this.store.riskSort === true }, { op: "-" },
      { op: "split", label: "Side by side", key: "S", on: o.split }, { op: "ws", label: "Ignore whitespace", key: "W", on: o.ignoreSpace },
      { op: "ctx", label: o.context > 1000 ? "Whole file: back to 3 lines" : `${o.context} lines around a change: more`, on: o.context > 3 }];
    const two = kind !== "view";
    const height = rows.reduce((n, r) => n + (r.op === "-" ? 9 : r.op === "#" ? 24 : two ? 42 : 27), 12);
    openOverlay({ mod: "review", kind: "popup", width: two ? 340 : 260, height, props: { menu: { kind, rows, from: this.id } } });
    cx.notify();
  }

  // The menu copy's view: a click asks the tab (answer) and closes the menu.
  menuView(t) {
    const { menu, overlay } = props(), scope = menu.kind !== "view" && menu.kind !== "file";
    const go = (op, cx) => {
      if (op.startsWith("copy:")) { cx.write_to_clipboard(op.slice(5)); closeOverlay(overlay); return; }
      setShared("review", { ...(shared("review") ?? {}), ask: { id: `${Date.now()}:${Math.random()}`, to: menu.from, op } });
      closeOverlay(overlay);
    };
    return v_flex().id("review-menu").size_full().p(5).gap(1).text_color(t.foreground).text_size(12.5)
      .children(menu.rows.map((r, i) => r.op === "-"
        ? h_flex().id(`menu-line-${i}`).h(8).flex_none().px(6).items_center().child(div().flex_1().h(1).bg(t.border))
        : r.op === "#"
        ? h_flex().id(`menu-head-${i}`).h(23).flex_none().px(8).items_end().pb(2).text_size(11).text_color(t.dim).child(r.label)
        : h_flex().id(`menu-${i}`).h(scope ? 41 : 26).flex_none().px(8).gap(8).rounded(5).items_center().cursor_pointer()
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => go(r.op, cx))
          .child(div().w(12).flex_none().text_color(t.accent).child(r.on ? "✓" : ""))
          .child(scope
            ? v_flex().flex_1().min_w(0).child(div().truncate().child(r.label)).child(div().truncate().text_size(11).text_color(t.dim).child(r.tip))
            : div().flex_1().min_w(0).truncate().child(r.label))
          .when(Boolean(r.key), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(r.key)))));
  }

  // What a menu of this tab asked for: once, and not an old request.
  answer(cx) {
    const ask = shared("review")?.ask;
    if (!ask || ask.to !== this.id || ask.id === this.answered) return;
    this.answered = ask.id;
    if (Date.now() - parseInt(ask.id, 10) > 10000) return;
    const pref = this.pref();
    // The session: "" is the agent's current one. Compare: Claude's edits, one turn, or one of git's.
    if (ask.op.startsWith("sess:")) this.pickSession(ask.op.slice(5), cx);
    else if (ask.op === "cmp:session") this.compareSession(cx);
    else if (ask.op.startsWith("cmp:turn:")) this.compareTurn(Number(ask.op.slice(9)), cx);
    else if (ask.op.startsWith("cmp:")) { const m = ask.op.slice(4); if (m !== pref.mode) this.setBase(m, pref.args?.[m] ?? "", cx); }
    // Another branch into the same target.
    else if (ask.op.startsWith("pr:")) { const [first, second] = (pref.arg ?? "").split(/\.{2,3}/); this.setBase("pr", second === undefined ? ask.op.slice(3) : `${first}...${ask.op.slice(3)}`, cx); }
    else if (ask.op === "pr-all") this.fetchAll(cx);
    else if (ask.op === "here") this.target(this.here(this.space), cx);
    else if (ask.op === "split") this.toggleSplit(cx);
    else if (ask.op === "ws") this.toggleSpace(cx);
    else if (ask.op === "ctx") this.moreContext(cx);
    else if (ask.op === "risk") {
      this.store.riskSort = !this.store.riskSort; this.save();
      this.files.sort(this.store.riskSort ? riskFirst : (a, b) => (a.repo ?? 0) - (b.repo ?? 0) || byFolder(a, b));
      this.group();
    }
    else if (ask.op === "stream" || ask.op === "single") {
      this.store.stream = ask.op === "stream"; this.save(); this.streamVer++;
      if (!this.stream()) { const f = this.current ?? this.rows.find(r => r.file)?.file; if (f) this.load(f, cx); }
      else if (this.current) this.jumpTo(this.current.path, cx);
    }
    else if (ask.op.startsWith("file-")) {
      const at = ask.op.indexOf(":"), verb = ask.op.slice(5, at), path = ask.op.slice(at + 1), file = this.files.find(x => x.path === path);
      if (!file) return;
      if (verb === "viewed") this.toggleViewed(file, cx);
      else if (verb === "open") openFile(this.absOfPath(file.path), null, null);
      else if (verb === "fold") { this.folded.set(file.path, !this.isOpen(file)); this.streamVer++; }
    }
  }

  async close() { for (const s of [this.filter, ...Object.values(this.baseInputs ?? {}), this.noteInput, this.planState]) s?.release(); }
}

guard(Review);
