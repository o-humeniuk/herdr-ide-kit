// The same file is in every mod of the kit (the kit's src/sync.py copies it from mods/md-view): a mod cannot import
// from another mod. Change it there and run the sync.
// Opens a file in its own viewer tab, or shows the tab that already has it; sends a file reference to a terminal.
// shared("md-view"): .tabs maps a file to its tab and .files a tab to its file, .machines a tab to the machine its file
// is on (only for a file not on this computer); a new view finds its tab through
// .pending; .goto asks the open view of a file for a line; .from is the terminal a file was last opened from;
// .history lists the files opened, the last one first.
import { run, spaces, panes, agents, focused, shared, setShared } from "herdr";

export const fileKey = path => path.replace(/\\/g, "/").toLowerCase();
// A viewer tab's key: the file, and the machine it is on when that is not this computer (a space's `machine`). The
// "@" keeps "wsl-dev:/home/..." apart from a Windows path such as "c:/work/...".
export const tabKey = (path, on) => (on ? `@${on}:` : "") + fileKey(path);
const allTabs = () => spaces().flatMap(sp => sp.tabs.map(t => ({ id: t.id, space: sp.id, shown: sp.active })));
export const viewerOnly = tab => { const inTab = panes().filter(p => p.tab === tab); return inTab.length > 0 && inTab.every(p => p.mod === "md-view" && !p.terminal); };

// `line`: 1-based, the line to show; left out, the file opens where it was. `on`: the machine the file is on, left out
// for this computer. `mark`: { find, ci }, the text on that line to select (a search's match, a declared name); without
// it the caret goes to the line's first word. History lists this computer's files only: the dialogs that read it open
// files here.
// Back and forward (IntelliJ's Ctrl+Alt+Left/Right): the places jumped between, one history per space, so that Back in
// one agent's space never goes into another's. shared("md-view.nav") = { [space]: { list: [{ path, on, line }], at } };
// shared("md-view.here") is the place the viewer in front shows, with its space (it says so itself, see main.js).
// Every openFile records where it went from and to; going back or forward moves `at` and records nothing.
const NAV = "md-view.nav", NAV_MAX = 50;
const navOf = space => { const all = shared(NAV); return (all && !all.list && all[space]) || { list: [], at: -1 }; };
const setNav = (space, nav) => { const all = shared(NAV); setShared(NAV, { ...(all && !all.list ? all : {}), [space]: nav }); };
const hereIn = space => { const h = shared("md-view.here"); return h && (!h.space || h.space === space) ? { path: h.path, on: h.on, line: h.line } : null; };
const samePlace = (a, b) => Boolean(a && b) && tabKey(a.path, a.on) === tabKey(b.path, b.on) && (a.line == null || b.line == null || Math.abs(a.line - b.line) < 3);
function navPush(to, space) {
  const nav = navOf(space), here = hereIn(space);
  let list = nav.list.slice(0, nav.at + 1);
  if (here && !samePlace(list[list.length - 1], here)) list.push(here);
  if (samePlace(list[list.length - 1], to)) list[list.length - 1] = { ...list[list.length - 1], line: to.line ?? list[list.length - 1].line };
  else list.push(to);
  list = list.slice(-NAV_MAX);
  setNav(space, { list, at: list.length - 1 });
}
// Goes `step` places back (-1) or forward (1). False when there is none that way.
export function navGo(step) {
  const space = focused()?.space ?? "", nav = navOf(space), here = hereIn(space);
  let { list, at } = nav;
  // Moved on since the last jump (scrolled, another tab): where it is now is kept, so that Forward comes back to it.
  if (step < 0 && here && at === list.length - 1 && !samePlace(list[at], here)) { list = [...list, here].slice(-NAV_MAX); at = list.length - 1; }
  const next = at + step;
  if (next < 0 || next >= list.length) return false;
  setNav(space, { list, at: next });
  const place = list[next];
  openFile(place.path, null, place.line ?? undefined, place.on ?? undefined, undefined, { record: false });
  return true;
}

