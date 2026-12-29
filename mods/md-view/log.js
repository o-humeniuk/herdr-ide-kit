// A log file in the viewer: its last lines read with tail (Herdr reads at most 1 MiB), then what is added to it,
// shown at the end until you scroll up. ERROR and WARN lines are coloured, a filter keeps the lines that hold its text,
// and a click on a stack frame ("at a.b.C.m(C.java:123)") opens that line of the code (frames.js).
import { div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, focused, window, shared, setShared, run, props } from "herdr";
import { gitTools, isFrameLine, parseFrame, resolveFrame, spaceDirs } from "./frames.js";
import { openFile, tabKey } from "./open.js";
import { core } from "./core.js";

// The machine the log is on, or null for this computer. There the system's own tail and wc read it.
const machine = () => props()?.on ?? null;
const tools = async () => machine() ? { tail: "tail", wc: "wc" } : gitTools();

export const isLogFile = path => /\.(log|out)$|\.log\.[\w.-]+$/i.test((path ?? "").split(/[\\/]/).pop());
// PART, PART_CHARS: how much is classified in one step (Herdr stops a long one). BEHIND: with more bytes than this waiting,
// the end is read again instead: `exec` returns 8 MiB at most, the worker's tail 4.
const PART = 5000, PART_CHARS = 200000, BEHIND = 4 << 20;
export const LOG_ROW = 20;
const FIRST = 5000, KEEP = 50000, CHAR = 7.55, WIDEST = 3000;

const kindOf = text => isFrameLine(text) ? "frame"
  : /\b(ERROR|FATAL|SEVERE)\b|^\s*Caused by:|^\S*(Exception|Error)\b/.test(text) ? "error"
  : /\bWARN(ING)?\b/.test(text) ? "warn" : "";

export function logInit(view) {
  view.log = { lines: [], shown: null, size: 0, rest: "", follow: true, busy: false, note: "Reading the end of the log…", tick: 0, widest: 0 };
  view.logScroll = VirtualListScrollHandle.new();
  view.logFilter = InputState.new({ placeholder: "Filter lines (Enter: next ERROR)" });
  view.logFilter.on("change", (_e, cx) => { filter(view); cx.notify(); });
  view.logFilter.on("submit", (_e, cx) => { nextError(view, cx); cx.notify(); });
}

export function filter(view) {
  const q = view.logFilter.value().trim().toLowerCase(), L = view.log;
  L.shown = q ? L.lines.map((l, i) => l.text.toLowerCase().includes(q) ? i : -1).filter(i => i >= 0) : null;
}

// The rows shown and the count of error lines, kept until the lines change: a log holds up to 50,000, too many to
// walk on every render. Lines are only added at the end and dropped from the start, so the first line and the
// count tell a change.
const counted = L => {
  if (L.counted?.first !== L.lines[0] || L.counted.n !== L.lines.length)
    L.counted = { first: L.lines[0], n: L.lines.length, all: null, errors: L.lines.reduce((n, l) => n + (l.kind === "error" ? 1 : 0), 0) };
  return L.counted;
};
const rows = L => {
  if (L.shown) return L.shown;
  const c = counted(L);
  return c.all ??= L.lines.map((_l, i) => i);
};

// Enter: the next ERROR line. Steps on from the one gone to last while the log has not scrolled since: near the end the
// scroll cannot move, so the offset alone would find the same line again.
function nextError(view, cx) {
  const L = view.log, list = rows(L), top = Math.round(view.logScroll.offset().y / LOG_ROW), s = L.stepped;
  const from = s && s.shown === L.shown && s.count === L.lines.length && (s.top === null || s.top === top) ? s.at : top;
  const at = list.findIndex((i, k) => k > from && L.lines[i].kind === "error");
  if (at < 0) return;
  L.follow = false; view.logScroll.scroll_to_item(at, "top");
  const mark = L.stepped = { shown: L.shown, count: L.lines.length, at, top: null };
  cx.spawn(async cx => { await cx.sleep(80); if (L.stepped === mark) mark.top = Math.round(view.logScroll.offset().y / LOG_ROW); });
}

