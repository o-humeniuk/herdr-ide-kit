// Review notes, kept per repository and branch in one file in the Herdr home, so they outlive a restart and the
// viewer can add to the Review tab's list. The same file is in md-view (the kit's src/sync.py copies it from
// mods/review): a mod cannot import from another mod. Change it here and run the sync.
// A note: { id, path (from the repository's root, forward slashes), from, to (new-side lines), text, at }.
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

// The block for the agent's prompt.
export function notesBlock(notes, branch, base) {
  const sorted = [...notes].sort((a, b) => a.path.localeCompare(b.path) || a.from - b.from);
  const head = `Review notes for ${branch || "this checkout"}${base ? ` against ${base}` : ""}:`;
  return [head, ...sorted.map(n => `- ${n.path}:${n.from}${n.to > n.from ? `-${n.to}` : ""} — ${n.text.replace(/\s*\n\s*/g, " ")}`)].join("\n") + "\n";
}
