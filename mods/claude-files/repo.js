// What git says about a repository, asked once for all the kit's views: they share one engine, so what one asked the
// others read. Git runs again only after a change that matters (not in an ignored folder, not in git's own store).
import { exec, home, readTextFile, settings, window } from "herdr";

// tops: folder -> its repository; states: repository -> its status; eyes: the folders some view watches.
// Finished values only: a copy that closes drops its running work.
const kept = globalThis[Symbol.for("herdr-ide-kit.repos.v1")] ??= { tops: new Map(), states: new Map(), eyes: new Map(), id: 0 };
const SAFETY = 300000, LINKED = 60000, BEAT = 3000, SHARE = 2000;
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const slash = p => p.replace(/\\/g, "/").replace(/^\/\/\?\//, "");
const norm = p => slash(p).replace(/\/+$/, "").toLowerCase();
const within = (path, root) => path === root || path.startsWith(root + "/");
const keyOf = (path, on) => `${on ?? ""}|${norm(path)}`;
const read = (path, on) => readTextFile(path, on ? { on } : undefined).catch(() => null);

// The home folder of a machine (null: this computer), with forward slashes; null when it does not answer. Found once.
export async function homeOf(on) {
  if (!on) return slash(home());
  const homes = kept.homes ??= new Map();
  if (homes.has(on)) return homes.get(on);
  const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 15000 }).catch(() => null);
  const found = r && r.code === 0 && r.stdout ? slash(r.stdout) : null;
  if (found) homes.set(on, found);
  return found;
}

// { top, head, branch, linked } from the files in .git, without a process. head: whether there is one; the branch of a
// detached HEAD is its commit's first letters. linked: a worktree or submodule, whose git folder is elsewhere.
export async function headOf(top, on) {
  let head = await read(`${top}/.git/HEAD`, on), linked = false;
  if (head === null) {
    const dir = (await read(`${top}/.git`, on))?.match(/^gitdir:\s*(.+?)\s*$/m)?.[1];
    linked = Boolean(dir);
    if (dir) head = await read(`${/^([a-z]:)?[\\/]/i.test(dir) ? dir : `${top}/${dir}`}/HEAD`, on);
  }
  const text = head?.trim() ?? "", m = text.match(/^ref: refs\/heads\/(.+)$/);
  return { top, head: head !== null, linked, branch: m ? m[1] : /^[0-9a-f]{40}/.test(text) ? text.slice(0, 7) : "" };
}

// The top of the repository a folder is in, with forward slashes, or null. Git is asked once per folder: only it spells
// the path as the hooks do. Holds while the .git is there, and until one comes or goes in a watched folder.
export async function repoTop(cwd, on = null) {
  if (!cwd) return null;
  const key = keyOf(cwd, on), had = kept.tops.get(key), age = Date.now() - (had?.at ?? 0);
  if (had && (had.top ? age < 3600000 && (await headOf(had.top, on)).head : age < 15000)) return had.top;
  const r = await exec("git", [...READ, "rev-parse", "--show-toplevel"], { cwd, on, timeout: 15000 }).catch(() => null);
  if (!r) return null;
  const top = r.code === 0 ? slash(r.stdout.trim()) : null;
  if (kept.tops.size > 300) kept.tops.clear();
  kept.tops.set(key, { top, at: Date.now() });
  return top;
}

// Whether a changed path can change what git says of the repository. `path`: from its top, in small letters.
function matters(path, state) {
  if (!path || path === ".git") return false;
  if (path.startsWith(".git/")) return /^\.git\/(head|index|packed-refs|config|info\/exclude|refs\/.*[^/])$/.test(path) && !path.endsWith(".lock");
  if (!state) return true;
  if (state.ignored.has(path) || state.ignored.has(path + "/")) return false;
  for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) if (state.ignored.has(path.slice(0, i + 1))) return false;
  return true;
}

// A view that watches a folder tells the others what it sees: beat() from a timer while the watch runs, changed(paths)
// for each batch, end() when it stops. changed() is true when a repository in the folder, or a file in none, changed.
export function watching(root) {
  const id = ++kept.id, at = norm(root), eye = { root: at, since: Date.now(), beat: Date.now() };
  for (const [k, e] of kept.eyes) if (Date.now() - e.beat > 60000) kept.eyes.delete(k);
  kept.eyes.set(id, eye);
  return {
    beat() {
      const now = Date.now();
      // After a pause nobody knows what was missed.
      if (now - eye.beat > BEAT) eye.since = now;
      eye.beat = now;
      kept.eyes.set(id, eye);
    },
    changed(paths) {
      // A folder is named with what changed in it: only the innermost paths count. A build names thousands, so no pairs.
      const all = paths.map(norm), above = new Set();
      for (const p of all) for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/", i - 1)) {
        const dir = p.slice(0, i);
        if (above.has(dir)) break;
        above.add(dir);
      }
      const list = all.filter(p => !above.has(p));
      // The watched folder itself: more changed than Herdr could list, so anything may have.
      const everything = all.includes(at);
      // A new repository in the folder: what is inside it belongs to it now. Git touches a known one's .git all the time.
      if (all.some(p => p.endsWith("/.git") && ![...kept.tops.values()].some(t => t.top && norm(t.top) === p.slice(0, -5)))) kept.tops.clear();
      let any = false;
      const loose = new Set(list);
      for (const e of kept.states.values()) {
        if (e.on || !(within(e.root, at) || within(at, e.root))) continue;
        if (everything) { e.dirty = true; continue; }
        for (const p of list) if (within(p, e.root)) {
          loose.delete(p);
          if (matters(p.slice(e.root.length + 1), e.state)) { e.dirty = true; any = true; }
        }
      }
      return everything || any || loose.size > 0;
    },
    end() { kept.eyes.delete(id); },
  };
}

