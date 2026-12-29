// The file's past in the viewer. History (Alt+H, which the kit binds for the viewer in keys.json: elsewhere it is Herdr's): the commits that changed this file, across renames; the one picked
// shows what it changed, how it differs from the file now or from another version, or its whole text. Blame (Alt+B): the
// file with the commit each line comes from beside it. Works on another machine too: all of it is git.
import { div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, v_virtual_list } from "gpui-base";
import { exec, focused, spaces, props, readTextFile } from "herdr";
import { headOf, repoTop } from "./repo.js";
import { openCommit } from "./open.js";
import { ROW, CHAR, FONT, diffArgs, build, addedFile, palette, row, plainRow } from "./diff.js";

const MAX = 500, LIST = 330, LINE = 44, NOTE = 200, SHOWN_MAX = 400000;
const NOW = { hash: null, subject: "The file now", author: "", at: 0 };
const short = c => c.hash ? c.hash.slice(0, 8) : "now";
const day = at => { const d = new Date(at), two = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const machine = () => props()?.on ?? null;

function place() {
  const file = (props()?.file ?? "").replace(/\\/g, "/"), cut = file.lastIndexOf("/");
  return { file, dir: file.slice(0, cut) || "/", name: file.slice(cut + 1) };
}
const git = (args, cwd) => exec("git", ["--no-optional-locks", "--literal-pathspecs", "-c", "core.quotepath=false", ...args], { cwd, on: machine(), timeout: 30000 }).catch(() => null);

export function pastInit(view) {
  view.past = null; view.versions = null; view.versionAt = 0; view.versionTo = null; view.versionShow = "change";
  view.pastDiff = null; view.pastNote = ""; view.pastCode = null; view.blame = null; view.blameAt = -1;
  // The commit the versions were read at; the read under way; and whether the file was saved since the last look.
  view.pastHead = null; view.pastBusy = null; view.pastSaved = false;
}
export function pastRelease(view) { view.pastCode?.release(); view.pastCode = null; }

// Turns History or Blame on, or off when it shows already.
export function togglePast(view, what, cx) {
  if (view.editing) { view.say("Stop editing first (Esc)", cx); return; }
  if (view.past === what) { closePast(view); view.backToText(); return; }
  if (view.past) closePast(view);
  view.closeFind(); view.showDiff = false; view.past = what;
  // Blame opens at the caret's line; the preview has none, so there at the line last gone to.
  if (what === "blame") view.blameAt = (view.source && view.code ? view.caretLine() : view.placeLine ?? 0) - 1;
  view.handle.focus();
  loadPast(view, cx);
}
export function closePast(view) { pastRelease(view); pastInit(view); }

// Also after the file changed under it. One read at a time: a file saved again and again gets one more after it.
export function loadPast(view, cx) {
  if (!view.past) return;
  view.pastSaved = true;
  if (view.pastBusy) { view.pastBusy.again = true; return; }
  const run = view.pastBusy = { again: false };
  if (view.past === "history" && !view.versions) view.pastNote = "Reading the file's history…";
  cx.spawn(async cx => {
    try {
      do { run.again = false; await (view.past === "blame" ? loadBlame(view, cx) : checkHistory(view, cx)); } while (run.again && view.pastBusy === run);
    } finally { if (view.pastBusy === run) view.pastBusy = null; }
  });
}

// From a timer: a commit made while the history shows adds a version. Reads a few small files, starts no process.
export function pastMoved(view, cx) {
  if (view.past !== "history" || view.pastBusy || view.pastHead === null) return;
  const head = view.pastHead;
  cx.spawn(async cx => {
    const top = await repoTop(place().dir, machine()), now = top ? await headSign(top, false) : null;
    if (now !== null && now !== head && view.pastHead === head && view.past === "history" && !view.pastBusy) loadPast(view, cx);
  });
}

// A text that changes with each commit: the branch and what its ref file holds (none when packed; a commit writes one).
// Where the refs are elsewhere (a worktree, a reftable) git is asked, or null without `ask`.
async function headSign(top, ask = true) {
  const h = await headOf(top, machine());
  if (h.head && !h.linked && h.branch !== ".invalid")
    return `${h.branch} ${(await readTextFile(`${top}/.git/refs/heads/${h.branch}`, { on: machine() }).catch(() => null))?.trim() ?? ""}`;
  if (!ask) return null;
  const r = await git(["rev-parse", "--verify", "--quiet", "HEAD"], top);
  return r ? `git ${r.stdout.trim()}` : null;
}

// The versions come from HEAD, not from the file: they are read again only when it moved. A save changes "Against now".
async function checkHistory(view, cx) {
  const top = await repoTop(place().dir, machine()), head = top ? await headSign(top) : null;
  if (view.past !== "history") return;
  const saved = view.pastSaved;
  view.pastSaved = false;
  if (head === null || head !== view.pastHead) await loadHistory(view, cx, top, head);
  else if (saved && view.versionShow === "now" && view.versions?.length) showVersion(view, cx, true);
}

async function loadHistory(view, cx, top, head) {
  const { dir, name } = place(), token = view.pastToken = {};
  const r = top ? await git(["log", "--follow", `-n${MAX}`, "--format=%x01%H%x1f%an%x1f%at%x1f%s", "--name-only", "--", name], dir) : null;
  if (view.pastToken !== token || view.past !== "history") return;
  view.pastHead = r ? head : null;
  if (!r || r.code !== 0) { view.versions = null; view.pastNote = !top ? "This file is not in a git repository" : r ? "This repository has no commits yet" : "git did not answer"; cx.notify(); return; }
  const kept = view.versions?.[view.versionAt]?.hash, was = view.versions?.map(v => v.hash).join();
  let path = null;
  view.versions = r.stdout.replace(/\r\n/g, "\n").split("\x01").slice(1).map(part => {
    const [head, ...rest] = part.split("\n"), [hash, author, at, subject] = head.split("\x1f");
    // A merge names no file: it is where the commit above it is.
    path = rest.find(Boolean)?.replace(/^"(.*)"$/, "$1") ?? path;
    return { hash, author, at: +at * 1000, subject, path };
  });
  view.pastTop = top;
  // The list is new: the version compared with is found in it again.
  if (view.versionTo) view.versionTo = view.versions.find(v => v.hash === view.versionTo.hash) ?? null;
  if (!view.versions.length) { view.pastNote = "A new file: git has no earlier version of it"; cx.notify(); return; }
  view.versionAt = Math.max(0, view.versions.findIndex(v => v.hash === kept));
  // A commit that did not touch this file: what shows stays as it is, without a flash.
  showVersion(view, cx, Boolean(was) && was === view.versions.map(v => v.hash).join());
}

// The picked version as asked for: what its commit changed, against another version or the file now, or its text.
// `keep`: the same again after a save; what shows stays until the new one is there.
export function showVersion(view, cx, keep = false) {
  const list = view.versions, v = list?.[view.versionAt], { file, dir } = place(), token = view.pastToken = {};
  if (!v) return;
  if (!keep) { pastRelease(view); view.pastDiff = null; view.pastNote = "Reading…"; view.pastScroll.scroll_to_item(0); cx.notify(); }
  cx.spawn(async cx => {
    const stale = () => view.pastToken !== token, blob = c => `${c.hash}:${c.path}`;
    const done = note => { if (!stale()) { if (note) view.pastDiff = null; view.pastNote = note; cx.notify(); } };
    const pause = async (n, total) => { if (!keep) done(`Loading… ${Math.round(n * 100 / total)}%`); await cx.sleep(1); };
    if (view.versionShow === "text") {
      const r = await git(["show", blob(v)], dir);
      if (stale()) return;
      if (!r || r.code !== 0) return done("The commit removed this file");
      if (r.stdout.includes("\0")) return done("A binary file: no text to show");
      const text = r.stdout.replace(/\r\n/g, "\n");
      view.pastCode = EditorState.new({ ...view.editorOptions(), readonly: true, value: text.length > SHOWN_MAX ? `${text.slice(0, SHOWN_MAX)}\n… (cut)` : text });
      return done("");
    }
    const o = view.diffOptions(), before = list[view.versionAt + 1] ?? null, to = view.versionTo;
    // Always from the older to the newer, whichever was picked first.
    const [a, b] = view.versionShow === "now" ? [v, NOW] : !to ? [before, v] : to.at <= v.at && list.indexOf(to) > view.versionAt ? [to, v] : [v, to];
    // The oldest of a list that was not cut made the file; of a cut one the commit's own parent is asked.
    const from = a ? blob(a) : list.length >= MAX ? `${v.hash}^:${v.path}` : null;
    if (!from) {
      const r = await git(["show", blob(v)], dir);
      if (stale()) return;
      if (!r || r.code !== 0 || r.stdout.includes("\0")) return done(r?.code === 0 ? "A binary file: no text to compare" : "The commit removed this file");
      const made = await addedFile(r.stdout, file, pause);
      if (!stale()) { view.pastDiff = made; done(""); }
      return;
    }
    const r = await git([...diffArgs(o), from, ...(b === NOW ? ["--", place().name] : [blob(b)])], dir);
    if (stale()) return;
    if (!r || r.code !== 0) return done("One of the two versions has no such file");
    const lines = r.stdout.replace(/\r\n/g, "\n").split("\n"), first = lines.findIndex(l => l.startsWith("@@"));
    if (first < 0) return done(/^Binary files/m.test(r.stdout) ? "A binary file: no text to compare" : r.stdout.trim() || a?.path !== v.path && !to ? "Renamed, with no change to its text" : "The two are the same");
    const all = lines.slice(first);
    if (all[all.length - 1] === "") all.pop();
    const made = await build(all, file, pause);
    if (!stale()) { view.pastDiff = made; done(""); }
  });
}

async function loadBlame(view, cx) {
  const { file, dir, name } = place(), token = view.pastToken = {};
  if (!view.blame) view.pastNote = "Asking git where each line comes from…";
  const top = await repoTop(dir, machine()), r = top ? await git(["blame", "--porcelain", "--", name], dir) : null;
  if (view.pastToken !== token || view.past !== "blame") return;
  if (!r || r.code !== 0) { view.blame = null; view.pastNote = !top ? "This file is not in a git repository" : r ? "A new file: git does not know it yet" : "git did not answer"; cx.notify(); return; }
  const commits = new Map(), of = [], text = [];
  let c = null, seen = 0;
  for (const raw of r.stdout.split("\n")) {
    if (++seen % 20000 === 0) await cx.sleep(1);
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw, head = /^([0-9a-f]{40,64}) \d+ \d+/.exec(line);
    if (line[0] === "\t") { of.push(c); text.push(` ${line.slice(1)}`); }
    else if (head) { c = commits.get(head[1]); if (!c) commits.set(head[1], c = { hash: /^0+$/.test(head[1]) ? null : head[1], author: "", at: 0, subject: "", path: null }); }
    else if (line.startsWith("author ")) c.author = c.hash ? line.slice(7) : "Not committed";
    else if (line.startsWith("author-time ")) c.at = +line.slice(12) * 1000;
    else if (line.startsWith("summary ")) c.subject = c.hash ? line.slice(8) : "Changed since the last commit";
    else if (line.startsWith("filename ")) c.path = line.slice(9);
  }
  if (!of.length) { view.blame = null; view.pastNote = "An empty file"; cx.notify(); return; }
  // As a diff in which nothing changed: the same colours, built in parts.
  const made = await build([`@@ -1,${text.length} +1,${text.length} @@`, ...text], file, async () => { await cx.sleep(1); });
  if (view.pastToken !== token || view.past !== "blame") return;
  const opened = !view.blame;
  view.pastTop = top;
  view.blame = { rows: made.unified.slice(1), of, wide: made.wide, digits: made.digits };
  view.blameAt = Math.min(view.blameAt, of.length - 1); view.pastNote = "";
  if (opened) view.pastScroll.scroll_to_item(Math.max(0, view.blameAt), "center");
  cx.notify();
}

// The commit in Review, in this viewer's space.
function review(view, c) {
  const tab = focused()?.tab, space = spaces().find(s => s.tabs.some(t => t.id === tab))?.id ?? focused()?.space;
  if (c?.hash) openCommit(view.pastTop, machine(), space, c.hash, c.path);
}

// Keys while the past shows. True when one was taken.
export function pastKey(view, k, cx) {
  if (k === "escape") { closePast(view); view.backToText(); return true; }
  const step = k === "down" ? 1 : k === "up" ? -1 : 0;
  if (view.past === "history" && view.versions?.length) {
    if (step) {
      const at = Math.max(0, Math.min(view.versions.length - 1, view.versionAt + step));
      if (at !== view.versionAt) { view.versionAt = at; view.versionList.scroll_to_item(at); showVersion(view, cx); }
      return true;
    }
    if (k === "enter") { review(view, view.versions[view.versionAt]); return true; }
  }
  if (view.past === "blame" && view.blame) {
    const last = view.blame.of.length - 1, page = Math.max(1, Math.floor(view.pastScroll.viewport_size().height / ROW) - 1);
    const by = step || { pageup: -page, pagedown: page, home: -last, end: last }[k];
    if (by) { view.blameAt = Math.max(0, Math.min(last, view.blameAt + by)); view.pastScroll.scroll_to_item(view.blameAt); return true; }
  }
  if (view.past === "blame" && k === "enter" && view.blameAt >= 0) { review(view, view.blame?.of[view.blameAt]); return true; }
  return false;
}

// Two clicks on one row in a short time open its commit.
function twice(view, key) {
  const was = view.pastClick;
  view.pastClick = { key, at: Date.now() };
  return was?.key === key && Date.now() - was.at < 450;
}

const bar = t => h_flex().h(34).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border);

