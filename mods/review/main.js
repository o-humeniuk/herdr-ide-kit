// The Review tab: every file a branch changed against its base, the diff of each, and review notes that go to the
// agent's prompt in one block. Ctrl+Shift+D (or the palette) opens it as a tiny dialog that only finds or makes the
// space's Review tab and points it at the agent's folder, then closes.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, readTextFile, home, theme, settings, props, closeOverlay, focused, panes, spaces, agents, run, shared, setShared, checking, window } from "herdr";
import { agentPane, sendToAgent, reference, openFile, paneName, navGo } from "./open.js";
import { ROW, CHAR, FONT, CONTEXTS, diffArgs, build, addedFile, newLine, palette, row } from "./diff.js";
import { notesKey, loadNotes, updateNotes, noteChanged, newId, notesBlock, quoteOf, followNotes } from "./notes.js";

// Reads that write nothing under .git and start no fsmonitor daemon.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const LIST = 340, FILE_ROW = 24, EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MODES = { branch: "Branch", last: "Last commits", commit: "Commit", local: "Uncommitted", turn: "Last turn" };
// What the base box takes in each mode; empty means the default in brackets.
const MODE_TIPS = { branch: "Everything since the branch left its base: type a branch, or leave it empty",
  last: "The last commits and the uncommitted changes: type how many", commit: "One commit: type its hash or name",
  local: "Only what is not committed yet, new files included",
  turn: "What the agent's last turn changed, commands included (saved by the kit's Claude Code hook)" };
// What an empty base field means, shown in it.
const EMPTY = { branch: "empty: origin/HEAD", last: "how many? empty: 1", commit: "empty: HEAD", local: "", turn: "" };
const STATUS = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "type changed", "?": "new, not in git" };
const zero = sha => /^0+$/.test(sha ?? "");
const clock = ms => new Date(ms).toTimeString().slice(0, 5);

// The home folder of a machine (this computer's, or a space's machine through herdr-core), found once.
const HOMES = new Map();
async function homeOf(on) {
  if (!on) return home().replace(/\\/g, "/");
  if (HOMES.has(on)) return HOMES.get(on);
  const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 15000 }).catch(() => null);
  const found = r && r.code === 0 && r.stdout ? r.stdout.replace(/\\/g, "/") : null;
  if (found) HOMES.set(on, found);
  return found;
}

// The last finished turn the kit's hook (herdr-turn.py) saved for a repository: { before, after, from, at }, or null.
// Whose turn the saved one is: the hook keeps one per repository, so with two agents in a checkout it is the one that
// ended last. Named by the agent's space and tab, while it is open.
function turnOf(terminal) {
  const a = terminal ? agents().find(a => a.address === terminal || a.address.endsWith(`/${terminal}`)) : null;
  // The tab only when it has a name of its own: Herdr numbers unnamed tabs, and "kit-test / 1" says nothing.
  const tab = a?.tab_name && !/^\d+$/.test(a.tab_name) ? ` / ${a.tab_name}` : "";
  return a ? `the last turn of the agent in ${a.space_name}${tab}` : "the last turn";
}

async function lastTurn(root, on) {
  const where = await homeOf(on);
  if (!where) return null;
  try {
    const all = JSON.parse(await readTextFile(`${where}/.claude/run/herdr-recent/turns.json`, { on }) ?? "{}");
    const key = Object.keys(all).find(k => k.toLowerCase() === root.replace(/\\/g, "/").toLowerCase());
    return key ? all[key]?.last ?? null : null;
  } catch { return null; }
}

// The new (untracked) files in `git status --porcelain=v1 -z` output: "?? path". A rename or copy carries its old
// path as one more field. git status is about twice as fast as `ls-files --others` in a large repository.
const untrackedIn = out => {
  const found = [], parts = String(out ?? "").split("\0");
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (rec.startsWith("?? ")) found.push(rec.slice(3));
    else if (/^[RC]|^.[RC]/.test(rec)) i++;
  }
  return found;
};

