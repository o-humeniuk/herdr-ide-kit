// The same file is in every mod of the kit (the kit's src/sync.py copies it from mods/md-view): a mod cannot import
// from another mod. Change it there and run the sync.
// Opens a file in its own viewer tab, or shows the tab that already has it; sends a file reference to a terminal.
// shared("md-view"): .tabs maps a file to its tab and .files a tab to its file; a new view finds its tab through
// .pending; .goto asks the open view of a file for a line; .from is the terminal a file was last opened from;
// .history lists the files opened, the last one first.
import { run, spaces, panes, agents, focused, shared, setShared } from "herdr";

export const fileKey = path => path.replace(/\\/g, "/").toLowerCase();
const allTabs = () => spaces().flatMap(sp => sp.tabs.map(t => ({ id: t.id, space: sp.id, shown: sp.active })));
export const viewerOnly = tab => { const inTab = panes().filter(p => p.tab === tab); return inTab.length > 0 && inTab.every(p => p.mod === "md-view" && !p.terminal); };

// `line`: 1-based, the line to show; left out, the file opens where it was.
export function openFile(path, space, line) {
  const state = shared("md-view") ?? {}, key = fileKey(path), all = allTabs();
  const tabs = Object.fromEntries(Object.entries(state.tabs ?? {}).filter(([, id]) => all.some(t => t.id === id)));
  const files = Object.fromEntries(Object.entries(state.files ?? {}).filter(([id]) => all.some(t => t.id === id)));
  const from = focused()?.terminal ?? state.from ?? null;
  const history = [path.replace(/\\/g, "/"), ...(state.history ?? []).filter(p => fileKey(p) !== key)].slice(0, 40);
  const open = all.find(t => t.id === tabs[key]);
  if (open && viewerOnly(open.id)) {
    setShared("md-view", { tabs, files, from, history, goto: line ? { path: key, line, at: Date.now() } : undefined });
    if (!open.shown) run("space.select", { id: open.space });
    run("tab.select", { id: open.id });
    run("md-view.reload");
    return;
  }
  setShared("md-view", { tabs, files, from, history, pending: { path: key, before: all.map(t => t.id) } });
  run("tab.new", { mod: "md-view", props: line ? { file: path, line } : { file: path }, space: space ?? undefined, name: path.split(/[\\/]/).pop() });
}

// Called by a new view until its tab shows up in the model. True once recorded (or not ours to record).
export function register(path) {
  const state = shared("md-view") ?? {}, pending = state.pending, key = fileKey(path);
  if (!pending || pending.path !== key) return true;
  const before = new Set(pending.before);
  const tab = allTabs().find(t => !before.has(t.id) && viewerOnly(t.id));
  if (!tab) return false;
  setShared("md-view", { tabs: { ...(state.tabs ?? {}), [key]: tab.id }, files: { ...(state.files ?? {}), [tab.id]: path }, from: state.from, history: state.history });
  return true;
}

// A file as it is written to an agent: relative to `cwd` when under it, with forward slashes, and "path:12" or
// "path:12-30" for lines.
export function reference(path, cwd, from, to) {
  const abs = path.replace(/\\/g, "/"), base = cwd ? cwd.replace(/\\/g, "/").replace(/\/+$/, "") : null;
  const rel = base && abs.toLowerCase().startsWith(base.toLowerCase() + "/") ? abs.slice(base.length + 1) : abs;
  return rel + (from ? `:${from}${to && to !== from ? `-${to}` : ""}` : "");
}

// The terminal pane a reference goes to, in the shown space: the agent a file was last opened from, else the agent
// that changed last, else the terminal a file was opened from, else any terminal. Null when the space has none.
export function agentPane() {
  const space = focused()?.space, state = shared("md-view") ?? {};
  const tabs = new Set((spaces().find(s => s.id === space)?.tabs ?? []).map(t => t.id));
  const here = panes().filter(p => p.terminal && tabs.has(p.tab));
  const from = here.find(p => p.terminal === state.from);
  if (from?.status) return from;
  const last = agents().filter(a => a.space === space).sort((a, b) => b.seq - a.seq)[0];
  return (last && here.find(p => p.pane === last.pane)) || from || here[0] || null;
}

// Puts `make(cwd)` into the prompt of that terminal without sending it: shows the terminal and pastes. The text is
// left on the clipboard too. Returns the text, or null when there is no terminal to send to.
export function sendToAgent(make, cx) {
  const pane = agentPane();
  if (!pane) return null;
  const text = make(pane.cwd);
  cx.write_to_clipboard(text);
  run("tab.select", { id: pane.tab });
  run("pane.focus", { pane: pane.pane });
  // The paste goes to the focused terminal: give the focus a moment to land.
  cx.spawn(async cx => { await cx.sleep(150); run("terminal.paste"); });
  return text;
}