export function pastPanel(view, t, dark, mono) {
  return view.past === "blame" ? blamePanel(view, t, dark, mono) : historyPanel(view, t, dark, mono);
}

function historyPanel(view, t, dark, mono) {
  const list = view.versions ?? [], v = list[view.versionAt], to = view.versionTo;
  if (!v) return div().p(16).text_color(t.dim).child(view.pastNote);
  const show = (id, label, what, tip) => view.button(id, label, t, (_e, cx) => { view.versionShow = what; if (what !== "change") view.versionTo = null; showVersion(view, cx); }, view.versionShow === what && (what !== "change" || !to), tip);
  const versions = v_flex().w(LIST).flex_none().min_h(0).border_r(1).border_color(t.border)
    .child(div().flex_1().min_h(0).relative()
      .child(v_virtual_list("md-versions", list.length, LINE, i => String(i), range => list.slice(range.start, range.end).map((c, k) => {
        const i = range.start + k, on = i === view.versionAt;
        return v_flex().h(LINE).px(8).justify_center().rounded(6).when(on, el => el.bg(t.selected)).when(c === to, el => el.border_1().border_color(t.accent))
          .child(div().truncate().text_size(12.5).text_color(t.foreground).child(c.subject || "(no message)"))
          .child(div().truncate().text_size(11.5).text_color(t.dim).child(`${short(c)} · ${day(c.at)} · ${c.author}${c.path !== list[0].path ? ` · ${c.path.split("/").pop()}` : ""}`));
      })).track_scroll(view.versionList).size_full().px(4).py(4)
        .on_item_click((key, cx) => {
          const open = twice(view, `v${key}`);
          view.handle.focus();
          if (open) { review(view, list[+key]); return; }
          view.versionAt = +key; if (list[+key] === view.versionTo) view.versionTo = null;
          showVersion(view, cx);
        })
        .on_item_secondary_click((key, cx) => {
          view.versionTo = +key === view.versionAt || list[+key] === view.versionTo ? null : list[+key];
          view.versionShow = "change"; showVersion(view, cx);
        }))
      .child(Scrollbar.vertical("md-versions").absolute().inset_0()))
    .child(div().flex_none().px(10).py(5).border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim)
      .child(list.length >= MAX ? `The newest ${MAX} versions · right-click compares two` : `${list.length} version${list.length === 1 ? "" : "s"} · right-click compares two`));
  const o = view.diffOptions(), rows = view.pastDiff ? o.split ? view.pastDiff.split : view.pastDiff.unified : [];
  const body = view.pastCode
    ? Editor.new(view.pastCode).font_family(mono).text_size(13).flex_1().min_h(0)
    : !view.pastDiff ? div().p(16).text_color(t.dim).child(view.pastNote)
      : lines(view, "md-version-diff", rows, o.split ? 300 : Math.max(300, view.pastDiff.wide * CHAR + (Math.ceil(view.pastDiff.digits * CHAR) + 10) * 2 + 40), mono,
          (r, colors) => row(r, { t, colors, digits: view.pastDiff.digits, split: o.split }), palette(t, dark));
  return h_flex().flex_1().min_h(0).items_stretch().child(versions)
    .child(v_flex().flex_1().min_w(0).min_h(0)
      .child(bar(t)
        .child(show("md-past-change", "What it changed", "change", "The version against the one before it"))
        .child(show("md-past-now", "Against now", "now", "The version against the file as it is now"))
        .child(show("md-past-text", "Whole version", "text", "The file as it was"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(to ? `${short(v)} against ${short(to)}` : ""))
        .when(view.versionShow !== "text", el => el.child(view.button("md-past-split", o.split ? "Side by side" : "Unified", t, (_e, cx) => { view.setDiff(d => { d.split = !d.split; }, cx); cx.notify(); })))
        .child(view.button("md-past-commit", "Open commit", t, () => review(view, v), false, "The whole commit in Review · Enter"))
        .child(view.button("md-past-close", "✕", t, (_e, cx) => { closePast(view); view.backToText(); cx.notify(); }, false, "Back to the file · Esc")))
      .child(body));
}

