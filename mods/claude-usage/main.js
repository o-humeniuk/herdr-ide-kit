// The details behind the tab row's usage chip, as a dialog: the plan limits of Claude Code or Codex and when they reset, the
// sessions with their model, effort and context, and the tokens used by window, model, day and project.
// The limits and sessions come from Claude Code's status line input, saved by the kit's statusline.py, and from Codex's
// transcript, saved by its turn hook; the tokens are added up from the session transcripts by usage.py (in this folder), which this mod runs.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, watchFolder, readTextFile, theme, props, appHome, closeOverlay, checking, window, focused, panes, hc } from "herdr";
import { AGENTS, DIR, readJson, usageRead, usageStatus, limits, session, frontAgent, heat, bar, left, clock, pctText, kindOf } from "./chip.js";

// The kit's version, as its installer recorded it, and where the releases are to compare with.
const RELEASES = "https://github.com/o-humeniuk/herdr-ide-kit/releases";
const kitVersion = async () => { try { return JSON.parse(await readTextFile(`${appHome()}/herdr-ide-kit.json`) ?? "null"); } catch { return null; } };

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
}
// What Claude Code's /model and /effort take; Codex's models and levels come from its own list (usage.py).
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
    this.agent = agent; this.usage = null; this.said = "";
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

  // The session in front: its model and effort, each a row of buttons.
  current(t) {
    const pane = this.pane(), codex = this.agent === "codex", agent = AGENTS[this.agent];
    const one = Object.values(usageStatus(this.agent)?.sessions ?? {}).filter(s => s && pane && s.terminal === pane.terminal).sort((a, b) => b.at - a.at)[0] ?? (pane ? null : session(this.agent));
    const picked = pane && this.picked?.terminal === pane.terminal && this.picked.at > (one?.at ?? 0) ? this.picked : null;
    const models = codex ? this.usage?.models ?? [] : CLAUDE_MODELS;
    const is = m => picked?.model ? m.id === picked.model : codex ? one?.model === m.id : new RegExp(m.id, "i").test(one?.model ?? "");
    const model = models.find(is), effort = picked?.effort ?? one?.effort ?? null;
    const efforts = codex ? model?.efforts ?? models[0]?.efforts ?? [] : CLAUDE_EFFORTS;
    const off = !pane || this.sending || pane.status === "blocked" || pane.status === "working";
    const pick = (what, id, name, on) => h_flex().id(`usage-${what}-${id}`).px(8).h(24).flex_none().rounded(6).items_center().text_size(12)
      .text_color(on ? t.foreground : off ? t.dim : t.muted).when(on, el => el.bg(t.selected))
      .when(!off, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.change(what, id, cx))).child(name);
    const row = (label, items) => h_flex().flex_none().items_start().gap(8)
      .child(div().w(52).flex_none().pt(4).text_size(12).text_color(t.dim).child(label))
      .child(h_flex().flex_1().min_w(0).flex_wrap().gap(4).children(items));
    const note = this.said || (!pane ? `Open this window from a ${agent.full} terminal to change them.`
      : pane.status === "blocked" ? `${agent.name} waits for your answer: answer it first.`
      : pane.status === "working" ? `${agent.name} is working: they can be changed when its turn ends.`
      : codex ? "Changes this session only." : "Claude Code also keeps the choice as the default for new sessions (max effort: this session only).");
    return v_flex().flex_none().gap(6)
      .child(div().flex_none().truncate().font_medium().child([one?.name || pane?.title || folder(one?.cwd), one?.model ?? "model not reported yet", one?.effort].filter(Boolean).join(" · ")))
      .when(models.length > 0, el => el.child(row("Model", models.map(m => pick("model", m.id, m.name, m === model)))))
      .when(efforts.length > 0, el => el.child(row("Effort", efforts.map(e => pick("effort", e, e, e === effort)))))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(note));
  }

  section(title, t) { return div().flex_none().pt(8).text_size(11).font_semibold().text_color(t.dim).child(title.toUpperCase()); }

  limitRow(title, w, t) {
    return v_flex().flex_none().gap(5)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_none().font_medium().child(title))
        .child(div().flex_1())
        .child(div().flex_none().text_size(12).text_color(t.dim).child(w ? (w.reset ? `resets in ${left(w.reset)} · ${clock(w.reset)}` : "a new window: nothing used yet") : "no data"))
        .child(div().w(52).flex_none().text_right().text_size(15).font_semibold().text_color(w ? heat(w.pct / 100) : t.dim).child(w ? pctText(w.pct) : "–")))
      .child(h_flex().child(w ? bar(w.pct, 50, 0, 8, t) : div().flex_1().h(8).rounded(2).bg(t.border)));
  }

  sessions(t) {
    const list = Object.values(usageStatus(this.agent)?.sessions ?? {}).filter(s => s && typeof s.at === "number").sort((a, b) => b.at - a.at).slice(0, 6);
    const front = session(this.agent);
    if (!list.length) return div().flex_none().text_color(t.dim).child("No session has reported yet");
    return v_flex().flex_none().children(list.map((s, i) => {
      const context = typeof s.context === "number" ? s.context : null;
      return h_flex().h(26).gap(10).items_center().when(i > 0, el => el.border_t(1).border_color(t.border))
        .child(div().size(6).flex_none().rounded(3).bg(front && s.at === front.at && s.cwd === front.cwd ? t.accent : t.border))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(s.name || folder(s.project || s.cwd) || "session"))
        .child(div().w(170).flex_none().truncate().text_size(12.5).text_color(t.muted).child([s.model, s.effort].filter(Boolean).join(" · ")))
        .child(div().w(96).flex_none().text_right().text_size(12).text_color(context === null ? t.dim : heat(context / 100)).child(context === null ? "" : `context ${Math.round(context)}%`))
        .child(div().w(70).flex_none().text_right().text_size(11.5).text_color(t.dim).child(ago(s.at)));
    }));
  }

  table(rows, t) {
    const cell = (text, head) => div().w(88).flex_none().text_right().text_size(head ? 11 : 12.5).text_color(head ? t.dim : t.foreground).child(text);
    const line = (name, c, head) => h_flex().h(head ? 22 : 26).flex_none().items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(head ? 11 : 12.5).text_color(head ? t.dim : t.foreground).child(name))
      .children(head ? c.map(text => cell(text, true)) : [count(c[0]), count(c[1]), count(c[2]), count(c[3]), String(c[4])].map(text => cell(text, false)));
    return v_flex().flex_none()
      .child(line("", ["Input", "Output", "Cache write", "Cache read", "Messages"], true))
      .children(rows.map(([name, c]) => line(name, c, false).border_t(1).border_color(t.border)));
  }

  days(t) {
    const days = this.usage.days ?? [], top = Math.max(1, ...days.map(d => fresh(d.counts)));
    return h_flex().flex_none().h(86).gap(10).items_end()
      .children(days.map(d => v_flex().flex_1().items_center().justify_end().gap(3)
        .child(div().text_size(10.5).text_color(t.muted).child(fresh(d.counts) ? count(fresh(d.counts)) : ""))
        .child(div().w_full().h(Math.max(2, Math.round(46 * fresh(d.counts) / top))).rounded(2).bg(fresh(d.counts) ? t.accent : t.border))
        .child(div().text_size(10.5).text_color(t.dim).child(d.day))));
  }

  projects(t) {
    const list = (this.usage.projects ?? []).slice(0, 6), top = Math.max(1, ...list.map(([, c]) => fresh(c)));
    return v_flex().flex_none().gap(2).children(list.map(([name, c]) => h_flex().h(22).gap(10).items_center()
      .child(div().w(210).flex_none().truncate().text_size(12.5).child(name))
      .child(h_flex().flex_1().min_w(0).child(div().h(5).rounded(2).bg(t.accent).w(Math.max(2, Math.round(300 * fresh(c) / top)))))
      .child(div().w(60).flex_none().text_right().text_size(12).text_color(t.muted).child(count(fresh(c))))));
  }

  render() {
    const t = theme();
    const agent = AGENTS[this.agent], { five, seven, at } = limits(this.agent), usage = this.usage, w = usage?.windows;
    const button = (id, label, act) => h_flex().id(id).px(8).h(24).flex_none().rounded(6).items_center().cursor_pointer().text_size(12).text_color(t.muted).hover(s => s.bg(t.hover)).on_click(act).child(label);
    const models = Object.entries(w?.d7?.models ?? {}).sort((a, b) => fresh(b[1]) - fresh(a[1])).map(([name, c]) => [name.replace(/^claude-/, ""), c]);
    return v_flex().id("claude-usage-details").track_focus(this.handle).on_key_down(e => { if (e.key === "escape") closeOverlay(props()?.overlay); }).size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().h(44).flex_none().px(16).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().font_semibold().child("Usage"))
        .children(Object.entries(AGENTS).map(([id, a]) => h_flex().id(`usage-agent-${id}`).px(8).h(24).gap(6).flex_none().rounded(6).items_center().cursor_pointer().text_size(12)
          .text_color(this.agent === id ? t.foreground : t.muted).when(this.agent === id, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.show(id, cx)).child(image(a.icon).size(14).flex_none()).child(a.name)))
        .child(div().flex_1().min_w(0).truncate().pl(8).text_size(12).text_color(this.error ? t.blocked : t.dim)
          .child(this.error || (this.busy ? "counting tokens…" : usage ? `tokens counted ${ago(usage.at)}` : "")))
        .child(button("usage-refresh", "Refresh", (_e, cx) => this.count(cx)))
        .child(button("usage-close", "✕", () => closeOverlay(props()?.overlay))))
      .child(v_flex().id("claude-usage-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(14).gap(8)
        .child(this.section(this.pane() ? "This session" : "Latest session", t))
        .child(this.current(t))
        .child(this.section("Plan limits", t))
        .child(this.limitRow("5-hour session", five, t))
        .child(this.limitRow("7 days", seven, t))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(at
          ? `As ${agent.full} reported ${ago(at)}. ${this.agent === "codex" ? "They are read at the end of each turn" : "It reports with every reply"}, so the numbers stand still while no session is working.`
          : this.agent === "codex" ? "No limits yet. They are read at the end of a Codex turn, with a ChatGPT plan only: send a message in any session (the kit's hooks must be trusted, see /hooks in Codex)."
          : "No limits yet. Claude Code reports them with a reply, to subscription accounts only: send a message in any session."))
        .child(this.section("Sessions", t))
        .child(this.sessions(t))
        .when(Boolean(usage), el => el
          .child(this.section("Tokens", t))
          .child(this.table([["This 5-hour window", sum(w.h5?.models)], ["Today", sum(w.today?.models)], ["Last 7 days", sum(w.d7?.models)]], t))
          .child(this.section("Last 7 days by model", t))
          .child(models.length ? this.table(models, t) : div().flex_none().text_color(t.dim).child("Nothing used"))
          .child(this.section("By day · input, output and cache writes", t))
          .child(this.days(t))
          .child(this.section("By project · last 7 days", t))
          .child(this.projects(t))
          .child(div().flex_none().pt(4).text_size(11.5).text_color(t.dim).child(`Counted from ${usage.transcripts} ${agent.full} transcripts on this computer. Cache reads are listed apart: they weigh least.`)))
        .when(!usage, el => el.child(div().flex_none().pt(8).text_color(t.dim).child(this.busy ? "Counting tokens for the first time…" : "No token count yet"))))
      .child(h_flex().h(32).flex_none().px(16).gap(6).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(this.kit === undefined ? ""
          : this.kit?.version ? `Herdr IDE kit ${this.kit.version}${this.kit.installed ? ` · installed ${this.kit.installed}` : ""}`
          : "Herdr IDE kit · version not recorded (installed before 1.4.0)"))
        .child(button("kit-releases", "Releases", (_e, cx) => cx.open_url(RELEASES))));
  }
}
