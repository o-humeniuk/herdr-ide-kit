// The History tab: a repository's commits, newest first, as TortoiseGit's Show Log or IntelliJ's Git log, read only.
// One tab per space. A commit opens in Review's Commit mode (its diff, notes, Back and Forward); its hash can be copied
// or put into the agent's prompt. Nothing here writes to the repository: agents work in the same checkout.
// Cost: pages of PAGE commits from one `git log` each, the next with --skip (as cheap as the first: measured 90 ms at
// 4,500 against 77 at 0 on 5,000 commits). Commit-date order, not --date-order, which walks the whole history on each
// page where there is no commit-graph (410 against 42 ms on 100k commits). A commit's files are read when it is picked,
// kept by hash. While the tab is in front a watch on the git folder reads the refs again when they change; while
// hidden, nothing runs.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, theme, props, closeOverlay, focused, panes, spaces, run, shared, setShared, checking, window, watchFolder } from "herdr";
import { agentPane, sendToAgent, paneName, navGo } from "./open.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const PAGE = 300, ROW = 24, FILE_ROW = 22, DETAILS = 360, KEPT = 50, MAX_ROWS = 6000;
// One record per commit: fields split by \x1f, records by NUL (-z). The last field is the Co-Authored-By trailers.
const FORMAT = "--format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s%x1f%(trailers:key=Co-Authored-By,valueonly,separator=%x2c)";
const MODES = { branch: "This branch", all: "All branches" };
const MODE_TIPS = { branch: "The commits of the branch checked out (HEAD)", all: "Every branch and tag" };
const slash = p => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
const short = h => h.slice(0, 7);

function parseLog(out) {
  const rows = [];
  for (const rec of out.split("\0")) {
    const f = rec.replace(/^\n/, "").split("\x1f");
    if (f.length < 6 || !/^[0-9a-f]{40,64}$/.test(f[0])) continue;
    const trailers = f[6] ?? "";
    rows.push({ hash: f[0], parents: f[1] ? f[1].split(" ") : [], author: f[2], at: +f[3] * 1000, refs: refsOf(f[4]), subject: f[5],
      claude: /claude|anthropic/i.test(trailers) });
  }
  return rows;
}

// %D: "HEAD -> main, origin/main, tag: v1.0". { name, kind: "head" | "branch" | "remote" | "tag" }.
function refsOf(text) {
  if (!text) return [];
  return text.split(", ").filter(Boolean).flatMap(r => {
    if (r === "HEAD") return [{ name: "HEAD", kind: "head" }];
    if (r.startsWith("HEAD -> ")) return [{ name: r.slice(8), kind: "head" }];
    if (r.startsWith("tag: ")) return [{ name: r.slice(5), kind: "tag" }];
    return [{ name: r, kind: r.includes("/") && !r.startsWith("refs/heads/") ? "remote" : "branch" }];
  });
}

