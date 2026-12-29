// Quick edit in the viewer: Edit makes the code view writable, Ctrl+S saves. The save only goes through when the file
// on disk is still the text that was read (writeTextFile's `expected`): when Claude or another program changed it in
// between, nothing is overwritten and the bar offers to save anyway or to reload. The file's own line ends are kept.
import { readTextFile, writeTextFile, props } from "herdr";
import { tabKey } from "./open.js";
import { writeThere } from "./there.js";
import { closePast } from "./versions.js";

// Why this file cannot be edited here, or null when it can.
export function cannotEdit(view) {
  if (view.isLog) return "A log is not edited here";
  if (view.text === null || view.raw == null) return "Nothing to edit";
  if (view.cut) return "This file is too large to edit here (it is shown cut)";
  return null;
}

// Unsaved text is kept as a draft while it is typed, so no way of closing the tab (Herdr's own key and menu, the window,
// a crash) loses it: the next viewer of the file offers it back. { text, base: the file as it was read, at }.
const draftKey = () => `draft:${tabKey(props()?.file ?? "", props()?.on ?? null)}`;
const storeDraft = view => localStorage.setItem(draftKey(), JSON.stringify({ text: view.code.value(), base: view.raw, at: Date.now() }));
function keepDraft(view, cx) {
  if (view.drafting) return;
  view.drafting = true;
  cx.spawn(async cx => {
    await cx.sleep(600);
    view.drafting = false;
    try {
      if (view.editing && view.dirty && view.code) storeDraft(view);
    } catch { /* full: the text stays in the editor */ }
  });
}
export function dropDraft(view) { view.draft = null; try { localStorage.removeItem(draftKey()); } catch { /* none */ } }

// The draft left for this file, unless the file holds that text by now.
export function findDraft(view) {
  if (view.editing || view.raw == null) return;
  view.draft = null;
  try {
    const d = JSON.parse(localStorage.getItem(draftKey()) || "null");
    if (typeof d?.text !== "string") return;
    if (d.text === view.text) dropDraft(view); else view.draft = d;
  } catch { /* none */ }
}

// Puts the draft into the editor. A file that changed since is not overwritten: the save finds another text on disk
// than the one the draft was made from, and asks.
export function restoreDraft(view, cx) {
  const d = view.draft;
  if (!d) return;
  view.draft = null;
  startEdit(view, cx);
  if (!view.editing) { view.draft = d; return; }
  if (typeof d.base === "string") view.raw = d.base;
  view.code.set_value(d.text);
  view.text = d.text; view.dirty = d.text !== view.saved;
  view.flagEditing();
}

// The editor's text as the file stores it.
const onDisk = (view, text) => view.crlf ? text.replace(/\r?\n/g, "\r\n") : text;

export function startEdit(view, cx) {
  const why = cannotEdit(view);
  if (why) { view.say(why, cx); return; }
  const range = view.code?.selected_range();
  view.editing = true; view.dirty = false; view.conflict = false; view.asking = false;
  view.flagEditing();
  if (view.past) closePast(view);
  view.showDiff = false; view.closeFind();
  if (view.markdown) view.source = true;
  view.code?.release(); view.code = null;
  view.editor();
  view.code.on("change", (_e, cx) => {
    const text = view.code.value(), dirty = text !== view.saved;
    view.text = text;
    if (dirty !== view.dirty) { view.dirty = dirty; view.flagEditing(); if (!dirty) dropDraft(view); cx.notify(); }
    if (dirty) keepDraft(view, cx);
  });
  if (range) view.code.set_selected_range(range);
  view.code.focus();
}

// Back to reading: the file is read again, so the preview, the outline and search see what was saved. With no edits of
// its own it leaves a draft that is still offered alone.
export function stopEdit(view, cx, keep = false) {
  if (view.dirty && !keep) dropDraft(view);
  view.editing = false; view.dirty = false; view.conflict = false; view.asking = false;
  view.flagEditing();
  view.load(cx, { force: true });
  view.handle.focus();
}

// After a refused save: the file as it is on disk now, with the edits kept as a draft that the bar offers to restore.
export function reloadKeeping(view, cx) {
  try { storeDraft(view); } catch { view.say("Not reloaded: there is no room to keep your edits", cx); return; }
  stopEdit(view, cx, true);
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
  const file = props()?.file ?? "", on = props()?.on ?? null, text = view.code.value(), out = onDisk(view, text);
  cx.spawn(async cx => {
    try {
      if (on) await writeThere(on, file, out, anyway ? null : view.raw, () => cx.sleep(1));
      else await writeTextFile(file, out, anyway ? await readTextFile(file) : view.raw);
      view.raw = out; view.saved = text; view.dirty = view.code?.value() !== text; view.conflict = false;
      view.flagEditing(); if (!view.dirty) dropDraft(view);
      view.say(`Saved ${file.split(/[\\/]/).pop()}`, cx);
      then?.();
    } catch (e) {
      const now = await readTextFile(file, { on }).catch(() => null);
      if (e?.changed || (now !== null && now !== view.raw)) { view.conflict = true; view.say("Not saved: the file changed on disk since it was read", cx); }
      else view.say(`Not saved: ${e?.message ?? e}`, cx);
    }
    cx.notify();
  });
}