// Takes in what was read, up to `size` of the file. The lines are made in parts beside the log and put in at once, with the
// new size: a step that is stopped leaves the log as it was, to be read again. The caller holds L.busy.
async function add(view, text, size, fresh, cx) {
  const L = view.log, parts = (fresh ? text : L.rest + text).replace(/\r/g, "").split("\n"), rest = parts.pop() ?? "";
  const from = Math.max(0, parts.length - KEEP), made = [];
  let widest = fresh ? 0 : L.widest, chars = 0;
  for (let i = from; i < parts.length; i++) {
    const p = parts[i];
    made.push({ text: p, kind: kindOf(p) });
    if (p.length > widest) widest = Math.min(WIDEST, p.length);
    chars += p.length;
    if (made.length % PART === 0 || chars > PART_CHARS) { chars = 0; await cx.sleep(1); }
  }
  L.lines = fresh ? made : L.lines.concat(made);
  L.rest = rest; L.widest = widest; L.size = size;
  if (L.lines.length > KEEP) L.lines.splice(0, L.lines.length - KEEP);
  filter(view);
  if (L.follow) view.logScroll.scroll_to_bottom();
}

// Reads the last lines again, from the start of what is shown. `skipped`: how many bytes were waiting, when too many.
export function loadLog(view, file, cx, skipped = 0) {
  const L = view.log;
  if (L.busy) return;
  L.busy = true;
  cx.spawn(async cx => {
    try {
      // The optional worker reads it without starting a program.
      const end = await core("tail", file, { lines: FIRST }, machine());
      if (end) { await add(view, end.text, end.size, true, cx); L.note = ""; return; }
      const t = await tools();
      if (!t) { L.note = "No tail here (Git for Windows has one): the log cannot be followed"; return; }
      const size = await sizeOf(t, file);
      if (size === null) { L.note = "This log is no longer available"; L.lines = []; filter(view); return; }
      const r = await exec(t.tail, ["-n", String(FIRST), "--", file], { on: machine(), timeout: 30000 });
      if (r.code !== 0) throw new Error(r.stderr || "tail failed");
      await add(view, r.stdout, size, true, cx);
      L.note = "";
    } catch (e) { L.note = `Cannot read this log: ${e?.message ?? e}`; }
    finally {
      L.busy = false; cx.notify();
      if (skipped && !L.note) view.say(`The log grew by ${Math.round(skipped / (1 << 20))} MB at once: these are its last lines`, cx);
    }
  });
}

async function sizeOf(t, file) {
  const r = await exec(t.wc, ["-c", "--", file], { on: machine(), timeout: 10000 }).catch(() => null);
  const n = r && r.code === 0 ? parseInt(r.stdout.trim(), 10) : NaN;
  return Number.isFinite(n) ? n : null;
}

// What was added since, or all again when the file got shorter (rotated or cleared). Without the worker each check starts
// a process (wc), so: each second while the tab is in front and the log grows, each 3 seconds once it has been quiet for half a
// minute, each 30 while the tab is not in front (it catches up when it comes back). A folder watch cannot stand in: on Windows a file that grows behind
// an open handle is reported late, if at all.
export function pollLog(view, file, cx) {
  const L = view.log;
  if (L.busy || !L.lines.length && L.note) return;
  const front = window()?.active !== false && focused()?.tab === shared("md-view")?.tabs?.[tabKey(file, machine())];
  const every = !front ? 30 : Date.now() - (L.grewAt ?? 0) > 30000 ? 3 : 1;
  if (++L.tick % every) return;
  L.busy = true;
  cx.spawn(async cx => {
    // Read from the end again: only once this check has let go of L.busy, which loadLog takes.
    let again = false, skipped = 0;
    try {
      const more = await core("tail", file, { from: L.size }, machine());
      if (more) {
        if (more.shorter) again = true;
        else if (more.all - L.size > BEHIND) { again = true; skipped = more.all - L.size; }
        else if (more.text) { L.grewAt = Date.now(); await add(view, more.text, more.size, false, cx); cx.notify(); }
        return;
      }
      const t = await tools(), size = t ? await sizeOf(t, file) : null;
      if (size === null || size === L.size) return;
      if (size < L.size) { again = true; return; }
      if (size - L.size > BEHIND) { again = true; skipped = size - L.size; return; }
      const r = await exec(t.tail, ["-c", `+${L.size + 1}`, "--", file], { on: machine(), timeout: 30000 });
      if (r.code === 0) { L.grewAt = Date.now(); await add(view, r.stdout, size, false, cx); cx.notify(); }
    } catch { /* tried again next tick */ }
    finally {
      L.busy = false;
      if (again) { L.grewAt = Date.now(); loadLog(view, file, cx, skipped); }
    }
  });
}

