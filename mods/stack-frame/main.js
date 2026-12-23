// The palette's "Open stack frame from the terminal selection": the first stack frame ("at a.b.C.m(C.java:12)", or a
// bare "C.java:12") in the text selected in the focused terminal opens in the viewer at its line. Herdr's own link
// handling skips bare file names, so a frame in a terminal needs this.
import { View, div } from "gpui-kit";
import { props, closeOverlay, focused, spaces, terminalRows, checking, notify } from "herdr";
import { theme, page, guard } from "./style.js";
import { parseFrame } from "./frames.js";
import { openFrame } from "./goto.js";

// The selected rows of a terminal as text: a row that wraps runs on into the next one.
function selectedText(terminal, sel) {
  const from = Math.min(sel.start.row, sel.end.row), to = Math.max(sel.start.row, sel.end.row);
  const read = terminalRows(terminal, from, Math.min(128, to - from + 1));
  return (read?.rows ?? []).map(r => r.cells.map(c => c.text || " ").join("") + (r.wrapped ? "" : "\n")).join("");
}

export default class StackFrame extends View {
  init(_props, cx) {
    this.note = "Looking for the code of the selected frame…";
    const id = props()?.overlay;
    if (checking()) return;
    const f = focused(), terminal = f?.shown ?? f?.terminal, sel = f?.selection;
    const text = terminal && sel ? selectedText(terminal, sel) : "";
    const frame = text.split("\n").map(parseFrame).find(Boolean);
    const done = (title, level = "info") => { notify({ title, level, timeout: 5000 }); if (id) closeOverlay(id); };
    if (!terminal) return done("Select a stack frame in a terminal first", "warning");
    if (!frame) return done(sel ? "No stack frame (C.java:12) in the selected text" : "Select a stack frame in the terminal first", "warning");
    cx.spawn(async () => {
      try { done(await openFrame(frame, f?.cwd ?? null, spaces().find(s => s.id === f?.space)?.machine ?? null)); }
      catch (e) { done(`Cannot look it up: ${e?.message ?? e}`, "warning"); }
    });
  }

  render() {
    const t = theme();
    return page(div(), t).size_full().p(16).text_size(13).text_color(t.dim).child(this.note);
  }
}

guard(StackFrame);