function parse(raw) {
  const s = { head: null, branch: "", files: [], fresh: [], ignored: new Set(), print: "" }, print = [];
  for (const rec of raw.split("\0")) {
    if (rec.startsWith("! ")) { s.ignored.add(rec.slice(2).toLowerCase()); continue; }
    if (!rec) continue;
    print.push(rec);
    const kind = rec[0];
    if (rec.startsWith("# branch.oid ")) s.head = /^[0-9a-f]{40,64}$/.test(rec.slice(13)) ? rec.slice(13) : null;
    else if (rec.startsWith("# branch.head ")) s.branch = rec.slice(14) === "(detached)" ? "" : rec.slice(14);
    else if (kind === "?") { s.fresh.push(rec.slice(2)); s.files.push(["??", rec.slice(2)]); }
    else if (kind === "1" || kind === "u") {
      // The path is what follows the 8th space (10th for a conflict).
      let i = -1;
      for (let n = kind === "1" ? 8 : 10; n > 0; n--) i = rec.indexOf(" ", i + 1);
      s.files.push([rec.slice(2, 4).replace(/\./g, " "), rec.slice(i + 1)]);
    }
  }
  s.print = print.join("\0");
  return s;
}

// The repository's state: { head, branch, files: [[XY, path]], fresh: [path], ignored, print, started, behind }, or null
// when git fails. `cx`: the task it runs in; without one, a run of another view is not waited for. head: HEAD's commit, null before the first; print: all of it as one text; started: when it was read,
// the same number while nothing changed; behind: a change waits, since a slow status is not repeated at once.
export async function repoState(top, on, cx, { force = false } = {}) {
  const key = keyOf(top, on), e = kept.states.get(key) ?? { on, root: norm(top), dirty: true };
  kept.states.set(key, e);
  for (let waited = 0; ; waited += 15) {
    const now = Date.now(), age = now - (e.state?.started ?? 0);
    const seen = [...kept.eyes.values()].some(w => !on && within(e.root, w.root) && now - w.beat < BEAT && w.since <= e.state?.started);
    if (e.state && !force) {
      if (!e.dirty && age < (seen ? e.linked ? LINKED : SAFETY : SHARE)) return e.state;
      if (now < e.rest) return { ...e.state, behind: true };
    }
    // Another view's run under way is waited for; one that was dropped with its view is done.
    if (!cx || !e.task || e.task.is_done() || waited > 30000) break;
    await cx.sleep(15);
    if (!e.task || e.task.is_done()) force = false;
  }
  let failed = false;
  const run = async () => {
    const started = Date.now();
    e.dirty = false;
    const [r, head] = await Promise.all([exec("git", [...READ, "status", "--porcelain=v2", "--branch", "--no-ahead-behind", "-z", "--no-renames", "--untracked-files=all",
      "--ignored=matching"], { cwd: top, on, timeout: 60000 }).catch(() => null), headOf(top, on)]);
    if (r?.code !== 0) { failed = true; return; }
    const took = Date.now() - started;
    e.state = { ...parse(r.stdout), started }; e.linked = head.linked;
    e.rest = took < 500 ? 0 : Date.now() + Math.min(60000, 5 * took);
  };
  if (cx) {
    const task = e.task = cx.spawn(run);
    while (!task.is_done()) await cx.sleep(5);
  } else await run();
  if (failed) { kept.states.delete(key); return null; }
  return e.state ?? null;
}

// The usr/bin folder of Git for Windows (its ls, tail and sh start much faster than PowerShell), "" when there is none,
// null when git did not answer (asked again next time).
export async function gitBin() {
  if (kept.bin !== undefined) return kept.bin;
  if (window()?.platform !== "windows" || settings()?.wsl) return "";
  const r = await exec("git", ["--exec-path"], { timeout: 5000 }).catch(() => null);
  if (!r) return null;
  const at = r.code === 0 ? slash(r.stdout.trim()).match(/^(.*)\/[^/]+\/libexec\/git-core\/?$/) : null;
  return kept.bin = at ? `${at[1]}/usr/bin` : "";
}