// A click on a line: a stack frame opens its code.
export function logClick(view, file, key, cx) {
  const line = view.log.lines[Number(key)];
  const frame = line ? parseFrame(line.text) : null;
  if (!frame) return;
  view.say("Looking for the code of this frame…", cx);
  const dir = file.replace(/\\/g, "/").replace(/\/[^/]*$/, ""), on = machine();
  cx.spawn(async cx => {
    try {
      const at = await resolveFrame(frame, spaceDirs([dir], on), on);
      if (at.path) { openFile(at.path, null, at.line, on ?? undefined); view.say(`${at.path.split("/").pop()}:${at.line}`, cx); }
      else if (at.several) { setShared("file-find.start", { mode: "file", query: frame.file, from: dir, on, scope: "all", at: Date.now() }); run("mod.open", { name: "file-find" }); view.say(`${at.several.length} files are named ${frame.file}`, cx); }
      else view.say(at.missing, cx);
    } catch (e) { view.say(String(e?.message ?? e), cx); }
  });
}

function lineEl(l, t, dark) {
  const color = l.kind === "error" ? t.ansi1 : l.kind === "warn" ? t.ansi3 : l.kind === "frame" ? t.dim : dark ? "#bcbec4" : t.foreground;
  const text = l.text.length > WIDEST ? l.text.slice(0, WIDEST) + "…" : l.text || " ";
  if (l.kind !== "frame") return div().h(LOG_ROW).flex_none().px(10).text_color(color).child(text);
  // The "File.java:123" of a frame as a link.
  const f = parseFrame(text), [a, b] = f?.at ?? [text.length, text.length];
  return h_flex().h(LOG_ROW).flex_none().px(10).text_color(color)
    .child(div().flex_none().child(text.slice(0, a))).child(div().flex_none().text_color(t.accent).child(text.slice(a, b))).child(div().flex_none().child(text.slice(b) || " "));
}

export function logPanel(view, file, t, dark, mono) {
  const L = view.log, list = rows(L), errors = counted(L).errors;
  const bar = h_flex().h(36).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
    .child(Input.new(view.logFilter).w(300).h(26).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
    .child(div().flex_1().text_size(12).text_color(t.dim).child(L.note || `${L.shown ? `${list.length} of ` : ""}${L.lines.length} lines · ${errors} with errors`))
    .child(view.button("md-log-follow", L.follow ? "Following the end" : "Follow", t, (_e, cx) => { L.follow = !L.follow; if (L.follow) view.logScroll.scroll_to_bottom(); cx.notify(); }, L.follow))
    .child(view.button("md-log-reload", "Read again", t, (_e, cx) => { loadLog(view, file, cx); cx.notify(); }));
  const body = !L.lines.length
    ? div().p(16).text_color(t.dim).child(L.note || "The log is empty")
    : div().flex_1().min_h(0).relative().font_family(mono).text_size(12.5)
        .on_scroll_wheel((e, cx) => { if ((e.delta?.y ?? 0) > 0 && L.follow) { L.follow = false; cx.notify(); } })
        .child(div().id("md-log-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, L.widest * CHAR + 40)).h_full()
            .child(v_virtual_list("md-log", list.length, LOG_ROW, i => String(list[i]), range => list.slice(range.start, range.end).map(i => lineEl(L.lines[i], t, dark)))
              .track_scroll(view.logScroll).size_full()
              .on_item_click((key, cx) => logClick(view, file, key, cx)))))
        .child(Scrollbar.vertical("md-log").viewport_from_layout().absolute().inset_0());
  return v_flex().flex_1().min_h(0).child(bar).child(body);
}