// Rows of code in a list of their own, drawn only where they are seen.
const lines = (view, id, rows, wide, mono, draw, colors, click) => {
  const list = v_virtual_list(id, rows.length, ROW, i => String(i), range => rows.slice(range.start, range.end).map((r, k) => draw(r, colors, range.start + k))).track_scroll(view.pastScroll).size_full();
  return div().flex_1().min_h(0).relative().font_family(mono).text_size(FONT)
    .child(div().id(`${id}-x`).size_full().overflow_x_scrollbar().child(div().w_full().min_w(wide).h_full().child(click ? list.on_item_click(click) : list)))
    .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0());
};

function blamePanel(view, t, dark, mono) {
  const b = view.blame, c = b?.of[view.blameAt];
  if (!b) return div().p(16).text_color(t.dim).child(view.pastNote);
  return v_flex().flex_1().min_h(0)
    .child(bar(t)
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(c ? t.foreground : t.dim)
        .child(c ? `${c.hash ? `${short(c)} · ` : ""}${c.author}${c.hash ? ` · ${day(c.at)}` : ""} · ${c.subject}` : "Click a line or go to it with ↑↓ for its commit; twice, or Enter, opens it in Review"))
      .child(view.button("md-blame-history", "File history", t, (_e, cx) => { togglePast(view, "history", cx); cx.notify(); }, false, "Every version of this file · Alt+H"))
      .when(Boolean(c?.hash), el => el.child(view.button("md-blame-commit", "Open commit", t, () => review(view, c), false, "The whole commit in Review · Enter")))
      .child(view.button("md-blame-close", "✕", t, (_e, cx) => { closePast(view); view.backToText(); cx.notify(); }, false, "Back to the file · Esc")))
    .child(lines(view, "md-blame", b.rows, Math.max(300, NOTE + b.wide * CHAR + Math.ceil(b.digits * CHAR) + 40), mono, (r, colors, i) => {
      // Said once for each run of lines of one commit; the lines of the commit picked are tinted together.
      const of = b.of[i], first = i === 0 || b.of[i - 1] !== of;
      return plainRow(r, { t, colors, digits: b.digits, selected: i === view.blameAt, tinted: Boolean(c) && of === c,
        lead: h_flex().id(`md-blame-${i}`).w(NOTE).h_full().flex_none().px(8).gap(8).items_center().border_r(1).border_color(t.border).text_size(11.5).text_color(of.hash ? t.dim : t.accent)
          .tooltip(`${of.hash ? `${short(of)} · ` : ""}${of.author}${of.hash ? ` · ${day(of.at)}` : ""}\n${of.subject}`)
          .child(div().flex_1().min_w(0).truncate().child(first ? of.author : ""))
          .child(div().flex_none().child(first && of.hash ? day(of.at) : "")) });
    }, palette(t, dark), (key, cx) => {
      const open = twice(view, `b${key}`);
      view.handle.focus(); view.blameAt = +key;
      if (open) review(view, b.of[+key]);
      cx.notify();
    }));
}
