// The palette's "Agents: what each one changed": one row per agent with its status, space and branch, how many files
// its branch changed against the base, what its last turn changed (the kit's turn hook), and the review notes not
// sent yet. A click shows the agent and opens Review there. Agents in one repository share its numbers.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, panes, spaces, terminals, exec, readTextFile, home, run, props, closeOverlay, checking } from "herdr";
import { theme, page, num, guard } from "./style.js";
import { paneName, agentKind } from "./open.js";
import { notesKey, loadNotes } from "./notes.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
const BASES = ["origin/main", "origin/master", "origin/develop", "main", "master", "develop"];
const clock = ms => new Date(ms).toTimeString().slice(0, 5);
const count = (text, sep = "\n") => (text ?? "").split(sep).filter(Boolean).length;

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

// Whether the saved turn is this agent's: the hook records the terminal (HC_TERMINAL_ID); a turn saved without it
// is shown on every row of the repository, as before.
const mine = (agent, by) => !by || agent.address === by || agent.address.endsWith(`/${by}`);

// What an agent left running: the shells and subagents its session had going at its last turn's end (the turn hook's
// background.json, from Claude Code's Stop event), and its helper terminals now (`hc run`: their parent is the agent).
// { text, tip, any } for the Running column.
function runningOf(agent, background) {
  const entry = Object.entries(background ?? {}).find(([terminal]) => mine(agent, terminal))?.[1];
  const tasks = entry?.tasks ?? [], helpers = terminals().filter(t => t.parent === agent.address && t.state !== "exited");
  const kinds = new Map();
  for (const t of tasks) kinds.set(t.type, (kinds.get(t.type) ?? 0) + 1);
  if (helpers.length) kinds.set("terminal", helpers.length);
  const n = tasks.length + helpers.length;
  // Codex's hooks say nothing about what it leaves running: only its helper terminals are known.
  if (!n && agentKind(agent) === "codex") return { text: "not reported", tip: "Codex does not tell what it leaves running; its helper terminals (hc run) would show here", any: false };
  if (!n) return { text: entry ? "nothing" : "no record", tip: entry ? `Nothing left running at ${clock(entry.at)}` : "No record: the turn hook keeps one at each turn's end", any: false };
  const word = (k, c) => `${c} ${k}${c === 1 ? "" : "s"}`;
  const text = kinds.size > 2 ? `${n} running` : [...kinds].map(([k, c]) => word(k, c)).join(" · ");
  const tip = [...tasks.map(t => `${t.type}: ${t.what || "(no description)"}`), ...helpers.map(t => `terminal: ${t.name || t.address}`)].join("\n")
    + (entry ? `\nAs of ${clock(entry.at)}, the end of its last turn` : "");
  return { text, tip, any: true };
}

// What one repository holds: { root, branch, base, changed, turn: { files, at } | null, notes }, or null outside git.
async function repoFacts(cwd, on) {
  const git = (args, timeout = 30000) => exec("git", [...READ, ...args], { cwd, on, timeout }).catch(() => ({ code: -1, stdout: "" }));
  const top = await git(["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) return null;
  const root = top.stdout.trim().replace(/\\/g, "/");
  const [branchRun, sym, others, where] = await Promise.all([git(["branch", "--show-current"]),
    git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]), git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], 60000), homeOf(on)]);
  let base = sym.code === 0 ? sym.stdout.trim() : "";
  for (const name of BASES) {
    if (base) break;
    if ((await git(["rev-parse", "--verify", "--quiet", `${name}^{commit}`])).code === 0) base = name;
  }
  const mb = base ? await git(["merge-base", "HEAD", base]) : null;
  const diff = mb?.code === 0 ? await git(["diff", "--name-only", "-z", mb.stdout.trim()], 60000) : null;
  let turn = null;
  try {
    const all = JSON.parse(await readTextFile(`${where}/.claude/run/herdr-recent/turns.json`, { on }) ?? "{}");
    const key = Object.keys(all).find(k => k.toLowerCase() === root.toLowerCase()), last = key ? all[key]?.last : null;
    if (last) {
      const d = await git(["diff", "--name-only", "-z", last.before, last.after]);
      if (d.code === 0) turn = { files: count(d.stdout, "\0"), at: last.at, by: last.terminal ?? null };
    }
  } catch { /* no turn saved */ }
  const branch = branchRun.stdout.trim();
  const notes = on ? null : (await loadNotes(notesKey(root, branch)).catch(() => [])).length;
  return { root, branch, base, changed: diff?.code === 0 ? count(diff.stdout, "\0") + (others.code === 0 ? untrackedIn(others.stdout).length : 0) : null, turn, notes };
}