// At most TAB_CAP viewer tabs in a space: opening one more closes the one shown longest ago. Never the tab in front,
// one being edited, a log following its end, or one that holds more than a viewer. shared("md-view.seen") maps a
// viewer tab to when it was last in front, shared("md-view.keep") to true while it must stay (main.js keeps both).
// The tabs closed are named in shared("md-view.capped"), for the viewer that opens to say so.
const TAB_CAP = 10;
function capTabs(space) {
  const sp = spaces().find(s => s.id === space);
  if (!sp) return;
  const files = shared("md-view")?.files ?? {}, seen = shared("md-view.seen") ?? {}, keep = shared("md-view.keep") ?? {};
  const front = focused()?.tab;
  const viewers = sp.tabs.map(t => t.id).filter(id => files[id] && viewerOnly(id));
  const spare = viewers.filter(id => id !== front && !keep[id]).sort((a, b) => (seen[a] ?? 0) - (seen[b] ?? 0)), closed = [];
  for (let extra = viewers.length + 1 - TAB_CAP; extra > 0 && spare.length; extra--) {
    const id = spare.shift();
    closed.push(sp.tabs.find(t => t.id === id)?.name ?? "a tab");
    run("tab.close", { id });
  }
  if (closed.length) setShared("md-view.capped", { names: closed, at: Date.now() });
  const ids = new Set(allTabs().map(t => t.id));
  setShared("md-view.seen", Object.fromEntries(Object.entries(seen).filter(([id]) => ids.has(id))));
}

// `ask`: a key of the viewer ("alt-h", "ctrl-d") to carry out on the file once it shows: the Files panel hands its keys over so.
export function openFile(path, space, line, on, mark, { record = true, ask = null } = {}) {
  if (record) navPush({ path: path.replace(/\\/g, "/"), on: on ?? null, line: line ?? null }, space ?? focused()?.space ?? "");
  const state = shared("md-view") ?? {}, key = tabKey(path, on), all = allTabs();
  if (ask || shared("md-view.ask")) setShared("md-view.ask", ask ? { path: key, key: ask, at: Date.now() } : null);
  const tabs = Object.fromEntries(Object.entries(state.tabs ?? {}).filter(([, id]) => all.some(t => t.id === id)));
  const files = Object.fromEntries(Object.entries(state.files ?? {}).filter(([id]) => all.some(t => t.id === id)));
  const machines = Object.fromEntries(Object.entries(state.machines ?? {}).filter(([id]) => all.some(t => t.id === id)));
  const from = focused()?.terminal ?? state.from ?? null;
  const history = on ? state.history : [path.replace(/\\/g, "/"), ...(state.history ?? []).filter(p => fileKey(p) !== key)].slice(0, 40);
  const open = all.find(t => t.id === tabs[key]);
  if (open && viewerOnly(open.id)) {
    setShared("md-view", { tabs, files, machines, from, history, goto: line ? { path: key, line, mark, at: Date.now() } : undefined });
    if (!open.shown) run("space.select", { id: open.space });
    run("tab.select", { id: open.id });
    run("md-view.reload");
    return;
  }
  capTabs(space ?? focused()?.space);
  setShared("md-view", { tabs, files, machines, from, history, pending: { path: key, before: all.map(t => t.id) } });
  run("tab.new", { mod: "md-view", props: { file: path, ...(line ? { line } : {}), ...(line && mark ? { mark } : {}), ...(on ? { on } : {}) }, space: space ?? undefined, name: path.split(/[\\/]/).pop() });
}

// Called by a new view until its tab shows up in the model. True once recorded (or not ours to record).
export function register(path, on) {
  const state = shared("md-view") ?? {}, pending = state.pending, key = tabKey(path, on);
  if (!pending || pending.path !== key) return true;
  const before = new Set(pending.before);
  const tab = allTabs().find(t => !before.has(t.id) && viewerOnly(t.id));
  if (!tab) return false;
  const machines = on ? { ...(state.machines ?? {}), [tab.id]: on } : state.machines;
  setShared("md-view", { tabs: { ...(state.tabs ?? {}), [key]: tab.id }, files: { ...(state.files ?? {}), [tab.id]: path }, machines, from: state.from, history: state.history });
  return true;
}

