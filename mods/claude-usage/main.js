// The details behind the tab row's usage chip, as a dialog: Claude Code's plan limits and when they reset, the
// sessions with their model, effort and context, and the tokens used by window, model, day and project.
// The limits and sessions come from Claude Code's status line input, saved by the kit's statusline.py; the tokens
// are added up from the session transcripts by usage.py (in this folder), which this mod runs.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, watchFolder, readTextFile, theme, props, appHome, closeOverlay, checking, window } from "herdr";
import { DIR, readJson, usageSet, usageStatus, limits, session, heat, bar, left, clock, pctText } from "./chip.js";

// The kit's version, as its installer recorded it, and where the releases are to compare with.
const RELEASES = "https://github.com/o-humeniuk/herdr-ide-kit/releases";
const kitVersion = async () => { try { return JSON.parse(await readTextFile(`${appHome()}/herdr-ide-kit.json`) ?? "null"); } catch { return null; } };

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
}
const count = n => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
const sum = models => Object.values(models ?? {}).reduce((total, c) => total.map((v, i) => v + c[i]), [0, 0, 0, 0, 0]);
// What a request costs most of: everything but the cache reads.
const fresh = c => c[0] + c[1] + c[2];
const folder = path => (path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? "";

export default class ClaudeUsage extends View {
  init(_props, cx) {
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
    usageSet(await readJson("status.json") ?? usageStatus());
    this.usage = await readJson("usage.json") ?? this.usage;
    cx.notify();
  }

  // Adds up the tokens again; the result arrives through the folder watch.
  count(cx) {
    if (this.busy) return;
    this.busy = true; this.error = "";
    cx.spawn(async cx => {
      const python = window()?.platform === "windows" ? "python" : "python3";
      try {
        const r = await exec(python, ["-I", `${appHome()}/mods/claude-usage/usage.py`], { timeout: 120000 });
        if (r.code !== 0) this.error = (r.stderr || "the token count failed").trim().split("\n").pop();
      } catch (e) { this.error = `Cannot run ${python}: ${e}`; }
      this.busy = false;
      await this.load(cx);
    });
    cx.notify();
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
    const list = Object.values(usageStatus()?.sessions ?? {}).filter(s => s && typeof s.at === "number").sort((a, b) => b.at - a.at).slice(0, 6);
    const front = session();
    if (!list.length) return div().flex_none().text_color(t.dim).child("No session has reported yet");
    return v_flex().flex_none().children(list.map((s, i) => {
      const context = typeof s.context === "number" ? s.context : null;
      return h_flex().h(26).gap(10).items_center().when(i > 0, el => el.border_t(1).border_color(t.border))
        .child(div().size(6).flex_none().rounded(3).bg(s === front ? t.accent : t.border))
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
    const { five, seven, at } = limits(), usage = this.usage, w = usage?.windows;
    const button = (id, label, act) => h_flex().id(id).px(8).h(24).flex_none().rounded(6).items_center().cursor_pointer().text_size(12).text_color(t.muted).hover(s => s.bg(t.hover)).on_click(act).child(label);
    const models = Object.entries(w?.d7?.models ?? {}).sort((a, b) => fresh(b[1]) - fresh(a[1])).map(([name, c]) => [name.replace(/^claude-/, ""), c]);
    return v_flex().id("claude-usage-details").track_focus(this.handle).on_key_down(e => { if (e.key === "escape") closeOverlay(props()?.overlay); }).size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().h(44).flex_none().px(16).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().font_semibold().child("Claude usage"))
        .child(div().flex_1().min_w(0).truncate().pl(8).text_size(12).text_color(this.error ? t.blocked : t.dim)
          .child(this.error || (this.busy ? "counting tokens…" : usage ? `tokens counted ${ago(usage.at)}` : "")))
        .child(button("usage-refresh", "Refresh", (_e, cx) => this.count(cx)))
        .child(button("usage-close", "✕", () => closeOverlay(props()?.overlay))))
      .child(v_flex().id("claude-usage-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(14).gap(8)
        .child(this.section("Plan limits", t))
        .child(this.limitRow("5-hour session", five, t))
        .child(this.limitRow("7 days", seven, t))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(at
          ? `As Claude Code reported ${ago(at)}. It reports with every reply, so the numbers stand still while no session is working.`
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
          .child(div().flex_none().pt(4).text_size(11.5).text_color(t.dim).child(`Counted from ${usage.transcripts} Claude Code transcripts on this computer. Cache reads are listed apart: they weigh least.`)))
        .when(!usage, el => el.child(div().flex_none().pt(8).text_color(t.dim).child(this.busy ? "Counting tokens for the first time…" : "No token count yet"))))
      .child(h_flex().h(32).flex_none().px(16).gap(6).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(this.kit === undefined ? ""
          : this.kit?.version ? `Herdr IDE kit ${this.kit.version}${this.kit.installed ? ` · installed ${this.kit.installed}` : ""}`
          : "Herdr IDE kit · version not recorded (installed before 1.4.0)"))
        .child(button("kit-releases", "Releases", (_e, cx) => cx.open_url(RELEASES))));
  }
}