export default class Review extends View {
  init(_props, cx) {
    // Opened as a dialog: find or make the space's Review tab, then close.
    if (props()?.overlay) { this.launcher = true; if (!checking()) this.launch(); closeOverlay(props().overlay); return; }
    this.handle = cx.focus_handle();
    try { this.store = JSON.parse(localStorage.getItem("state") || "{}"); } catch { this.store = {}; }
    this.store.base ??= {}; this.store.viewed ??= {};
    this.where = null; this.seen = 0; this.root = null; this.branch = ""; this.on = null; this.label = ""; this.range = null;
    this.files = []; this.rows = []; this.error = null; this.loading = false; this.say = "";
    this.current = null; this.view = null; this.diffNote = ""; this.sel = null; this.shift = false;
    this.notes = []; this.notesAt = 0; this.editing = null; this.noting = false; this.typing = false;
    this.listScroll = VirtualListScrollHandle.new(); this.diffScroll = VirtualListScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Filter paths" });
    this.filter.on("change", (_e, cx) => { this.group(); cx.notify(); });
    // One field per mode, so that each can say what it takes: a field's placeholder is fixed when it is made.
    this.baseInputs = {};
    for (const m of Object.keys(MODES)) {
      const input = this.baseInputs[m] = InputState.new({ placeholder: EMPTY[m] });
      input.on("submit", (_e, cx) => this.setBase(m, input.value().trim(), cx));
    }
    this.noteInput = InputState.new({ placeholder: "Note for Claude, Enter saves" });
    this.noteInput.on("submit", (_e, cx) => this.saveNote(cx));
    for (const input of [this.filter, ...Object.values(this.baseInputs), this.noteInput]) {
      input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
      input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    }
    if (checking()) return;
    this.handle.focus();
    // The space this tab belongs to, given by the launcher: a copy cannot see its own pane, and it reloads.
    const want = shared("review")?.want;
    this.space = props()?.space ?? focused()?.space ?? null;
    this.target(want && want.space === this.space ? want : this.here(this.space), cx);
    cx.timer.every(15000, cx => { if (window()?.active !== false && this.shown()) this.refresh(cx); });
    // Read again at once when the tab comes into view (its tab to the front, or the window back), and when an agent
    // of this space stops working: what it changed shows without waiting for the 15 seconds.
    let seen = this.shown() && window()?.active !== false, working = new Set();
    cx.timer.every(1000, cx => {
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
  pref() { return (this.root && this.override?.root === this.root && this.override) || (this.root && this.store.base[this.root]) || { mode: "branch", arg: "" }; }
  mode() { return this.pref().mode; }
  key() { return this.root ? notesKey(this.root, this.branch) : null; }
  git(args, timeout = 30000) {
    return exec("git", [...READ, ...args], { cwd: this.root ?? this.where?.cwd, on: this.on, timeout })
      .catch(e => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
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
    this.override = null;
    this.wantPath = where?.path ?? null; // and a file of it to open
    this.current = null; this.view = null; this.sel = null; this.files = []; this.rows = []; this.listed = null;
    this.refresh(cx);
  }

  setBase(mode, arg, cx) {
    if (!this.root) return;
    // What was typed is kept for each mode: a branch typed in Branch is there again after a look at Uncommitted.
    const was = this.pref(), stored = this.store.base[this.root];
    this.override = null;
    const args = { ...(stored?.args ?? {}), ...(stored ? { [stored.mode]: stored.arg } : {}), ...(was !== stored ? { [was.mode]: was.arg } : {}), [mode]: arg };
    this.store.base[this.root] = { mode, arg, args };
    this.save();
    this.baseInputs[mode].set_value(arg);
    this.refresh(cx);
    cx.notify();
  }

  // The changed files against the base: committed on the branch, staged, unstaged and untracked.
  refresh(cx) {
    if (!this.where?.cwd) { this.error = "No folder: open a terminal in a repository first"; return; }
    // Asked for while a read runs (a new base, another folder): read again when it ends.
    if (this.loading) { this.again = true; return; }
    this.loading = true; this.again = false;
    cx.spawn(async cx => {
      try {
        const top = await exec("git", [...READ, "rev-parse", "--show-toplevel"], { cwd: this.where.cwd, on: this.on, timeout: 20000 })
          .catch(e => ({ code: -1, stderr: String(e) }));
        if (top.code !== 0) { this.root = null; this.files = []; this.group(); this.error = `Not a git repository: ${this.where.cwd}`; return; }
        const root = top.stdout.trim();
        // Another repository: what was listed last no longer counts (`seen` is the request taken, not this).
        if (root !== this.root) { this.root = root; this.baseInputs[this.mode()].set_value(this.pref().arg); this.listed = null; }
        if (this.wantBase) {
          const { mode: m, arg: a } = this.wantBase, was = this.store.base[root];
          this.override = { root, mode: m, arg: a, args: { ...(was?.args ?? {}), ...(was ? { [was.mode]: was.arg } : {}), [m]: a } };
          this.baseInputs[m].set_value(a); this.wantBase = null;
        }
        const { mode, arg } = this.pref();
        // What the list depends on, read at once (the timer refreshes every 15 seconds): the branch, HEAD, the base
        // ref's commit, git status, and the line counts against the base found last time, which holds while HEAD and
        // the base ref stay where they were. When none of it moved, the list stands and only the diff on show is read
        // again. The base branch's name is the one found last time for this base.
        const ref = mode === "commit" ? arg || "HEAD" : mode === "branch" ? (arg || (this.refFor === root ? this.refName : null)) : null;
        const last = this.listed?.root === root ? this.listed : null;
        const turn = mode === "turn" ? await lastTurn(root, this.on) : null;
        const [branchRun, headRun, refRun, status, counts] = await Promise.all([
          this.git(["branch", "--show-current"]), this.git(["rev-parse", "HEAD"]),
          ref ? this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) : null,
          this.git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], 60000),
          last ? this.git(["diff", "-z", "--numstat", "-M", ...last.range], 60000) : null]);
        const branch = branchRun.stdout?.trim() ?? "", head = headRun.stdout?.trim().slice(0, 9) ?? "";
        this.branch = branch || (head ? `detached at ${head}` : "");
        const known = mode === "last" || mode === "local" || mode === "turn" || ref !== null;
        const seen = known && status.code === 0 ? [mode, arg, ref, refRun?.stdout, branchRun.stdout, headRun.stdout, status.stdout, turn?.after].join("\n") : null;
        if (seen && last && seen === last.seen && counts?.code === 0 && counts.stdout === last.counts && !this.error) {
          if (this.current) this.load(this.current, cx, { keep: true });
          return;
        }
        let base = null, tip = null, label = "";
        const verify = async ref => { const r = await this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]); return r.code === 0 ? r.stdout.trim() : null; };
        if (mode === "turn") {
          // Two trees the hook saved: the work tree when the person's last prompt went in, and when the turn ended.
          if (!turn) throw new Error("No turn saved for this repository yet: the kit's Claude Code hook saves one when an agent's turn ends here");
          const ok = await this.git(["cat-file", "-e", `${turn.before}^{tree}`]), ok2 = await this.git(["cat-file", "-e", `${turn.after}^{tree}`]);
          if (ok.code !== 0 || ok2.code !== 0) throw new Error("The saved turn is gone from git (cleaned up): it shows again after the next turn");
          base = turn.before; tip = turn.after;
          label = `${turnOf(turn.terminal)}, ${clock(turn.from)}–${clock(turn.at)}`;
        } else if (mode === "local") {
          // The work tree against HEAD (nothing committed yet: against nothing).
          base = await verify("HEAD") ?? EMPTY_TREE;
          label = "uncommitted changes";
        } else if (mode === "last") {
          const n = Math.max(1, parseInt(arg, 10) || 1);
          base = await verify(`HEAD~${n}`) ?? EMPTY_TREE;
          label = `the last ${n} commit${n > 1 ? "s" : ""} and uncommitted changes`;
        } else if (mode === "commit") {
          const ref = arg || "HEAD";
          tip = await verify(ref);
          if (!tip) throw new Error(`No commit ${ref}`);
          base = await verify(`${tip}^`) ?? EMPTY_TREE;
          label = `commit ${tip.slice(0, 9)}`;
        } else {
          let ref = arg;
          if (!ref) {
            const sym = await this.git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
            ref = sym.code === 0 ? sym.stdout.trim() : "";
            for (const name of ["origin/main", "origin/master", "origin/develop", "main", "master", "develop"]) {
              if (ref) break;
              if (await verify(name)) ref = name;
            }
            this.refFor = root; this.refName = ref;
          }
          if (!ref || !(await verify(ref))) throw new Error(ref ? `No branch ${ref}: type another base and press Enter` : "No default branch found: type a base and press Enter");
          const mb = await this.git(["merge-base", "HEAD", ref]);
          if (mb.code !== 0) throw new Error(`${ref} and HEAD have no commit in common`);
          base = mb.stdout.trim();
          label = `changes against ${ref} (merge base ${base.slice(0, 9)})`;
        }
        const range = tip ? [base, tip] : [base];
        // New files come from the git status read above: no second walk of the work tree.
        const [raw, num] = await Promise.all([
          this.git(["diff", "-z", "--raw", "--no-abbrev", "-M", ...range], 60000), this.git(["diff", "-z", "--numstat", "-M", ...range], 60000)]);
        const others = tip || status.code !== 0 ? null : untrackedIn(status.stdout);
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
          files.push({ path, old, status, sig: status === "D" ? "D" : f[3], ...(stats[path] ?? { add: 0, del: 0 }) });
        }
        if (others) {
          for (const path of others) files.push({ path, old: null, status: "?", sig: "0", add: 0, del: 0, fresh: true });
        }
        files.sort((a, b) => a.path.localeCompare(b.path));
        await this.checkViewed(files);
        this.files = files; this.range = range; this.base = base; this.label = label; this.error = null;
        this.listed = seen && num.code === 0 ? { root, range, seen, counts: num.stdout } : null;
        this.group();
        // The diff on show follows the file; a file that is gone from the list closes.
        const still = this.current && files.find(f => f.path === this.current.path);
        if (still) { this.current = still; this.load(still, cx, { keep: true }); }
        else if (this.current) { this.current = null; this.view = null; }
        if (this.wantPath) { const want = files.find(f => f.path === this.wantPath); this.wantPath = null; if (want) this.load(want, cx); }
        if (this.notesAt === 0 || this.notesFor !== this.key()) await this.reloadNotes();
        if (this.notes.length) await this.followLines();
      } catch (e) { this.error = String(e?.message ?? e); this.files = []; this.group(); }
      finally { this.loading = false; if (this.again) this.refresh(cx); cx.notify(); }
    });
  }

  // A viewed file stays viewed only while its content is the one that was looked at.
  async sigs(files) {
    const worktree = files.filter(f => f.status !== "D" && (zero(f.sig) || f.fresh)), out = {};
    for (let i = 0; i < worktree.length; i += 200) {
      const chunk = worktree.slice(i, i + 200), r = await this.git(["hash-object", "--", ...chunk.map(f => f.path)]);
      const lines = r.code === 0 ? r.stdout.trim().split(/\r?\n/) : [];
      chunk.forEach((f, k) => { out[f.path] = lines[k] ?? null; });
    }
    for (const f of files) if (!(f.path in out)) out[f.path] = f.sig;
    return out;
  }

  async checkViewed(files) {
    const key = this.key(), viewed = this.store.viewed[key];
    if (!viewed) return;
    const marked = files.filter(f => viewed[f.path]), now = await this.sigs(marked);
    for (const path of Object.keys(viewed)) if (!files.some(f => f.path === path) || viewed[path] !== now[path]) delete viewed[path];
    for (const f of files) f.viewed = Boolean(viewed[f.path]);
    this.save();
  }

  toggleViewed(file, cx) {
    if (!file) return;
    const key = this.key();
    cx.spawn(async cx => {
      const viewed = (this.store.viewed[key] ??= {});
      if (file.viewed) delete viewed[file.path];
      else viewed[file.path] = (await this.sigs([file]))[file.path];
      file.viewed = !file.viewed;
      this.save(); cx.notify();
    });
  }

  // The list: a heading per folder, then its files, filtered by path.
  group() {
    const q = (this.filter?.value() ?? "").trim().toLowerCase(), rows = [];
    let dir = null;
    for (const f of this.files) {
      if (q && !f.path.toLowerCase().includes(q)) continue;
      const cut = f.path.lastIndexOf("/"), d = cut < 0 ? "" : f.path.slice(0, cut);
      if (d !== dir) { rows.push({ dir: d }); dir = d; }
      rows.push({ file: f, name: f.path.slice(cut + 1) });
    }
    this.rows = rows;
  }

  opts() {
    return { split: this.store.split === true, ignoreSpace: this.store.ws === true, context: CONTEXTS[this.store.ctx ?? 0] ?? 3 };
  }

  // Loads a file's diff. `keep`: a refresh, so the place in it stays; `first`/`last`: show that change once loaded.
  load(file, cx, { keep = false, first = false, last = false } = {}) {
    if (!keep) { this.sel = null; this.view = null; }
    const before = this.diffNote;
    this.current = file; this.diffNote = "Loading…";
    const range = this.range, root = this.root, on = this.on, o = this.opts();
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
          const paths = file.old ? [file.old, file.path] : [file.path];
          const r = await this.git([...diffArgs(o), "-M", ...range, "--", ...paths], 60000);
          if (r.code === 0 && same(r.stdout)) { this.diffNote = before; return; }
          const lines = r.code === 0 ? r.stdout.replace(/\r\n/g, "\n").split("\n") : null, at = lines ? lines.findIndex(l => l.startsWith("@@")) : -1;
          if (!lines) note = r.stderr || "git could not compare this file";
          else if (at < 0) note = file.binary ? "A binary file changed" : o.ignoreSpace ? "Only whitespace changed" : file.old ? `Renamed from ${file.old}, content unchanged` : "No text changes";
          else { const all = lines.slice(at); if (all[all.length - 1] === "") all.pop(); view = await build(all, file.path, pause); }
        }
      } catch (e) { note = String(e?.message ?? e); }
      if (this.current !== file) return;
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

  diffRows() { return this.view ? (this.opts().split ? this.view.split : this.view.unified) : []; }
  hunks() { return this.view ? (this.opts().split ? this.view.hunks.split : this.view.hunks.unified) : []; }

  pick(path, cx) {
    const file = this.files.find(f => f.path === path);
    if (file) { this.load(file, cx); this.handle.focus(); }
  }

  // F7 / Shift+F7: the next or previous change, on into the next or previous file. Steps on from the change gone to
  // last while the diff has not been scrolled since: near the end the scroll cannot move, so the offset alone repeats.
  step(dir, cx) {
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
    cx.notify();
  }

  moveSel(dir, extend, cx) {
    const rows = this.diffRows();
    if (!rows.length) return;
    const at = Math.max(0, Math.min(rows.length - 1, (this.sel?.b ?? -1) + dir));
    this.sel = extend && this.sel ? { a: this.sel.a, b: at } : { a: at, b: at };
    this.diffScroll.scroll_to_item(at);
    cx.notify();
  }

  // ---- Notes ----

  // The notes' lines found again in the files as they are now (an agent's edits move them), and saved when they moved.
  async followLines() {
    const key = this.key(), root = this.root, on = this.on;
    if (!key || !this.notes.length) return;
    const { notes, changed } = await followNotes(this.notes, path => readTextFile(`${root}/${path}`, { on }));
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

  startNote(cx, note = null) {
    if (note) { this.editing = note.id; this.noteInput.set_value(note.text); }
    else {
      if (!this.current || !this.selectedLines()) { this.note("Select lines in the diff first: click a line, Shift+click the last", cx); return; }
      this.editing = null; this.noteInput.set_value("");
    }
    this.noting = true; this.noteInput.focus(); cx.notify();
  }

  stopNote(cx) { this.noting = false; this.editing = null; this.handle.focus(); cx.notify(); }

  saveNote(cx) {
    const text = this.noteInput.value().trim(), key = this.key();
    if (!key) return;
    const editing = this.editing, lines = editing ? null : this.selectedLines(), path = this.current?.path;
    if (!text) { this.stopNote(cx); return; }
    if (!editing && (!lines || !path)) return;
    this.stopNote(cx);
    const root = this.root, on = this.on;
    cx.spawn(async cx => {
      const quote = editing ? undefined : quoteOf(await readTextFile(`${root}/${path}`, { on }).catch(() => null), lines.from, lines.to);
      try {
        this.notes = await updateNotes(key, list => editing
          ? list.map(n => n.id === editing ? { ...n, text } : n)
          : [...list, { id: newId(), path, from: lines.from, to: lines.to, text, at: Date.now(), quote }]);
        this.notesAt = noteChanged();
        this.note(editing ? "Note changed" : `Note added on ${path.split("/").pop()}:${lines.from}${lines.to > lines.from ? `-${lines.to}` : ""}`, cx);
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
    if (!file) { openFile(`${this.root}/${n.path}`, null, n.from); return; }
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
    const notes = this.notes, root = this.root, key = this.key(), branch = this.branch, label = this.label.replace(/ \(merge base.*$/, "");
    const block = cwd => notesBlock(notes.map(n => ({ ...n, path: reference(`${root}/${n.path}`, cwd) })), branch, label);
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
    openFile(`${this.root}/${this.current.path}`, null, lines?.from ?? null);
  }

  // ---- Keys and drawing ----

  key_(e, cx) {
    const k = (e.key ?? "").toLowerCase(), m = e.modifiers ?? {}, ctrl = m.control || m.platform;
    if (this.typing) { if (k === "escape") { if (this.noting) this.stopNote(cx); else this.handle.focus(); cx.stop_propagation(); } return; }
    if (k === "f7") this.step(m.shift ? -1 : 1, cx);
    else if (k === "down" || k === "up") this.moveSel(k === "down" ? 1 : -1, m.shift, cx);
    else if (k === "n" && !ctrl) this.startNote(cx);
    else if (k === "v" && !ctrl) this.toggleViewed(this.current, cx);
    else if (k === "s" && !ctrl) this.toggleSplit(cx);
    else if (k === "w" && !ctrl) this.toggleSpace(cx);
    else if ((k === "enter" || k === "f4") && !ctrl) this.openInViewer();
    else if (k === "e" && ctrl && !m.shift && !m.alt) run("mod.open", { name: "recent-files" });
    else if ((k === "left" || k === "right") && ctrl && m.alt) { if (!navGo(k === "left" ? -1 : 1)) this.note(k === "left" ? "No place to go back to" : "No place to go forward to", cx); }
    else if (k === "escape" && this.sel) { this.sel = null; cx.notify(); }
    else if (k === "f5" || (k === "r" && ctrl)) this.refresh(cx);
    else return;
    cx.stop_propagation();
  }

  toggleSplit(cx) {
    // The selection stands for lines of the old layout: start again.
    this.store.split = !this.store.split; this.save(); this.sel = null; cx.notify();
  }
  toggleSpace(cx) { this.store.ws = !this.store.ws; this.save(); if (this.current) this.load(this.current, cx, { keep: true }); cx.notify(); }
  moreContext(cx) {
    this.store.ctx = ((this.store.ctx ?? 0) + 1) % CONTEXTS.length; this.save();
    if (this.current) this.load(this.current, cx, { keep: true });
    cx.notify();
  }

  // The title is the button's tooltip: what it does and its key.
  button(id, label, t, onClick, on = false, title = null) {
    return h_flex().id(id).px(8).h(24).flex_none().rounded(6).cursor_pointer().text_size(12).text_color(on ? t.foreground : t.muted)
      .items_center().when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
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
      .when(f.add > 0, el => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
      .when(f.del > 0, el => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
  }

  listPanel(t) {
    const rows = this.rows, shownFiles = rows.filter(r => r.file).length;
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    return v_flex().w(LIST).flex_none().min_h(0).border_r(1).border_color(t.border)
      .child(h_flex().h(34).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(Input.new(this.filter).flex_1().h(24).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(h_flex().h(24).flex_none().px(10).gap(8).items_center().text_size(11.5).text_color(t.dim)
        .child(div().flex_1().child(`${shownFiles} of ${this.files.length} files · ${this.files.filter(f => f.viewed).length} viewed`))
        .child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`)))
      // What the files are compared with: here and not in the header, where a narrow window cut it off first.
      .when(Boolean(this.label), el => el.child(div().h(20).flex_none().px(10).truncate().text_size(11.5).text_color(t.dim)
        .tooltip(`Showing ${this.label}`).child(this.label)))
      .child(div().flex_1().min_h(0).relative().px(4)
        .child(rows.length
          ? v_virtual_list("review-files", rows.length, FILE_ROW, i => rows[i].file ? `f:${rows[i].file.path}` : `d:${rows[i].dir}`,
              range => rows.slice(range.start, range.end).map(r => this.fileRow(r, t, r.file && r.file === this.current)))
              .track_scroll(this.listScroll).size_full()
              .on_item_click((key, cx) => { if (key.startsWith("f:")) this.pick(key.slice(2), cx); })
          : div().p(10).text_size(12.5).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? (this.loading ? "Reading the changes…" : this.root ? (this.label === "uncommitted changes" ? "No uncommitted changes" : `No changes${this.label ? ` · ${this.label}` : ""}`) : "No repository")))
        .child(Scrollbar.vertical("review-files").viewport_from_layout().absolute().inset_0()))
      .child(this.notesPanel(t));
  }

  notesPanel(t) {
    const notes = [...this.notes].sort((a, b) => a.path.localeCompare(b.path) || a.from - b.from);
    return v_flex().flex_none().max_h(260).border_t(1).border_color(t.border)
      .child(h_flex().h(32).flex_none().px(10).gap(6).items_center()
        .child(div().flex_1().font_semibold().text_size(12.5).child(`Notes (${notes.length})`))
        .child(this.button("review-note-add", "Add note", t, (_e, cx) => this.startNote(cx), false, "A note on the selected lines (N)"))
        .child(!notes.length && this.sentCount ? this.button("review-restore", "Restore sent notes", t, (_e, cx) => this.restoreSent(cx), false, "Bring back the notes sent last")
          : this.button("review-send", "Send review", t, (_e, cx) => this.sendReview(cx), notes.length > 0, "Put the notes into the agent's prompt, without sending it")))
      .when(notes.length > 0, el => el.child(v_flex().id("review-notes").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6)
        .children(notes.map(n => v_flex().flex_none().px(6).py(4).rounded(5).hover(s => s.bg(t.hover))
          .child(h_flex().gap(4).items_center()
            // The file's name and line first, then its folder, dim, which is what gets cut in a narrow list.
            .child(h_flex().id(`review-go-${n.id}`).flex_1().min_w(0).gap(6).items_baseline().text_size(11.5).cursor_pointer()
              .on_click((_e, cx) => this.goNote(n, cx))
              .child(div().flex_none().text_color(n.lost ? t.blocked : t.accent).child(`${n.path.split("/").pop()}:${n.from}${n.to > n.from ? `-${n.to}` : ""}`))
              .when(Boolean(n.lost), el => el.child(div().flex_none().text_size(10.5).text_color(t.blocked).child("lines changed")))
              .when(n.path.includes("/"), el => el.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim)
                .child(n.path.slice(0, n.path.lastIndexOf("/"))))))
            .child(this.button(`review-edit-${n.id}`, "Edit", t, (_e, cx) => this.startNote(cx, n), false, "Edit this note"))
            .child(this.button(`review-del-${n.id}`, "✕", t, (_e, cx) => this.removeNote(n.id, cx), false, "Delete this note")))
          .child(div().text_size(12).text_color(t.foreground).child(n.text))))))
      .when(!notes.length, el => el.child(div().px(10).pb(8).text_size(11.5).text_color(t.dim)
        .child("Click a line in the diff, Shift+click the last, then N to write a note.")));
  }

  diffPanel(t, dark) {
    const f = this.current, o = this.opts(), rows = this.diffRows(), colors = palette(t, dark);
    const lines = this.selectedLines(), lo = this.sel ? Math.min(this.sel.a, this.sel.b) : -1, hi = this.sel ? Math.max(this.sel.a, this.sel.b) : -1;
    const noted = f ? this.notes.filter(n => n.path === f.path) : [];
    const isNoted = r => { const s = r.right ?? r; return s.n != null && s.kind !== "@" && noted.some(n => s.n >= n.from && s.n <= n.to); };
    const digits = this.view?.digits ?? 3, gw = Math.ceil(digits * CHAR) + 10;
    const minW = o.split ? 300 : Math.max(300, (this.view?.wide ?? 0) * CHAR + gw * 2 + 40);
    // In a narrow window the buttons go to a second line rather than squeezing the file's name away.
    const header = h_flex().min_h(36).flex_none().flex_wrap().px(10).py(4).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(160).truncate().text_size(12.5).child(f ? (f.old ? `${f.old} → ${f.path}` : f.path) : "Select a file"))
      .when(Boolean(f), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(STATUS[f.status] ?? f.status)))
      .when(Boolean(lines), el => el.child(div().flex_none().text_size(11.5).text_color(t.accent).child(`line${lines.to > lines.from ? `s ${lines.from}-${lines.to}` : ` ${lines.from}`}`)))
      .child(this.button("review-split", o.split ? "Side by side" : "Unified", t, (_e, cx) => this.toggleSplit(cx), false, "Side by side or unified (S)"))
      .child(this.button("review-ws", "Ignore whitespace", t, (_e, cx) => this.toggleSpace(cx), o.ignoreSpace, "Ignore changes in whitespace (W)"))
      .child(this.button("review-ctx", o.context > 1000 ? "Whole file" : `Context ${o.context}`, t, (_e, cx) => this.moreContext(cx), o.context > 3, "Lines shown around a change: more, then the whole file"))
      .child(this.button("review-prev", "↑", t, (_e, cx) => this.step(-1, cx), false, "Previous change (Shift+F7)"))
      .child(this.button("review-next", "↓", t, (_e, cx) => this.step(1, cx), false, "Next change (F7)"))
      .child(this.button("review-viewed", f?.viewed ? "Viewed ✓" : "Viewed", t, (_e, cx) => this.toggleViewed(this.current, cx), Boolean(f?.viewed), "Mark the file as looked at, until it changes again (V)"))
      .child(this.button("review-open", "Open", t, () => this.openInViewer(), false, "Open the file in the viewer (Enter or F4)"));
    const noteBar = h_flex().h(38).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(12).text_color(t.dim).child(this.editing ? "Edit note" : lines ? `Note on ${f?.path.split("/").pop()}:${lines.from}${lines.to > lines.from ? `-${lines.to}` : ""}` : "Note"))
      .child(Input.new(this.noteInput).flex_1().h(26).px(8).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(this.button("review-note-save", "Save", t, (_e, cx) => this.saveNote(cx), true))
      .child(this.button("review-note-cancel", "Cancel", t, (_e, cx) => this.stopNote(cx)));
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
    return v_flex().flex_1().min_w(0).min_h(0).child(header).when(this.noting, el => el.child(noteBar)).child(body);
  }

  render(cx) {
    if (this.launcher) return div();
    // Ctrl+Shift+D again in this tab's space, maybe from another folder: follow it.
    const want = shared("review")?.want;
    if (want && want.at > this.seen && want.space === this.space) this.target(want, cx);
    if (this.root && noteChanged() > this.notesAt) { this.notesAt = noteChanged(); cx.spawn(async cx => { await this.reloadNotes(); cx.notify(); }); }
    const t = theme(), dark = settings()?.dark !== false, pref = this.pref();
    const repo = this.root ? this.root.split("/").pop() : "";
    return v_flex().id("review").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.key_(e, cx))
      .on_modifiers_changed((e, _cx) => { this.shift = Boolean(e.modifiers?.shift); })
      .child(h_flex().min_h(40).flex_none().flex_wrap().px(12).py(4).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().flex_none().child(repo ? `Review · ${repo}` : "Review"))
        .when(Boolean(this.branch), el => el.child(div().flex_none().text_size(12).text_color(t.accent).child(this.branch)))
        .child(div().flex_none().text_size(12).text_color(t.dim).child("show"))
        .children(Object.entries(MODES).map(([m, label]) => this.button(`review-mode-${m}`, label, t, (_e, cx) => {
          if (m !== pref.mode) this.setBase(m, pref.args?.[m] ?? "", cx);
        }, pref.mode === m, MODE_TIPS[m])))
        .when(pref.mode !== "local" && pref.mode !== "turn", el => el.child(Input.new(this.baseInputs[pref.mode]).w(150).flex_none().h(24).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
        .child(div().flex_1())
        .when(Boolean(this.say), el => el.child(div().flex_none().max_w(380).truncate().text_size(12).text_color(t.accent).child(this.say)))
        .child(this.button("review-refresh", this.loading ? "Reading…" : "Refresh", t, (_e, cx) => this.refresh(cx), false, "Read the changes again (F5)"))
        .child(this.button("review-here", "Agent's folder", t, (_e, cx) => this.target(this.here(this.space), cx), false, "Review the folder of this space's agent")))
      .when(Boolean(this.error && this.files.length === 0 && this.root), el => el.child(div().px(12).py(6).text_size(12).text_color(t.ansi1).border_b(1).border_color(t.border).child(this.error)))
      .child(h_flex().flex_1().min_h(0).items_stretch().child(this.listPanel(t)).child(this.diffPanel(t, dark)));
  }

  async close() { for (const s of [this.filter, ...Object.values(this.baseInputs ?? {}), this.noteInput]) s?.release(); }
}