// A commit in the Review tab of a space, its file `path` in front: Review's Commit mode, with its notes, Back and Forward.
export const openCommit = (root, on, space, hash, path = null) => openReview({ cwd: root, on, space, mode: "commit", arg: hash, path });
// The Review tab of a space on `cwd`'s repository, in a mode of its compare menu, with a file of it in front.
export function openReview({ cwd, on, space, mode, arg = "", path = null }) {
  const at = spaces().find(s => s.id === space);
  setShared("review", { ...(shared("review") ?? {}), want: { cwd, on, space, at: Date.now(), mode, arg, path } });
  const tabs = new Set((at?.tabs ?? []).map(t => t.id)), mine = panes().find(p => p.mod === "review" && tabs.has(p.tab));
  if (mine) run("tab.select", { id: mine.tab });
  else run("tab.new", { mod: "review", name: "Review", ...(at ? { space, props: { space } } : {}) });
}

// A file as it is written to an agent: relative to `cwd` when under it, with forward slashes, and "path:12" or
// "path:12-30" for lines.
export function reference(path, cwd, from, to) {
  const abs = path.replace(/\\/g, "/"), base = cwd ? cwd.replace(/\\/g, "/").replace(/\/+$/, "") : null;
  const rel = base && abs.toLowerCase().startsWith(base.toLowerCase() + "/") ? abs.slice(base.length + 1) : abs;
  return rel + (from ? `:${from}${to && to !== from ? `-${to}` : ""}` : "");
}

// The terminal pane a reference goes to, in the shown space: the agent whose folder holds `file` (the deepest one, the
// one that changed last among equals), else the agent a file was last opened from, else the agent that changed last,
// else the terminal a file was opened from, else any terminal. Null when the space has none.
export function agentPane(file) {
  const space = focused()?.space, state = shared("md-view") ?? {};
  const tabs = new Set((spaces().find(s => s.id === space)?.tabs ?? []).map(t => t.id));
  const here = panes().filter(p => p.terminal && tabs.has(p.tab));
  const mine = agents().filter(a => a.space === space).sort((a, b) => b.seq - a.seq).map(a => here.find(p => p.pane === a.pane)).filter(Boolean);
  if (file) {
    const f = fileKey(file) + "/", holds = mine.filter(p => p.cwd && f.startsWith(fileKey(p.cwd).replace(/\/$/, "") + "/"));
    const deepest = holds.sort((a, b) => b.cwd.length - a.cwd.length)[0];
    if (deepest) return deepest;
  }
  const from = here.find(p => p.terminal === state.from);
  if (from?.status) return from;
  return mine[0] || from || here[0] || null;
}

// The name a person knows an agent's terminal by.
export const paneName = pane => pane?.name || spaces().flatMap(s => s.tabs).find(t => t.id === pane?.tab)?.name || pane?.title || "the agent";

// "claude" or "codex": the agent in a pane (or an agent of agents()), from its own report or the program it runs. Null
// for a terminal with neither.
export function agentKind(pane) {
  const what = `${pane?.app ?? ""} ${pane?.program?.key ?? ""}`;
  return /codex/i.test(what) ? "codex" : /claude/i.test(what) ? "claude" : null;
}
export const AGENT = { claude: "Claude", codex: "Codex" };
// What a button that sends to an agent calls it: its name when it is one the kit knows, else "agent".
export const agentWord = pane => AGENT[agentKind(pane)] ?? (pane?.status ? pane.program?.name : null) ?? "agent";

// Puts `make(cwd)` into the prompt of that terminal without sending it: shows the terminal and pastes. The text is
// left on the clipboard too. `file` picks the agent working on it. Returns { text, pane }, { text, pane, blocked } when
// the agent waits for an answer (a paste could answer its question: nothing is pasted, the text is on the clipboard),
// or null when there is no terminal to send to.
export function sendToAgent(make, cx, file) {
  const pane = agentPane(file);
  if (!pane) return null;
  const text = make(pane.cwd);
  cx.write_to_clipboard(text);
  if (pane.status === "blocked") return { text, pane, blocked: true };
  run("tab.select", { id: pane.tab });
  run("pane.focus", { pane: pane.pane });
  // The paste goes to the focused terminal: give the focus a moment to land.
  cx.spawn(async cx => { await cx.sleep(150); run("terminal.paste"); });
  return { text, pane };
}