// "12 min", "3 h", "Mon", "12 Nov", "12 Nov 2024". By hand: Herdr's engine has no locale formats.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function ago(ms) {
  const d = Date.now() - ms, min = Math.round(d / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h`;
  const date = new Date(ms);
  if (d < 6 * 24 * 3600000) return DAYS[date.getDay()];
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${date.getFullYear() !== new Date().getFullYear() ? ` ${date.getFullYear()}` : ""}`;
}
const when = ms => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${d.toTimeString().slice(0, 5)}`; };

export default class History extends View {
  init(_props, cx) {
    // Opened as a dialog: find or make the space's History tab, then close.
    if (props()?.overlay) { this.launcher = true; if (!checking()) this.launch(); closeOverlay(props().overlay); return; }
    this.handle = cx.focus_handle();
    this.where = null; this.seen = 0; this.on = null; this.root = null; this.repos = []; this.choosing = false;
    this.mode = "branch"; this.rows = []; this.loaded = new Set(); this.done = false; this.loading = false; this.more = false;
    this.search = null; this.start = null; this.branch = ""; this.print = null; this.gitDir = null;
    this.at = -1; this.details = new Map(); this.error = null; this.say = ""; this.typing = false; this.front = false;
    this.reading = new Set(); this.reloading = false; this.dirty = false;
    try { this.mode = localStorage.getItem("mode") === "all" ? "all" : "branch"; } catch { /* default */ }
    this.list = VirtualListScrollHandle.new(); this.fileList = VirtualListScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Filter · Enter: search all, or go to a hash or branch" });
    this.filter.on("change", (_e, cx) => { this.at = this.shown().length ? 0 : -1; this.list.scroll_to_item(0); this.pickDetails(cx); cx.notify(); });
    this.filter.on("submit", (_e, cx) => this.submit(cx));
    this.filter.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.filter.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    this.handle.focus();
    // The space this tab belongs to, given by the launcher: a copy cannot see its own pane, and it reloads.
    const want = shared("history")?.want;
    this.space = props()?.space ?? focused()?.space ?? null;
    this.target(want && want.space === this.space ? want : this.here(this.space), cx);
    // While in front: the refs read again when the tab comes back, the next page near the end of the list.
    cx.timer.every(1000, cx => {
      const now = this.inFront() && window()?.active !== false;
      if (now && !this.front) this.check(cx);
      if (!now && this.front) { this.watch?.cancel(); this.watch = null; }
      this.front = now;
      if (now && !this.done && !this.loading && this.root) {
        const top = Math.abs(this.list.offset?.().y ?? 0) / ROW;
        if (top + 80 > this.rows.length) this.page(cx, false);
      }
    });
    this.watchLoop(cx);
    const named = () => {
      const tabs = new Set(spaces().find(s => s.id === this.space)?.tabs.map(t => t.id) ?? []);
      const pane = panes().find(p => p.mod === "history" && tabs.has(p.tab));
      if (pane && pane.name === null) run("pane.rename", { pane: pane.pane, name: "History" });
    };
    named(); cx.timer.every(5000, named);
  }

  // The agent's folder in a space (the shown one by default), else a terminal's there, else the space's.
  here(id = focused()?.space) {
    const space = spaces().find(s => s.id === id) ?? spaces().find(s => s.active);
    const tabs = new Set((space?.tabs ?? []).map(t => t.id)), inSpace = panes().filter(p => p.terminal && tabs.has(p.tab));
    const f = focused(), mine = space?.id === f?.space ? inSpace.find(p => p.pane === f?.pane && p.app) : null;
    const pane = mine ?? (space?.id === f?.space ? agentPane() : null) ?? inSpace.find(p => p.app) ?? inSpace[0];
    return { cwd: pane?.cwd ?? space?.folder ?? null, on: space?.machine ?? null, space: space?.id ?? null, at: Date.now() };
  }

  launch() {
    const want = this.here(), space = spaces().find(s => s.id === focused()?.space) ?? spaces().find(s => s.active);
    setShared("history", { ...(shared("history") ?? {}), want });
    const tabs = new Set((space?.tabs ?? []).map(t => t.id));
    const mine = panes().find(p => p.mod === "history" && tabs.has(p.tab));
    if (mine) run("tab.select", { id: mine.tab });
    else run("tab.new", { mod: "history", name: "History", ...(space ? { space: space.id, props: { space: space.id } } : {}) });
  }

  // True while this copy's tab is the one in front.
  inFront() {
    const tab = focused()?.tab;
    if (this.space && !spaces().find(s => s.id === this.space)?.tabs.some(t => t.id === tab)) return false;
    return Boolean(tab && panes().some(p => p.tab === tab && p.mod === "history"));
  }

  git(args, timeout = 15000, cwd = this.root) {
    return exec("git", [...READ, ...args], { cwd: cwd ?? this.where?.cwd, on: this.on, timeout })
      .catch(e => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
  }

  note(text, cx) {
    this.say = text;
    cx.spawn(async cx => { await cx.sleep(3000); if (this.say === text) { this.say = ""; cx.notify(); } });
    cx.notify();
  }

  // A folder to show: its repository, and the space's other repositories for the chooser.
  target(where, cx) {
    this.where = where; this.seen = where?.at ?? Date.now(); this.on = where?.on ?? null;
    this.root = null; this.rows = []; this.loaded = new Set(); this.at = -1; this.error = null; this.repos = [];
    cx.spawn(async cx => {
      if (!where?.cwd) { this.error = "No folder: open a terminal in a repository first"; cx.notify(); return; }
      const top = await this.git(["rev-parse", "--show-toplevel"], 15000, where.cwd);
      if (this.where !== where) return; // another folder was asked for meanwhile
      if (top.code !== 0) { this.error = "Not a git repository: choose one above, or open a terminal in one"; cx.notify(); this.findRepos(cx); return; }
      await this.open(slash(top.stdout.trim()), cx);
      this.findRepos(cx);
    });
  }

  // The space's folder and the folders added in the Files panel that are repositories, with the one shown.
  async findRepos(cx) {
    const space = spaces().find(s => s.id === this.space);
    const added = this.on ? [] : (() => {
      const all = shared("claude-files.roots") ?? {}, key = slash(space?.folder ?? "").toLowerCase();
      return (all[space?.id ?? ""] ?? all[key] ?? []).map(slash);
    })();
    const folders = [...new Set([this.where?.cwd, space?.folder, ...added].filter(Boolean).map(slash))];
    const tops = await Promise.all(folders.map(async f => {
      const r = await this.git(["rev-parse", "--show-toplevel"], 15000, f);
      return r.code === 0 ? slash(r.stdout.trim()) : null;
    }));
    this.repos = [...new Set([this.root, ...tops].filter(Boolean))];
    cx.notify();
  }

  async open(root, cx) {
    // The last repository asked for wins: an earlier open still under way stops at its next step.
    const token = this.opening = (this.opening ?? 0) + 1;
    this.root = root; this.start = null; this.search = null; this.details = new Map();
    const dir = await this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (token !== this.opening) return;
    this.gitDir = dir.code === 0 ? slash(dir.stdout.trim()) : null;
    this.watch?.cancel(); this.watch = null;
    await this.reload(cx);
  }

  // The refs as they are now: when they change, the first page is read again (the picked commit stays picked).
  async fingerprint() {
    const [refs, branch] = await Promise.all([this.git(["show-ref", "--head"]), this.git(["branch", "--show-current"])]);
    return { print: refs.code === 0 ? refs.stdout : null, branch: branch.stdout?.trim() ?? "" };
  }

  // A change seen while a page or a reload is being read is checked again when that read ends.
  async check(cx) {
    if (!this.root) return;
    if (this.loading || this.reloading) { this.dirty = true; return; }
    this.dirty = false;
    const fp = await this.fingerprint();
    if (fp.print !== null && fp.print !== this.print) await this.reload(cx, fp);
  }

  async reload(cx, fp = null) {
    if (!this.root) return;
    // A read already under way (another repository, a page) is left to end, and what it brings is dropped. No next
    // page starts meanwhile: it would read on from the old rows and land as the new list.
    const gen = this.gen = (this.gen ?? 0) + 1;
    this.reloading = true;
    try {
      for (let i = 0; i < 200 && this.loading; i++) await cx.sleep(25);
      if (gen !== this.gen) return;
      const picked = this.shown()[this.at]?.hash;
      const { print, branch } = fp ?? await this.fingerprint();
      if (gen !== this.gen) return;
      this.print = print; this.branch = branch;
      this.rows = []; this.loaded = new Set(); this.done = false; this.error = null;
      await this.page(cx, true, true);
      if (gen !== this.gen) return;
      const i = picked ? this.shown().findIndex(r => r.hash === picked) : -1;
      this.at = i >= 0 ? i : this.shown().length ? 0 : -1;
      this.pickDetails(cx);
    } finally {
      if (gen === this.gen) { this.reloading = false; if (this.dirty) this.check(cx); }
      cx.notify();
    }
  }

  // One page from HEAD (or every ref, or the commit gone to), or of a search: the next one skips the rows loaded.
  async page(cx, first, fromReload = false) {
    if (this.loading || (!first && this.done) || (this.reloading && !fromReload)) return;
    this.loading = true; cx.notify();
    const gen = this.gen;
    try {
      let args;
      const skip = ["--skip", String(first ? 0 : this.rows.length)];
      if (this.search) {
        // git takes --grep and --author together as both: the message is searched, then the author when nothing matched.
        const q = this.search;
        args = ["log", "-z", "-n", String(PAGE), ...skip, FORMAT, "-i", "-F",
          this.searchBy === "author" ? `--author=${q}` : `--grep=${q}`, ...(this.mode === "all" ? ["--all"] : ["HEAD"]), "--"];
      } else {
        args = ["log", "-z", "-n", String(PAGE), ...skip, FORMAT, ...(this.start ? [this.start] : this.mode === "all" ? ["--all"] : ["HEAD"]), "--"];
      }
      const r = await this.git(args, 20000);
      if (gen !== this.gen) return;
      if (r.code !== 0) {
        // A repository without commits says so in its own words.
        this.error = /does not have any commits|bad default revision|unknown revision/i.test(r.stderr ?? "") ? "No commits yet" : (r.stderr || "git log failed").trim().split("\n")[0];
        this.done = true; return;
      }
      // Duplicates only if the refs moved between two pages; the watch then reloads.
      const all = parseLog(r.stdout), got = all.filter(c => !this.loaded.has(c.hash));
      for (const c of got) this.loaded.add(c.hash);
      this.rows = first ? got : this.rows.concat(got);
      if (all.length < PAGE || this.rows.length >= MAX_ROWS) this.done = true;
    } finally {
      this.loading = false;
      if (this.dirty && !this.reloading) this.check(cx);
      cx.notify();
    }
  }

  // The rows shown: the loaded ones, narrowed by the filter box (subject, hash or author).
  shown() {
    const q = (this.filter?.value() ?? "").trim().toLowerCase();
    if (!q || this.search) return this.rows;
    if (this.filtered?.q === q && this.filtered.rows === this.rows) return this.filtered.list;
    const list = this.rows.filter(r => r.subject.toLowerCase().includes(q) || r.hash.startsWith(q) || r.author.toLowerCase().includes(q));
    this.filtered = { q, rows: this.rows, list };
    return list;
  }

  // Enter in the filter: a hash or branch goes to that commit; other text is searched in the whole history.
  async submit(cx) {
    const q = this.filter.value().trim();
    if (!q) { if (this.search || this.start) { this.search = null; this.start = null; await this.reload(cx); } return; }
    const loaded = /^[0-9a-f]{4,40}$/i.test(q) ? this.rows.findIndex(r => r.hash.startsWith(q.toLowerCase())) : -1;
    if (loaded >= 0) { this.filter.set_value(""); this.at = loaded; this.list.scroll_to_item(loaded, "center"); this.pickDetails(cx); this.handle.focus(); cx.notify(); return; }
    if (!/\s/.test(q)) {
      const r = await this.git(["rev-parse", "--verify", "--quiet", `${q}^{commit}`]);
      if (r.code === 0) {
        this.start = r.stdout.trim(); this.search = null; this.filter.set_value("");
        await this.reload(cx); this.at = 0; this.pickDetails(cx); this.handle.focus();
        this.note(`From ${q} (${short(this.start)}): Esc goes back to ${MODES[this.mode].toLowerCase()}`, cx);
        return;
      }
    }
    this.search = q; this.start = null; this.searchBy = "message";
    await this.reload(cx);
    if (!this.rows.length) { this.searchBy = "author"; await this.reload(cx); }
    this.note(!this.rows.length ? `No commit has "${q}" in its message or author` : this.searchBy === "author" ? `Commits by authors named "${q}"` : `Commits whose message has "${q}"`, cx);
  }

  // The picked commit's message and files, read once and kept by hash; while the arrows move, after they stop.
  pickDetails(cx) {
    const c = this.shown()[this.at];
    if (!c || this.details.has(c.hash) || this.reading.has(c.hash)) return;
    const hash = c.hash;
    cx.spawn(async cx => {
      await cx.sleep(150);
      if (this.shown()[this.at]?.hash !== hash || this.details.has(hash) || this.reading.has(hash)) return;
      this.reading.add(hash);
      const range = c.parents.length > 1 ? [`${hash}^1`, hash] : [hash];
      const [meta, files] = await Promise.all([
        this.git(["show", "-s", "--format=%an%x00%ae%x00%at%x00%cn%x00%ct%x00%B", hash]),
        this.git(["diff-tree", "-r", "-z", "--name-status", "-M", "--root", "--no-commit-id", ...range], 20000)]);
      const m = (meta.stdout ?? "").split("\0"), parts = (files.stdout ?? "").split("\0"), list = [];
      for (let i = 0; i < parts.length;) {
        const status = parts[i++];
        if (!status) continue;
        const letter = status[0];
        if (letter === "R" || letter === "C") { const old = parts[i++], path = parts[i++]; list.push({ letter, path, old }); }
        else list.push({ letter, path: parts[i++] });
      }
      this.reading.delete(hash);
      this.details.set(hash, { email: m[1] ?? "", committer: m[3] ?? "", committed: +(m[4] ?? 0) * 1000, body: (m[5] ?? "").trim(), files: list });
      // A few dozen kept: enough to go back and forth.
      if (this.details.size > KEPT) this.details.delete(this.details.keys().next().value);
      cx.notify();
    });
  }

  move(i, cx) {
    const n = this.shown().length;
    if (!n) return;
    this.at = Math.max(0, Math.min(n - 1, i));
    this.list.scroll_to_item(this.at);
    if (!this.done && !this.search && this.at > this.rows.length - 60) this.page(cx, false);
    this.pickDetails(cx);
    cx.notify();
  }

  // Review's Commit mode on this commit, in this space: its diff, notes, Back and Forward.
  review(c) {
    if (!c) return;
    const space = spaces().find(s => s.id === this.space);
    setShared("review", { ...(shared("review") ?? {}), want: { cwd: this.root, on: this.on, space: this.space, at: Date.now(), mode: "commit", arg: c.hash } });
    const tabs = new Set((space?.tabs ?? []).map(t => t.id));
    const mine = panes().find(p => p.mod === "review" && tabs.has(p.tab));
    if (mine) run("tab.select", { id: mine.tab });
    else run("tab.new", { mod: "review", name: "Review", ...(space ? { space: space.id, props: { space: space.id } } : {}) });
  }

  copy(c, cx) {
    if (!c) return;
    cx.write_to_clipboard(c.hash);
    this.note(`Copied ${short(c.hash)}`, cx);
  }

  send(c, cx) {
    if (!c) return;
    const sent = sendToAgent(() => `commit ${short(c.hash)} ("${c.subject}") `, cx);
    this.note(!sent ? "No terminal in this space to send to" : sent.blocked ? `${paneName(sent.pane)} waits for an answer: the reference is on the clipboard`
      : `Sent ${short(c.hash)} to ${paneName(sent.pane)}`, cx);
  }

  setMode(mode, cx) {
    if (mode === this.mode) return;
    this.mode = mode; this.start = null;
    try { localStorage.setItem("mode", mode); } catch { /* not kept */ }
    this.reload(cx);
  }

  // Watches the git folder while the tab is in front: a change of HEAD or a ref reads the log again. On another
  // machine (Herdr watches this computer's folders only), or when the watch is refused, the refs are read every 15 s.
  watchLoop(cx) {
    cx.spawn(async cx => {
      for (;;) {
        if (!this.front || !this.gitDir) { await cx.sleep(1000); continue; }
        if (this.on) { await cx.sleep(15000); if (this.front) await this.check(cx); continue; }
        // The next watch is armed before the work, so a second change during it (a commit, then a push) is seen.
        const watch = this.watch ?? watchFolder(this.gitDir);
        this.watch = watch;
        let paths = [];
        try { paths = await watch; } catch { this.watch = null; await cx.sleep(15000); if (this.front) await this.check(cx); continue; }
        this.watch = null;
        if (!this.front || !this.gitDir) continue;
        try { this.watch = watchFolder(this.gitDir); } catch { this.watch = null; }
        if (paths.some(p => /(^|[\\/])(HEAD|packed-refs)$|[\\/]refs([\\/]|$)/.test(p) || slash(p).replace(/^\/\/\?\//, "").toLowerCase() === this.gitDir.toLowerCase())) {
          await cx.sleep(500);
          await this.check(cx);
        }
      }
    });
  }

  key(e, cx) {
    const k = (e.key ?? "").toLowerCase(), m = e.modifiers ?? {}, ctrl = m.control || m.platform;
    const c = this.shown()[this.at];
    if (k === "f" && ctrl) { this.filter.focus(); return; }
    if (k === "escape") {
      if (this.choosing) { this.choosing = false; cx.notify(); return; }
      if (this.filter.value() || this.search || this.start) { this.filter.set_value(""); if (this.search || this.start) { this.search = null; this.start = null; this.reload(cx); } }
      this.handle.focus(); cx.notify(); return;
    }
    if ((k === "left" || k === "right") && ctrl && m.alt) { if (!navGo(k === "left" ? -1 : 1)) this.note(k === "left" ? "No place to go back to" : "No place to go forward to", cx); return; }
    if (k === "f5" || (k === "r" && ctrl)) { this.reload(cx); return; }
    if (this.typing) { if (k === "down") { this.handle.focus(); this.move(this.at < 0 ? 0 : this.at, cx); } return; }
    if (k === "down") this.move(this.at + 1, cx);
    else if (k === "up") this.move(this.at - 1, cx);
    else if (k === "pagedown") this.move(this.at + 20, cx);
    else if (k === "pageup") this.move(this.at - 20, cx);
    else if (k === "home") this.move(0, cx);
    else if (k === "end") this.move(this.shown().length - 1, cx);
    else if (k === "enter" || k === "f4") this.review(c);
    else if (k === "c" && ctrl) this.copy(c, cx);
  }

  button(id, label, t, onClick, on = false, title = null) {
    return h_flex().id(id).px(8).h(24).flex_none().rounded(6).cursor_pointer().text_size(12).text_color(on ? t.foreground : t.muted)
      .items_center().when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .when(Boolean(title), el => el.tooltip(title).accessibility_label(title))
      .on_click((e, cx) => { onClick(e, cx); cx.notify(); }).child(label);
  }

  // A ref as an outlined label, never filled, so it reads in light and dark: the branch checked out in the accent colour.
  pill(r, t) {
    const color = r.kind === "head" ? t.accent : r.kind === "branch" ? t.foreground : t.dim;
    return div().flex_none().max_w(140).truncate().px(5).h(16).rounded(4).border_1().border_color(r.kind === "head" ? t.accent : t.border)
      .text_size(10.5).text_color(color).child(r.kind === "tag" ? `◆ ${r.name}` : r.name);
  }

  row(c, i, t, cursor) {
    const picked = i === this.at, merge = c.parents.length > 1, refs = c.refs.slice(0, 3);
    return h_flex().h(ROW).px(8).gap(8).items_center().rounded(5).text_size(12.5)
      .when(picked, el => el.bg(t.selected)).when(picked && cursor, el => el.border_1().border_color(t.accent))
      .child(div().w(12).flex_none().text_size(11).text_color(t.accent).child(c.claude ? "✦" : ""))
      .child(div().w(58).flex_none().text_size(11.5).text_color(picked ? t.foreground : t.dim).child(short(c.hash)))
      .children(refs.map(r => this.pill(r, t)))
      .when(c.refs.length > 3, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`+${c.refs.length - 3}`)))
      .child(div().flex_1().min_w(0).truncate().text_color(merge ? t.dim : t.foreground).child(c.subject))
      .child(div().w(110).flex_none().truncate().text_size(11.5).text_color(t.dim).child(c.author))
      .child(div().w(64).flex_none().text_size(11.5).text_color(picked ? t.foreground : t.dim).text_right().child(ago(c.at)));
  }

  listPanel(t) {
    const rows = this.shown(), cursor = this.handle.is_focused();
    const empty = this.error ?? (this.loading ? "Reading the history…" : !this.root ? "No repository" : this.search ? `No commit has "${this.search}"` : (this.filter.value() ?? "").trim() ? "No loaded commit matches: Enter searches all" : "No commits yet");
    const tail = this.loading && rows.length ? "Reading more…" : this.done && rows.length && !this.search ? (this.rows.length >= MAX_ROWS ? `The first ${MAX_ROWS} commits` : "The first commit") : null;
    return v_flex().flex_1().min_w(0).min_h(0)
      .child(div().flex_none().px(8).py(5).border_b(1).border_color(t.border)
        .child(Input.new(this.filter).w_full().h(26).px(8).rounded(6).border_1().border_color(this.typing ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(rows.length === 0
        ? div().p(12).text_size(12.5).text_color(this.error ? t.ansi1 : t.dim).child(empty)
        : v_flex().flex_1().min_h(0).relative()
          .child(v_virtual_list("history-rows", rows.length, ROW, i => rows[i].hash, (range, _cx) => rows.slice(range.start, range.end).map((c, k) => this.row(c, range.start + k, t, cursor)))
            .track_scroll(this.list).size_full().px(4).py(2)
            .on_item_click((key, cx) => { const i = this.shown().findIndex(r => r.hash === key); if (i >= 0) { if (i === this.at && this.lastClick?.key === key && Date.now() - this.lastClick.at < 450) this.review(this.shown()[i]); this.lastClick = { key, at: Date.now() }; this.handle.focus(); this.move(i, cx); } }))
          .child(Scrollbar.vertical("history-rows").absolute().inset_0()))
      .when(Boolean(tail), el => el.child(div().flex_none().h(22).px(12).text_size(11.5).text_color(t.dim).child(tail)));
  }

  detailsPanel(t) {
    const c = this.shown()[this.at], d = c ? this.details.get(c.hash) : null;
    const panel = v_flex().w(DETAILS).flex_none().min_h(0).border_l(1).border_color(t.border);
    if (!c) return panel.child(div().p(12).text_size(12.5).text_color(t.dim).child(this.rows.length ? "Pick a commit" : ""));
    const letter = { A: t.ansi2, D: t.ansi1, R: t.accent, C: t.accent };
    const files = d?.files ?? [];
    return panel
      .child(v_flex().flex_none().p(12).gap(4).border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child(c.subject))
        .child(div().text_size(11.5).text_color(t.dim).child(`${c.hash}`))
        .child(div().text_size(11.5).text_color(t.muted).child(`${c.author}${d?.email ? ` <${d.email}>` : ""} · ${when(c.at)}`))
        .when(Boolean(d && d.committer && d.committer !== c.author), el => el.child(div().text_size(11.5).text_color(t.dim).child(`Committed by ${d.committer}, ${when(d.committed)}`)))
        .when(c.parents.length > 0, el => el.child(div().text_size(11.5).text_color(t.dim).child(`${c.parents.length > 1 ? "Merge of" : "Parent"} ${c.parents.map(short).join(", ")}`)))
        .when(c.refs.length > 0, el => el.child(h_flex().flex_wrap().gap(4).children(c.refs.slice(0, 20).map(r => this.pill(r, t)))
          .when(c.refs.length > 20, el => el.child(div().text_size(10.5).text_color(t.dim).child(`+${c.refs.length - 20}`)))))
        .child(h_flex().gap(4).pt(4)
          .child(this.button("history-review", "Review", t, () => this.review(c), false, "Its diff in Review's Commit mode, with notes (Enter)"))
          .child(this.button("history-copy", "Copy hash", t, (_e, cx) => this.copy(c, cx), false, "Ctrl+C"))
          .child(this.button("history-send", "Send to Claude", t, (_e, cx) => this.send(c, cx), false, "Puts the hash and subject into the agent's prompt, not sent"))))
      .when(Boolean(d?.body && d.body !== c.subject), el => el.child(div().id("history-body").flex_none().max_h(180).overflow_y_scroll().px(12).py(8).border_b(1).border_color(t.border)
        .text_size(12).text_color(t.muted).child(d.body.split("\n").slice(1).join("\n").trim() || "")))
      .child(div().flex_none().px(12).py(5).text_size(11.5).text_color(t.dim).child(!d ? "Reading the files…" : `${files.length} file${files.length === 1 ? "" : "s"} · click one: Review`))
      .child(files.length === 0 ? div()
        : v_flex().flex_1().min_h(0).relative()
          .child(v_virtual_list("history-files", files.length, FILE_ROW, i => `${i}:${files[i].path}`, (range, _cx) => files.slice(range.start, range.end).map(f =>
            h_flex().h(FILE_ROW).px(10).gap(8).items_center().text_size(12)
              .child(div().w(12).flex_none().text_size(11).text_color(letter[f.letter] ?? t.blocked).child(f.letter))
              .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(f.old ? `${f.old} → ${f.path}` : f.path))))
            .track_scroll(this.fileList).size_full()
            .on_item_click((_key, _cx) => this.review(c)))
          .child(Scrollbar.vertical("history-files").absolute().inset_0()));
  }

  render(cx) {
    if (this.launcher) return div();
    // Opened again from the palette in this space, maybe from another folder: follow it.
    const want = shared("history")?.want;
    if (want && want.at > this.seen && want.space === this.space) this.target(want, cx);
    const t = theme(), repo = this.root ? this.root.split("/").pop() : "";
    const header = h_flex().min_h(40).flex_none().flex_wrap().px(12).py(4).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().flex_none().child(repo ? `History · ${repo}` : "History"))
      .when(this.repos.length > 1, el => el.child(this.button("history-repos", "▾", t, () => { this.choosing = !this.choosing; }, this.choosing, "Another repository of this space")))
      .when(Boolean(this.branch), el => el.child(div().flex_none().text_size(12).text_color(t.accent).child(this.branch)))
      .children(Object.entries(MODES).map(([m, label]) => this.button(`history-mode-${m}`, label, t, (_e, cx) => this.setMode(m, cx), this.mode === m && !this.start, MODE_TIPS[m])))
      .when(Boolean(this.start), el => el.child(div().flex_none().text_size(12).text_color(t.accent).child(`from ${short(this.start)}`)))
      .child(div().flex_1())
      .when(Boolean(this.say), el => el.child(div().flex_none().max_w(380).truncate().text_size(12).text_color(t.accent).child(this.say)))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(this.rows.length ? `${this.rows.length}${this.done ? "" : "+"} commits` : ""))
      .child(this.button("history-refresh", this.loading ? "Reading…" : "Refresh", t, (_e, cx) => this.reload(cx), false, "Read the history again (F5)"));
    const chooser = v_flex().flex_none().px(12).py(4).gap(2).border_b(1).border_color(t.border)
      .children(this.repos.map((r, i) => h_flex().id(`history-repo-${i}`).h(24).px(8).gap(8).items_center().rounded(6).cursor_pointer().hover(s => s.bg(t.hover))
        .when(r === this.root, el => el.bg(t.selected))
        .on_click((_e, cx) => { this.choosing = false; if (r !== this.root) this.open(r, cx); cx.notify(); })
        .child(div().flex_none().text_size(12.5).child(r.split("/").pop())).child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(r))));
    return v_flex().id("history").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .child(header)
      .when(this.choosing, el => el.child(chooser))
      .child(h_flex().flex_1().min_h(0).items_stretch().child(this.listPanel(t)).child(this.detailsPanel(t)));
  }

  async close() { this.watch?.cancel(); this.filter?.release(); this.list?.release(); this.fileList?.release(); }
}
