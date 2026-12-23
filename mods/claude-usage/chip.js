// The plan limits of the agent in front (Claude Code or Codex) as a chip for the tab row, left of the Files button: its
// icon, and the 5-hour and 7-day limits, each a small bar running from green to red. The model and effort of its session
// are in the tooltip. A click opens the details.
// Shared by the claude-usage mod and the tab row: the kit copies this file into its copy of the tab row.
import { div, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { readTextFile, watchFolder, home, run, checking, focused, panes, agents } from "herdr";
import { theme, pill, num } from "./style.js";

export const DIR = () => `${home()}/.claude/run/herdr-usage`;
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// What was saved last per agent: Claude Code's by its status line command, Codex's by the turn hook, in one form. Module
// state: every copy of the view shows the same.
export const AGENTS = { claude: { name: "Claude", full: "Claude Code", file: "status.json", tokens: "usage.json", icon: "icons/claude.svg" },
  codex: { name: "Codex", full: "Codex", file: "codex.json", tokens: "codex-usage.json", icon: "icons/codex.svg" } };
const status = { claude: null, codex: null };
export const usageStatus = agent => status[agent];
export async function readJson(name) {
  try { return JSON.parse(await readTextFile(`${DIR()}/${name}`) ?? "null"); } catch { return null; }
}

// What the chip draws of it: the times and how full a context is change with every message, and it shows neither.
let seen = "";
const drawn = () => JSON.stringify([status, (status.codex?.at ?? 0) > (status.claude?.at ?? 0)], (k, v) => k === "at" || k === "context" ? undefined : v);

export async function usageRead() {
  for (const agent of Object.keys(AGENTS)) status[agent] = await readJson(AGENTS[agent].file) ?? status[agent];
  // What usage.py found in Codex's transcripts fills in what its hooks have not told: the newer limits count.
  const read = (await readJson(AGENTS.codex.tokens))?.status, told = status.codex;
  if (read) status.codex = { ...((read.at ?? 0) > (told?.at ?? 0) ? { at: read.at, rate_limits: read.rate_limits } : { at: told?.at, rate_limits: told?.rate_limits }),
    sessions: { ...read.sessions, ...told?.sessions } };
  seen = drawn();
}

// Keeps the status fresh for the view that called it: on every change of the folder, and once a minute for the clock.
export function usageStart(cx) {
  if (checking()) return;
  let shown = "";
  cx.spawn(async cx => {
    for (let first = true; ; first = false) {
      // Another view may have read the change first: each compares with what it drew itself.
      await usageRead();
      if (first || seen !== shown) { shown = seen; cx.notify(); }
      try { await watchFolder(DIR()); } catch { await cx.sleep(15000); }
    }
  });
  cx.timer.every(60000, cx => cx.notify());
}

// The look's green at 0, its orange in the middle, its red at 1, and what lies between.
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
export function heat(share, t = theme()) {
  const at = Math.min(1, Math.max(0, share)) * 2, [a, b] = at < 1 ? [t.done, t.working] : [t.working, t.blocked], k = at < 1 ? at : at - 1;
  const from = rgb(a), to = rgb(b);
  return "#" + from.map((v, i) => Math.round(v + (to[i] - v) * k).toString(16).padStart(2, "0")).join("");
}

// One window of the plan: how much is used, and when it starts over. A window whose reset time has passed is empty.
function limit(w) {
  if (!w || typeof w.used_percentage !== "number") return null;
  const reset = typeof w.resets_at === "number" && w.resets_at > 0 ? w.resets_at : null;
  return reset !== null && reset * 1000 <= Date.now() ? { pct: 0, reset: null } : { pct: Math.max(0, Math.min(100, w.used_percentage)), reset, reached: Boolean(w.reached) || w.used_percentage >= 100 };
}
export const limits = agent => { const s = status[agent]; return { five: limit(s?.rate_limits?.five_hour), seven: limit(s?.rate_limits?.seven_day), at: s?.at ?? null }; };

export const kindOf = pane => { const what = `${pane?.app ?? ""} ${pane?.program?.key ?? ""}`; return /codex/i.test(what) ? "codex" : /claude/i.test(what) ? "claude" : null; };
// The agent's pane in front: the focused terminal's, else (a viewer, Review or a plain shell is in front) the one of the
// shown space that changed last.
export function frontPane() {
  try {
    const at = focused(), all = panes(), own = at?.terminal ? all.find(p => p.terminal === at.terminal) : null;
    if (kindOf(own)) return own;
    return agents().filter(a => a.space === at?.space).sort((a, b) => b.seq - a.seq).map(a => all.find(p => p.pane === a.pane)).find(kindOf) ?? null;
  } catch { return null; }
}
// The agent whose limits show: the one in front, else the one of the session named below, else the one
// that reported last.
export function frontAgent() {
  return kindOf(frontPane()) ?? session()?.agent ?? ((status.codex?.at ?? 0) > (status.claude?.at ?? 0) ? "codex" : "claude");
}

// The session to name (of one agent, or of all): the latest one working in the focused terminal's folder, else the
// latest of all.
export function session(agent = null) {
  const list = Object.keys(AGENTS).filter(a => !agent || a === agent)
    .flatMap(a => Object.values(status[a]?.sessions ?? {}).map(x => x && { ...x, agent: a })).filter(x => x && typeof x.at === "number");
  if (!list.length) return null;
  const norm = p => (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  let cwd = "";
  const terminal = frontPane()?.terminal ?? null;
  try { cwd = norm(focused()?.cwd); } catch { }
  // The session of the focused agent's terminal (the status line records it), else the latest one in its folder.
  const mine = terminal ? list.filter(x => x.terminal === terminal) : [];
  if (mine.length) return mine.reduce((a, b) => b.at > a.at ? b : a);
  const here = cwd ? list.filter(x => norm(x.cwd) === cwd || norm(x.project) === cwd) : [];
  return (here.length ? here : list).reduce((a, b) => b.at > a.at ? b : a);
}
// "Fable 5.2 · high"
export function sessionText(one) {
  return one ? [one.model, one.effort].filter(Boolean).join(" · ") : "";
}

const two = n => String(n).padStart(2, "0");
// "2h 10m", "45m", "3d 4h": the time until `reset` (epoch seconds).
export function left(reset) {
  if (!reset) return "";
  const s = Math.max(0, reset - Date.now() / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${two(m)}m` : `${Math.max(1, m)}m`;
}
// "14:30" today, else "Thu 09:00".
export function clock(reset) {
  const at = new Date(reset * 1000), time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return at.toDateString() === new Date().toDateString() ? time : `${WEEKDAY[at.getDay()]} ${time}`;
}
export const pctText = pct => `${Math.round(pct)}%`;

// A bar of `cells` pieces, each colored by its place from green to red, lit up to `pct`.
export function bar(pct, cells, width, height, t) {
  const lit = pct <= 0 ? 0 : Math.max(1, Math.round(pct / 100 * cells));
  const piece = i => div().flex_1().h(height).rounded(1).bg(i < lit ? heat(i / (cells - 1), t) : t.border);
  return h_flex().gap(1).items_center().when(width > 0, el => el.w(width).flex_none()).when(!width, el => el.flex_1().min_w(0))
    .children(Array.from({ length: cells }, (_x, i) => piece(i)));
}

// The chip's widths, widest first: with the two bars, with the two numbers alone. The agent's icon is in both.
const BARS = 252, NUMBERS = 164;
// The widest chip that fits into `room` px, 0 for none.
export function usageWidth(room) {
  return room >= BARS ? BARS : room >= NUMBERS ? NUMBERS : 0;
}

function hint(agent, five, seven, one) {
  const part = (name, w) => w ? `${name} ${pctText(w.pct)}${w.reset ? `, resets in ${left(w.reset)} (${clock(w.reset)})` : ""}` : `${name}: no data`;
  if (!five && !seven) return `${AGENTS[agent].name} usage: no limits yet. They come with a reply in a ${AGENTS[agent].full} session.${one ? `  ·  ${sessionText(one)}` : ""}`;
  return [AGENTS[agent].name, sessionText(one), part("5-hour", five), part("7 days", seven)].filter(Boolean).join("  ·  ");
}

// `width` is one of usageWidth's; `stop` keeps a press from dragging the window.
export function usageChip(width, _t, stop) {
  const t = theme(), agent = frontAgent(), { five, seven } = limits(agent), one = session(agent);
  const meter = (label, w) => h_flex().flex_none().gap(5).items_center()
    .child(div().w(14).flex_none().text_size(10.5).text_color(t.dim).child(label))
    .when(width >= BARS, el => el.child(w ? bar(w.pct, 10, 40, 5, t) : div().w(40).flex_none().h(5).rounded(1).bg(t.border)))
    .child(num(div().w(32).flex_none(), t).text_size(12).font_medium().text_color(w ? heat(w.pct / 100, t) : t.dim).child(w ? pctText(w.pct) : "–"));
  return pill(h_flex(), false, t).id("claude-usage-chip").h(28).w(width - 8).mr(8).px(8).gap(10).flex_none().items_center().justify_center().cursor_pointer()
    .text_size(12).hover(s => s.bg(t.hover)).tooltip(hint(agent, five, seven, one))
    .on_mouse_down("left", stop).on_click(() => run("mod.open", { name: "claude-usage" }))
    .child(image(AGENTS[agent].icon).size(16).flex_none())
    .child(meter("5h", five))
    .child(meter("7d", seven));
}