export default class AgentsOverview extends View {
  init(_props, cx) {
    this.rows = []; this.note = "Reading the agents' repositories…";
    if (checking()) return;
    const list = agents(), all = panes(), sp = spaces();
    this.rows = list.map(a => {
      const pane = all.find(p => p.pane === a.pane);
      return { agent: a, name: a.pane_name || a.title || paneName(pane),  cwd: pane?.cwd ?? null, on: sp.find(s => s.id === a.space)?.machine ?? null, facts: undefined };
    });
    if (!this.rows.length) { this.note = "No agents are running"; return; }
    this.note = "";
    // What each machine's turn hook recorded as left running.
    this.background = new Map();
    for (const on of new Set(this.rows.map(r => r.on))) cx.spawn(async cx => {
      const where = await homeOf(on);
      const text = where ? await readTextFile(`${where}/.claude/run/herdr-recent/background.json`, { on }).catch(() => null) : null;
      try { this.background.set(on, JSON.parse(text ?? "{}")); } catch { this.background.set(on, {}); }
      cx.notify();
    });
    // One read per repository folder; each row fills in as its repository is read.
    const byFolder = new Map();
    for (const r of this.rows) if (r.cwd) { const k = `${r.on ?? ""}|${r.cwd}`; if (!byFolder.has(k)) byFolder.set(k, []); byFolder.get(k).push(r); }
    for (const r of this.rows) if (!r.cwd) r.facts = null;
    for (const group of byFolder.values()) {
      cx.spawn(async cx => {
        const facts = await repoFacts(group[0].cwd, group[0].on).catch(() => null);
        for (const r of group) r.facts = facts;
        cx.notify();
      });
    }
  }

  // Shows the agent, then opens Review in its space: Review takes the focused agent's folder.
  open(row, cx) {
    run("space.select", { id: row.agent.space });
    run("tab.select", { id: row.agent.tab });
    run("pane.focus", { pane: row.agent.pane });
    // Review opens before this dialog closes: a task left waiting here would be dropped with it.
    if (row.facts) run("mod.open", { name: "review" });
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  render() {
    const t = theme(), colour = { working: t.working, blocked: t.blocked, done: t.done, idle: t.dim };
    const cell = (w, text, color = t.muted) => div().w(w).flex_none().truncate().text_color(color).child(text);
    const head = h_flex().h(26).px(12).gap(10).items_center().text_size(11.5).text_color(t.dim).border_b(1).border_color(t.border)
      .child(cell(150, "Agent", t.dim)).child(cell(110, "Space", t.dim)).child(cell(110, "Branch", t.dim))
      .child(cell(150, "Changed", t.dim)).child(cell(110, "Last turn", t.dim)).child(cell(120, "Running", t.dim)).child(div().flex_1().child("Notes"));
    const rows = this.rows.map((r, i) => {
      const f = r.facts, wait = f === undefined;
      // Something still running after the agent stopped is the one case that needs a look: it gets the blocked colour.
      const going = this.background?.has(r.on) ? runningOf(r.agent, this.background.get(r.on)) : null;
      const left = going?.any && (r.agent.status === "idle" || r.agent.status === "done");
      return h_flex().id(`agent-${i}`).h(30).px(12).gap(10).items_center().text_size(12.5).rounded(6).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.open(r, cx))
        .child(h_flex().w(150).flex_none().gap(6).items_center()
          .child(div().w(8).h(8).flex_none().rounded(4).bg(colour[r.agent.status] ?? t.dim))
          .child(div().min_w(0).truncate().text_color(t.foreground).child(r.name)))
        .child(cell(110, r.agent.space_name))
        .child(cell(110, wait ? "…" : f ? (f.branch || "detached") : "not in git", f ? t.accent : t.dim))
        .child(cell(150, wait || !f ? "" : f.changed === null ? "no base found" : `${f.changed} file${f.changed === 1 ? "" : "s"}${f.base ? ` vs ${f.base}` : ""}`))
        // The hook keeps one turn per repository: it shows on the row of the agent that had it.
        .child(cell(110, wait || !f ? "" : !f.turn ? "none saved" : !mine(r.agent, f.turn.by) ? "another agent's" : `${f.turn.files} file${f.turn.files === 1 ? "" : "s"} · ${clock(f.turn.at)}`))
        .child(div().id(`running-${i}`).w(120).flex_none().truncate().text_color(left ? t.blocked : going?.any ? t.muted : t.dim)
          .when(Boolean(going), el => el.tooltip(going.tip)).child(going ? going.text : "…"))
        .child(div().flex_1().truncate().text_color(f?.notes ? t.blocked : t.dim).child(wait || !f ? "" : f.notes === null ? "" : f.notes ? `${f.notes} not sent` : "none"));
    });
    return page(v_flex(), t).size_full()
      .child(h_flex().h(36).px(12).items_center().text_size(13).child("Agents: what each one changed")
        .child(div().flex_1()).child(div().text_size(11.5).text_color(t.dim).child("Click a row: Review in that space")))
      .child(head)
      .child(this.note ? div().p(16).text_size(13).text_color(t.dim).child(this.note)
        : v_flex().id("agents-rows").flex_1().min_h(0).overflow_y_scrollbar().p(4).children(rows));
  }
}

guard(AgentsOverview);
