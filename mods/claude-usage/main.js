// The details behind the tab row's usage chip, as a dialog: the plan limits of Claude Code or Codex and when they reset, the
// sessions with their model, effort and context, and the tokens used by window, model, day and project.
// The limits and sessions come from Claude Code's status line input, saved by the kit's statusline.py, and from Codex's
// transcript, saved by its turn hook; the tokens are added up from the session transcripts by usage.py (in this folder), which this mod runs.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, watchFolder, readTextFile, props, appHome, closeOverlay, checking, window, focused, panes, hc } from "herdr";
import { AGENTS, DIR, readJson, usageRead, usageStatus, limits, session, frontAgent, heat, left, clock, pctText, kindOf } from "./chip.js";
import { theme, page, card, pill, num, guard } from "./style.js";

// The kit's version, as its installer recorded it, and where the releases are to compare with.
const RELEASES = "https://github.com/o-humeniuk/herdr-ide-kit/releases";
const kitVersion = async () => { try { return JSON.parse(await readTextFile(`${appHome()}/herdr-ide-kit.json`) ?? "null"); } catch { return null; } };

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
}
// What Claude Code's /model and /effort take; Codex's models and levels come from its own list (usage.py).
const WIDTH = 640; // the dialog's, as mod.json has it
const CLAUDE_MODELS = [["opus", "Opus"], ["sonnet", "Sonnet"], ["fable", "Fable"], ["haiku", "Haiku"]].map(([id, name]) => ({ id, name }));
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const count = n => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const sum = models => Object.values(models ?? {}).reduce((total, c) => total.map((v, i) => v + c[i]), [0, 0, 0, 0, 0]);
// What a request costs most of: everything but the cache reads.
const fresh = c => c[0] + c[1] + c[2];
const folder = path => (path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? "";

export default class ClaudeUsage extends View {
  init(_props, cx) {
    // Opened on the agent in front; the buttons in the header switch.
    this.agent = frontAgent();
    // The terminal the dialog was opened over: its session is the one whose model and effort can be changed here. What
    // was picked stays marked until the session reports again.
    try { this.terminal = focused()?.terminal ?? null; } catch { this.terminal = null; }
    this.picked = null; this.sending = false; this.said = "";
    // The list open under the session (its models or its efforts), and the view of the tokens.
    this.choosing = null; this.view = "total";
    this.usage = null; this.busy = false; this.error = ""; this.kit = undefined;
    // The keyboard comes here so Esc closes it, as in the kit's other dialogs; once more when the dialog has settled.
    this.handle = cx.focus_handle(); this.handle.focus(); cx.timer.after(600, () => this.handle.focus());
    cx.spawn(async cx => { this.kit = await kitVersion(); cx.notify(); });
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        await this.load(cx);
        try { await watchFolder(DIR()); } catch { await cx.sleep(15000); }
      }
    });
    // The time left moves on its own.
    cx.timer.every(30000, cx => cx.notify());
    this.count(cx);
  }

  async load(cx) {
    const agent = this.agent;
    await usageRead();
    const usage = await readJson(AGENTS[agent].tokens);
    if (agent !== this.agent) return;
    this.usage = usage ?? this.usage;
    cx.notify();
  }

  show(agent, cx) {
    if (agent === this.agent) return;
    this.agent = agent; this.usage = null; this.said = ""; this.choosing = null;
    cx.spawn(async cx => { await this.load(cx); this.count(cx); });
    cx.notify();
  }

  // Adds up the tokens again; the result arrives through the folder watch.
  count(cx) {
    // Asked for the other agent while one is counted: counted after it.
    if (this.busy) { this.again = true; return; }
    this.busy = true; this.again = false; this.error = "";
    cx.spawn(async cx => {
      const python = window()?.platform === "windows" ? "python" : "python3";
      try {
        const r = await exec(python, ["-I", `${appHome()}/mods/claude-usage/usage.py`, "--agent", this.agent], { timeout: 120000 });
        if (r.code !== 0) this.error = (r.stderr || "the token count failed").trim().split("\n").pop();
      } catch (e) { this.error = `Cannot run ${python}: ${e}`; }
      this.busy = false;
      await this.load(cx);
      if (this.again) this.count(cx);
    });
    cx.notify();
  }

  // The agent's pane the dialog was opened over, while it is one of the shown kind.
  pane() {
    const pane = this.terminal ? panes().find(p => p.terminal === this.terminal) : null;
    return pane && kindOf(pane) === this.agent ? pane : null;
  }

  // Types the agent's own command into its prompt. hc waits for a text the person has begun there, and types nothing
  // into a question the agent asks.
  change(what, value, cx) {
    const pane = this.pane();
    if (!pane || this.sending || pane.status === "blocked" || pane.status === "working") return;
    const text = this.agent === "codex" ? (what === "model" ? `/model ${value}` : `/model --reasoning=${value}`) : `/${what} ${value}`;
    this.sending = true; this.said = `Sending ${text}. It waits while you have a text begun in the prompt.`;
    cx.spawn(async cx => {
      try {
        const r = await hc(["send", pane.terminal, text]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "hc send failed").trim().split("\n").pop());
        const kept = this.picked?.terminal === pane.terminal ? this.picked : {};
        this.picked = { ...kept, terminal: pane.terminal, [what]: value, at: Date.now() };
        this.said = `Sent ${text}`;
      } catch (e) { this.said = `Not sent: ${String(e?.message ?? e).slice(0, 160)}`; }
      this.sending = false; cx.notify();
    });
    cx.notify();
  }

  // The session in front: its name, and its model and effort as pills. A press on one opens its choices below.
  current(t) {
    const pane = this.pane(), codex = this.agent === "codex", agent = AGENTS[this.agent];
    const one = Object.values(usageStatus(this.agent)?.sessions ?? {}).filter(s => s && pane && s.terminal === pane.terminal).sort((a, b) => b.at - a.at)[0] ?? (pane ? null : session(this.agent));
    const picked = pane && this.picked?.terminal === pane.terminal && this.picked.at > (one?.at ?? 0) ? this.picked : null;
    const models = codex ? this.usage?.models ?? [] : CLAUDE_MODELS;
    const is = m => picked?.model ? m.id === picked.model : codex ? one?.model === m.id : new RegExp(m.id, "i").test(one?.model ?? "");
    const model = models.find(is), effort = picked?.effort ?? one?.effort ?? null;
    const efforts = codex ? model?.efforts ?? models[0]?.efforts ?? [] : CLAUDE_EFFORTS;
    // Why they cannot be changed now, if so.
    const why = !pane ? `Open this window from a ${agent.full} terminal to change its model and effort`
      : pane.status === "blocked" ? `${agent.name} waits for your answer: answer it first`
      : pane.status === "working" ? `${agent.name} is working. Model and effort can be changed when its turn ends` : "";
    const tip = why || (codex ? "Changes this session only" : "Claude Code also keeps the choice as the default for new sessions (max effort: this session only)");
    const open = !why && this.choosing;
    const head = (what, text) => pill(h_flex(), open === what, t).id(`usage-${what}`).px(10).h(26).flex_none().items_center().text_size(12.5).tooltip(tip).when(Boolean(why), el => el.text_color(t.dim))
      .when(!why, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.choosing = this.choosing === what ? null : what; cx.notify(); }))
      .child(text);
    const choice = (what, id, name, on) => pill(h_flex(), on, t).id(`usage-${what}-${id}`).px(10).h(24).flex_none().items_center().text_size(12)
      .when(!this.sending, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.choosing = null; this.change(what, id, cx); })).child(name);
    const choices = open === "model" ? models.map(m => choice("model", m.id, m.name, m === model)) : open === "effort" ? efforts.map(e => choice("effort", e, e, e === effort)) : [];
    return card(v_flex(), t).flex_none().px(12).py(9).gap(8)
      .child(h_flex().items_center().gap(6)
        .child(div().flex_none().pr(2).text_size(12).text_color(t.dim).child("Session"))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(one?.name || pane?.title || folder(one?.cwd) || "No session yet"))
        .when(models.length > 0, el => el.child(head("model", model?.name ?? picked?.model ?? one?.model ?? "Model")))
        .when(efforts.length > 0, el => el.child(head("effort", effort ?? "Effort"))))
      .when(Boolean(why), el => el.child(div().text_size(11.5).text_color(t.muted).child(`${why}.`)))
      .when(choices.length > 0, el => el.child(h_flex().flex_wrap().gap(4).children(choices)))
      .when(Boolean(this.said), el => el.child(div().text_size(11.5).text_color(t.muted).child(this.said)));
  }

  // One window of the plan: the share used, large, over a thin bar.
  limitCard(title, w, t) {
    const colour = w ? heat(w.pct / 100, t) : t.dim, inner = WIDTH / 2 - 14 - 4 - 26;
    return card(v_flex(), t).flex_1().min_w(0).px(12).py(10).gap(6)
      .child(h_flex().items_baseline().child(div().flex_1().text_size(12).text_color(t.muted).child(title))
        .child(div().text_size(11.5).text_color(t.dim).child(w?.reset ? `resets in ${left(w.reset)} · ${clock(w.reset)}` : "")))
      .child(num(div(), t).text_size(24).font_semibold().text_color(colour).child(w ? pctText(w.pct) : "–"))
      .child(div().h(4).w_full().rounded(2).bg(t.border).child(div().h_full().rounded(2).bg(colour).w(w ? Math.round(inner * w.pct / 100) : 0)));
  }

  sessions(t) {
    const list = Object.values(usageStatus(this.agent)?.sessions ?? {}).filter(s => s && typeof s.at === "number").sort((a, b) => b.at - a.at).slice(0, 5);
    const front = session(this.agent);
    if (!list.length) return null;
    return card(v_flex(), t).flex_none().px(12).py(4).children(list.map((s, i) => {
      const context = typeof s.context === "number" ? s.context : null, here = front && s.at === front.at && s.cwd === front.cwd;
      return h_flex().h(28).gap(10).items_center().text_size(12.5).when(i > 0, el => el.border_t(1).border_color(t.border))
        .child(div().flex_1().min_w(0).truncate().text_color(here ? t.foreground : t.muted).child(s.name || folder(s.project || s.cwd) || "session"))
        .child(div().w(150).flex_none().truncate().text_size(12).text_color(t.dim).child([s.model, s.effort].filter(Boolean).join(" · ")))
        .child(num(div(), t).w(44).flex_none().text_right().text_size(12).text_color(context === null ? t.dim : heat(context / 100, t)).tooltip("How full its context is").id(`usage-context-${i}`).child(context === null ? "" : `${Math.round(context)}%`))
        .child(div().w(68).flex_none().text_right().text_size(11.5).text_color(t.dim).child(ago(s.at)));
    }));
  }

  // The tokens, one view at a time.
  tokens(t) {
    const w = this.usage.windows;
    const tab = (id, label) => pill(h_flex(), this.view === id, t).id(`usage-view-${id}`).px(10).h(24).flex_none().items_center().cursor_pointer().text_size(12)
      .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.view = id; cx.notify(); }).child(label);
    const models = Object.entries(w?.d7?.models ?? {}).sort((a, b) => fresh(b[1]) - fresh(a[1])).map(([name, c]) => [name.replace(/^claude-/, ""), c]);
    const body = this.view === "models" ? this.table(models, t) : this.view === "days" ? this.days(t) : this.view === "projects" ? this.projects(t)
      : this.table([["5 hours", sum(w.h5?.models)], ["Today", sum(w.today?.models)], ["7 days", sum(w.d7?.models)]], t);
    return card(v_flex(), t).flex_none().px(12).py(9).gap(6)
      .child(h_flex().id("usage-tokens").items_center().gap(4).tooltip(`From ${this.usage.transcripts} ${AGENTS[this.agent].full} transcripts on this computer. Models, days and projects: the last 7 days.`)
        .child(div().flex_1().text_size(12).text_color(t.muted).child("Tokens"))
        .child(tab("total", "Total")).child(tab("models", "Models")).child(tab("days", "Days")).child(tab("projects", "Projects")))
      .child(body);
  }

  table(rows, t) {
    const cell = (text, head) => (head ? div() : num(div(), t)).w(78).flex_none().text_right().text_size(head ? 11 : 12.5).text_color(head ? t.dim : t.foreground).child(text);
    const line = (name, c, head) => h_flex().h(head ? 20 : 26).flex_none().items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(name))
      .children(head ? c.map(text => cell(text, true)) : [count(c[0]), count(c[1]), count(c[2]), count(c[3]), String(c[4])].map(text => cell(text, false)));
    return v_flex().flex_none()
      .child(line("", ["Input", "Output", "Cache write", "Cache read", "Messages"], true))
      .children(rows.map(([name, c]) => line(name, c, false).border_t(1).border_color(t.border)));
  }

  days(t) {
    const days = this.usage.days ?? [], top = Math.max(1, ...days.map(d => fresh(d.counts)));
    return h_flex().flex_none().h(98).gap(10).items_end()
      .children(days.map(d => v_flex().flex_1().items_center().justify_end().gap(3)
        .child(num(div(), t).text_size(11).text_color(t.muted).child(fresh(d.counts) ? count(fresh(d.counts)) : ""))
        .child(div().w_full().h(Math.max(2, Math.round(54 * fresh(d.counts) / top))).rounded(3).bg(fresh(d.counts) ? t.accent : t.border))
        .child(div().text_size(11).text_color(t.dim).child(d.day))));
  }

  projects(t) {
    const list = (this.usage.projects ?? []).slice(0, 6), top = Math.max(1, ...list.map(([, c]) => fresh(c)));
    return v_flex().flex_none().children(list.map(([name, c], i) => h_flex().h(26).gap(10).items_center().when(i > 0, el => el.border_t(1).border_color(t.border))
      .child(div().w(200).flex_none().truncate().text_size(12.5).text_color(t.muted).child(name))
      .child(h_flex().flex_1().min_w(0).child(div().h(4).rounded(2).bg(t.accent).w(Math.max(2, Math.round(260 * fresh(c) / top)))))
      .child(num(div(), t).w(60).flex_none().text_right().text_size(12.5).child(count(fresh(c))))));
  }

  render() {
    const t = theme();
    const agent = AGENTS[this.agent], { five, seven, at } = limits(this.agent), usage = this.usage;
    const quiet = (id, label, tip, act) => h_flex().id(id).px(8).h(26).flex_none().rounded(7).items_center().cursor_pointer().text_size(12).text_color(t.muted).hover(s => s.bg(t.hover)).tooltip(tip).on_click(act).child(label);
    const note = this.error || (at ? "" : this.agent === "codex" ? "No limits yet: Codex reports them with a reply, to ChatGPT plans only. None of its sessions of the last week on this computer has any."
      : "No limits yet: Claude Code reports them with a reply, to subscription accounts only.");
    // The limit that holds the agent up: the later one when both are reached.
    const full = [five, seven].filter(w => w?.reached && w.reset).sort((a, b) => b.reset - a.reset)[0];
    return page(v_flex(), t).id("claude-usage-details").track_focus(this.handle).on_key_down(e => { if (e.key === "escape") closeOverlay(props()?.overlay); }).size_full().min_h(0).text_size(13)
      .child(h_flex().h(48).flex_none().px(14).gap(4).items_center()
        .children(Object.entries(AGENTS).map(([id, a]) => pill(h_flex(), this.agent === id, t).id(`usage-agent-${id}`).px(10).h(28).gap(7).flex_none().items_center().cursor_pointer().text_size(12.5)
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.show(id, cx)).child(image(a.icon).size(14).flex_none()).child(a.name)))
        .child(div().flex_1().min_w(0).truncate().text_right().pr(4).text_size(11.5).text_color(t.dim).child(this.busy ? "counting…" : at ? ago(at) : ""))
        .child(quiet("usage-refresh", "Refresh", "Count the tokens again. The limits come from the agent with its replies.", (_e, cx) => this.count(cx)))
        .child(quiet("usage-close", "✕", "Close (Esc)", () => closeOverlay(props()?.overlay))))
      .child(v_flex().id("claude-usage-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).pb(8).gap(8)
        .child(this.current(t))
        .child(h_flex().flex_none().gap(8).child(this.limitCard("5 hours", five, t)).child(this.limitCard("7 days", seven, t)))
        .when(Boolean(full), el => el.child(h_flex().flex_none().px(2).gap(8).items_center().text_size(12.5)
          .child(div().size(7).flex_none().rounded(4).bg(t.blocked)).child(`${agent.name}'s limit is reached. It works again at ${clock(full?.reset)}, in ${left(full?.reset)}.`)))
        .when(Boolean(note), el => el.child(div().flex_none().px(2).text_size(11.5).text_color(this.error ? t.blocked : t.dim).child(note)))
        .children([this.sessions(t)].filter(Boolean))
        .children(usage ? [this.tokens(t)] : [])
        .when(!usage && this.busy, el => el.child(div().flex_none().px(2).text_size(11.5).text_color(t.dim).child("Counting tokens for the first time…"))))
      .child(h_flex().h(28).flex_none().px(14).pb(4).items_center().text_size(11).text_color(t.dim)
        .child(div().id("kit-releases").cursor_pointer().hover(s => s.text_color(t.foreground)).tooltip("Open the kit's releases")
          .on_click((_e, cx) => cx.open_url(RELEASES)).child(this.kit === undefined ? "" : `Herdr IDE kit ${this.kit?.version ?? "· version not recorded"}`)));
  }
}

guard(ClaudeUsage);
