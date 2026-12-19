// Quick edit in the viewer: Edit makes the code view writable, Ctrl+S saves. The save only goes through when the file
// on disk is still the text that was read (writeTextFile's `expected`): when Claude or another program changed it in
// between, nothing is overwritten and the bar offers to save anyway or to reload. The file's own line ends are kept.
import { readTextFile, writeTextFile, props } from "herdr";

// Why this file cannot be edited here, or null when it can.
export function cannotEdit(view) {
  if (view.isLog) return "A log is not edited here";
  // Herdr writes files on this computer only (writeTextFile).
  if (props()?.on) return `This file is on ${props().on}: it is read here, not edited`;
  if (view.text === null || view.raw == null) return "Nothing to edit";
  if (view.cut) return "This file is too large to edit here (it is shown cut)";
  return null;
}

// The editor's text as the file stores it.
const onDisk = (view, text) => view.crlf ? text.replace(/\r?\n/g, "\r\n") : text;

export function startEdit(view, cx) {
  const why = cannotEdit(view);
  if (why) { view.say(why, cx); return; }
  const range = view.code?.selected_range();
  view.editing = true; view.dirty = false; view.conflict = false; view.asking = false;
  view.flagEditing();
  view.showDiff = false; view.closeFind();
  if (view.markdown) view.source = true;
  view.code?.release(); view.code = null;
  view.editor();
  view.code.on("change", (_e, cx) => {
    const text = view.code.value(), dirty = text !== view.saved;
    view.text = text;
    if (dirty !== view.dirty) { view.dirty = dirty; cx.notify(); }
  });
  if (range) view.code.set_selected_range(range);
  view.code.focus();
}

// Back to reading: the file is read again, so the preview, the outline and search see what was saved.
export function stopEdit(view, cx) {
  view.editing = false; view.dirty = false; view.conflict = false; view.asking = false;
  view.flagEditing();
  view.load(cx, { force: true });
  view.handle.focus();
}

// Esc: leaves editing, after asking when there are unsaved edits.
export function escapeEdit(view, cx) {
  if (view.asking) { view.asking = false; view.code?.focus(); return; }
  if (view.dirty) { view.asking = true; return; }
  stopEdit(view, cx);
}

// Ctrl+S. `anyway`: over what is on disk now, after a refused save.
// `then` runs once the file is written (Save and close).
export function save(view, cx, anyway = false, then = null) {
  if (!view.editing || !view.code) return;
  const file = props()?.file ?? "", text = view.code.value(), out = onDisk(view, text);
  cx.spawn(async cx => {
    try {
      const expected = anyway ? await readTextFile(file) : view.raw;
      await writeTextFile(file, out, expected);
      view.raw = out; view.saved = text; view.dirty = view.code?.value() !== text; view.conflict = false;
      view.say(`Saved ${file.split(/[\\/]/).pop()}`, cx);
      then?.();
    } catch (e) {
      const now = await readTextFile(file).catch(() => null);
      if (now !== null && now !== view.raw) { view.conflict = true; view.say("Not saved: the file changed on disk since it was read", cx); }
      else view.say(`Not saved: ${e?.message ?? e}`, cx);
    }
    cx.notify();
  });
}
