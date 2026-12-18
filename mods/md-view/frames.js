// Java stack frames to code: "at a.b.C.m(C.java:123)" becomes the file a/b/C.java at line 123, found with git in the
// repositories near the log or the space's terminals. Also the small tools a log needs (tail, wc) and the way to find
// those repositories without a process per folder. The same file is in stack-frame (the kit's src/sync.py copies it
// from mods/md-view): a mod cannot import from another mod. Change it here and run the sync.
import { exec, readTextFile, panes, spaces, focused, window, settings, home } from "herdr";

// A frame, and a bare "C.java:123" (no package: found by file name alone).
// A module or class loader may come first: "at java.base/java.util.List.of(...)", "at app//a.b.C.m(...)".
const FRAME = /\bat\s+(?:[\w.$@-]*\/+)?((?:[\w$]+\.)+[\w$<>-]+)\(([\w$-]+\.(?:java|kt|kts|groovy|scala)):(\d+)\)/;
const BARE = /(?:^|[\s(\[/\\])([\w$-]+\.(?:java|kt|kts|groovy|scala)):(?:(\d+)\b|\[(\d+),\d+\])/;
// Maven's compiler error: "[ERROR] /C:/work/app/src/B.java:[12,5] cannot find symbol" (on Linux "/home/.../B.java").
const MAVEN = /(?:^|\s)(\/?[A-Za-z]:[\\/][^\s\[\]]*?|\/[^\s\[\]]*?)([\w$-]+\.(?:java|kt|kts|groovy|scala)):\[(\d+),\d+\]/;
export const isFrameLine = text => FRAME.test(text);
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const slash = p => p.replace(/\\/g, "/").replace(/\/+$/, "");

// The frame in a line of text: { fqn, file, line, at: [start, end] of "File.java:123" }, a bare { file, line }, or null.
export function parseFrame(text) {
  const m = FRAME.exec(text);
  if (m) { const at = m.index + m[0].indexOf("(") + 1; return { fqn: m[1], file: m[2], line: +m[3], at: [at, at + m[2].length + 1 + m[3].length] }; }
  // With the whole path the file is read there first; the name alone is the fallback (another checkout's log).
  const mv = MAVEN.exec(text);
  if (mv) return { fqn: null, file: mv[2], line: +mv[3], path: slash(mv[1] + mv[2]).replace(/^\/([A-Za-z]:\/)/, "$1") };
  const b = BARE.exec(text);
  return b ? { fqn: null, file: b[1], line: +(b[2] ?? b[3]) } : null;
}

// Git's own tail, head, wc and ls on Windows (each starts in about 30 ms, PowerShell in half a second or more); the
// system's elsewhere. Only a finished lookup is kept: copies of a mod share this module.
let tools;
export async function gitTools() {
  if (tools !== undefined) return tools;
  if (!(window()?.platform === "windows" && !settings()?.wsl)) return tools = { tail: "tail", head: "head", wc: "wc", ls: "ls" };
  try {
    const r = await exec("git", ["--exec-path"], { timeout: 5000 });
    const at = r.code === 0 ? r.stdout.trim().replace(/\\/g, "/").match(/^(.*)\/[^/]+\/libexec\/git-core\/?$/) : null;
    const bin = at ? `${at[1]}/usr/bin` : null;
    if (bin && (await exec(`${bin}/tail.exe`, ["--version"], { timeout: 5000 })).code === 0)
      return tools = { tail: `${bin}/tail.exe`, head: `${bin}/head.exe`, wc: `${bin}/wc.exe`, ls: `${bin}/ls.exe` };
  } catch { return null; } // not kept: tried again next time
  return tools = null;
}

async function gitTop(dir) {
  const r = await exec("git", [...READ, "rev-parse", "--show-toplevel"], { cwd: dir, timeout: 10000 }).catch(() => null);
  return r && r.code === 0 ? slash(r.stdout.trim()) : null;
}

// The folders to look from: the given ones, then the terminals' of the shown space.
export function spaceDirs(extra = []) {
  const space = spaces().find(s => s.id === focused()?.space) ?? spaces().find(s => s.active);
  const tabs = new Set((space?.tabs ?? []).map(t => t.id));
  return [...extra, ...panes().filter(p => p.terminal && tabs.has(p.tab) && p.cwd).map(p => p.cwd)].filter(Boolean).map(slash);
}

// Sub-folders of folders, in one ls run: a Map of folder to its sub-folders.
async function folders(paths) {
  const t = await gitTools(), out = new Map();
  if (!t || !paths.length) return out;
  const r = await exec(t.ls, ["-1Ap", "--", ...paths], { timeout: 15000 }).catch(() => null);
  let current = paths.length === 1 ? paths[0] : null;
  if (current) out.set(current, []);
  for (const raw of (r?.stdout ?? "").split(/\r?\n/)) {
    if (paths.length > 1 && raw.endsWith(":") && paths.includes(raw.slice(0, -1))) { current = raw.slice(0, -1); out.set(current, []); continue; }
    if (current && raw.endsWith("/") && !raw.startsWith(".")) out.get(current).push(`${current}/${raw.slice(0, -1)}`);
  }
  return out;
}
const isRepo = async dir => (await readTextFile(`${dir}/.git/HEAD`).catch(() => null) ?? await readTextFile(`${dir}/.git`).catch(() => null)) !== null;

// The repositories of `dirs` first, then the others in the folder that holds them, as the find dialogs' "All repos":
// one or two folders up (the one with a CLAUDE.md or AGENTS.md when there is one; never a drive's root or the home
// folder), the repositories in it and one level below. Folders are listed with ls; whether one is a repository is read
// from its .git without starting anything. Kept a minute.
const near = new Map();
export async function reposNear(dirs) {
  const key = dirs.join("|"), known = near.get(key);
  if (known && Date.now() - known.at < 60000) return known.repos;
  const tops = [];
  for (const d of [...new Set(dirs)]) { const t = await gitTop(d); if (t && !tops.includes(t)) tops.push(t); }
  const repos = [...tops], mine = slash(home()).toLowerCase(), up = p => p.slice(0, p.lastIndexOf("/"));
  const fits = p => p.includes("/") && p.toLowerCase() !== mine;
  const roots = [];
  for (const top of tops) {
    const around = [up(up(top)), up(top)].filter(fits);
    let root = around[around.length - 1];
    for (const folder of around) if (await readTextFile(`${folder}/CLAUDE.md`).catch(() => null) !== null || await readTextFile(`${folder}/AGENTS.md`).catch(() => null) !== null) { root = folder; break; }
    if (root && !roots.includes(root)) roots.push(root);
  }
  const level1 = [...(await folders(roots)).values()].flat().slice(0, 120), notRepo = [];
  for (const dir of level1) (await isRepo(dir) ? repos : notRepo).push(dir);
  for (const dir of [...(await folders(notRepo.slice(0, 60))).values()].flat().slice(0, 200)) if (await isRepo(dir)) repos.push(dir);
  const seen = new Set();
  const out = repos.filter(r => !seen.has(r.toLowerCase()) && seen.add(r.toLowerCase()));
  near.set(key, { at: Date.now(), repos: out });
  return out;
}

// Where a frame's code is: { path, line } of the first repository that has it, { several: [paths] } for a bare name
// found more than once, or { missing } with what to say.
const found = new Map();
const JDK = /^(java|javax|jdk|sun|com\.sun|kotlin|scala|groovy)\./;
export async function resolveFrame(frame, dirs) {
  // The JDK's and the language's own code is in no repository: no search.
  if (frame.fqn && JDK.test(frame.fqn)) return { missing: `${frame.fqn} is in the JDK, not in these repositories`, line: frame.line };
  if (frame.path && await readTextFile(frame.path).catch(() => null) !== null) return { path: frame.path, line: frame.line };
  const parts = frame.fqn ? frame.fqn.split(".") : [];
  // The package is the lower-case start of the name: a.b.C$Inner.m -> a/b.
  const pkg = []; for (const p of parts) { if (/^[a-z_]/.test(p) && pkg.length < parts.length - 2) pkg.push(p); else break; }
  const suffix = `${pkg.length ? pkg.join("/") + "/" : ""}${frame.file}`, key = `${suffix}|${dirs.join("|")}`;
  if (found.has(key)) return { ...found.get(key), line: frame.line };
  const hits = [];
  for (const repo of await reposNear(dirs)) {
    const r = await exec("git", [...READ, "ls-files", "-z", "--", `:(glob)**/${suffix}`], { cwd: repo, timeout: 20000 }).catch(() => null);
    for (const rel of (r?.code === 0 ? r.stdout : "").split("\0").filter(Boolean)) hits.push(`${repo}/${rel}`);
    // A frame with its package names one file: the first repository that has it wins.
    if (hits.length && frame.fqn) break;
  }
  const out = hits.length === 1 || (hits.length && frame.fqn) ? { path: hits[0] }
    : hits.length ? { several: hits }
    : { missing: `${frame.fqn ?? frame.file} is not in these repositories (a library, or another checkout)` };
  found.set(key, out);
  return { ...out, line: frame.line };
}
