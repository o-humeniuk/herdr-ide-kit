// Review notes, kept per repository and branch in one file in the Herdr home, so they outlive a restart and the
// viewer can add to the Review tab's list. The same file is in md-view (the kit's src/sync.py copies it from
// mods/review): a mod cannot import from another mod. Change it here and run the sync.
// A note: { id, path (from the repository's root, forward slashes), from, to (new-side lines), text, at, quote (the
// noted lines as they were, so the note can find them again when an agent's edits move them), lost (they are gone),
// tip (the commit whose lines these are, when they are not those of the file on disk; such a note is never moved),
// tree (the tip is a session's saved work tree, no commit) }.
import { readTextFile, writeTextFile, appHome, setShared, shared } from "herdr";

const FILE = "herdr-ide-kit-notes.json";
const file = () => `${appHome().replace(/\\/g, "/")}/${FILE}`;
export const notesKey = (root, branch) => `${root.replace(/\\/g, "/")}|${branch || "(detached)"}`;

// Every repository's notes, and the text they were read from (writeTextFile refuses to overwrite a newer file).
async function readAll() {
  const text = await readTextFile(file()).catch(() => null);
  try { return { text, all: text ? JSON.parse(text) : {} }; } catch { return { text, all: {} }; }
}

export async function loadNotes(key) {
  return (await readAll()).all[key] ?? [];
}

// Changes one repository's list with `change(list) => list`, retrying when another copy wrote in between.
// Every copy is told through shared state, so an open Review tab shows the change.
export async function updateNotes(key, change) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { text, all } = await readAll();
    const next = change([...(all[key] ?? [])]);
    if (next.length) all[key] = next; else delete all[key];
    try {
      await writeTextFile(file(), JSON.stringify(all, null, 1), text);
      setShared("review-notes", { key, at: Date.now(), count: next.length });
      return next;
    } catch { /* written by another copy since the read: read again */ }
  }
  throw new Error("could not save the notes");
}

export const noteChanged = () => shared("review-notes")?.at ?? 0;
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const QUOTE_LINES = 40, SENT_LINES = 6;

// The lines `from`..`to` of a text (any line ends), kept with a note; at most QUOTE_LINES of them.
export function quoteOf(text, from, to) {
  if (typeof text !== "string") return undefined;
  const lines = text.replace(/\r\n/g, "\n").split("\n").slice(from - 1, Math.min(to, from - 1 + QUOTE_LINES));
  return lines.length ? lines.join("\n") : undefined;
}

// Where a note's lines are now in `text`: the quoted block where it was, else the occurrence nearest to it, else its
// first non-blank line alone. { from, to, lost } (lost: nothing found, the lines stay as they were).
export function relocate(note, text) {
  if (!note.quote || typeof text !== "string") return { from: note.from, to: note.to, lost: false };
  const lines = text.replace(/\r\n/g, "\n").split("\n"), want = note.quote.split("\n"), span = note.to - note.from;
  const at = (i, block) => block.every((l, k) => lines[i + k]?.trimEnd() === l.trimEnd());
  if (at(note.from - 1, want)) return { from: note.from, to: note.to, lost: false };
  const nearest = (block) => {
    let best = -1;
    for (let i = 0; i + block.length <= lines.length; i++) if (at(i, block) && (best < 0 || Math.abs(i - (note.from - 1)) < Math.abs(best - (note.from - 1)))) best = i;
    return best;
  };
  let i = nearest(want);
  if (i >= 0) return { from: i + 1, to: i + 1 + span, lost: false };
  const first = want.findIndex(l => l.trim()), line = first >= 0 ? [want[first]] : null;
  if (line && (i = nearest(line)) >= 0) return { from: i + 1 - first, to: i + 1 - first + span, lost: false };
  return { from: note.from, to: note.to, lost: true };
}

// The notes with their lines found again in the files as they are now (`read(path)` gives a file's text or null).
// Each file is read once. Returns { notes, changed }.
export async function followNotes(notes, read) {
  const texts = new Map();
  let changed = false;
  const out = [];
  for (const n of notes) {
    if (!n.quote || n.tip) { out.push(n); continue; }
    if (!texts.has(n.path)) texts.set(n.path, await read(n.path).catch(() => null));
    const text = texts.get(n.path), where = text === null ? { from: n.from, to: n.to, lost: true } : relocate(n, text);
    const next = { ...n, from: where.from, to: where.to, lost: where.lost || undefined };
    if (next.from !== n.from || next.to !== n.to || Boolean(next.lost) !== Boolean(n.lost)) changed = true;
    out.push(next);
  }
  return { notes: out, changed };
}

// What a note with a tip is about, in words git knows it by; "" for one on the file as it is.
export const tipName = n => n.tip ? `${n.tree ? "saved work tree" : "commit"} ${n.tip.slice(0, 9)}` : "";

// The block for the agent's prompt: each note with the lines it is on, quoted (at most SENT_LINES of them). `what`
// says what was reviewed, as Review's header line does: "changes against origin/main", "uncommitted changes".
export function notesBlock(notes, branch, what) {
  const sorted = [...notes].sort((a, b) => a.path.localeCompare(b.path) || a.from - b.from);
  const head = `Review notes for ${branch || "this checkout"}${what ? ` (${what})` : ""}:`;
  const quote = n => {
    if (!n.quote) return [];
    const lines = n.quote.split("\n"), shown = lines.slice(0, SENT_LINES).map(l => `    > ${l}`);
    if (lines.length > SENT_LINES) shown.push(`    > … (${lines.length - SENT_LINES} more lines)`);
    return shown;
  };
  return [head, ...sorted.flatMap(n => [
    `- ${n.path}:${n.from}${n.to > n.from ? `-${n.to}` : ""}${n.tip ? ` (in ${tipName(n)})` : n.lost ? " (these lines have changed since the note)" : ""} — ${n.text.replace(/\s*\n\s*/g, " ")}`,
    ...quote(n)])].join("\n") + "\n";
}
