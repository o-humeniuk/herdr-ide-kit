// One dialog, three mods (mode.js says which this copy is; the kit's src/sync.py copies this file to the other two):
// - file-find, "file": find a file by name, as an IDE's "go to file": part of a name, Enter opens it in the viewer.
// - text-find, "text": find text in files (git grep, rg or grep); Enter opens the file at the line.
// - recent-files, "recent": the files opened and written last; Enter goes back to the one before.
// Searches folders: all of the workspace's (the terminal's folder or its repository, and the folders added in the
// Files panel), or one chosen, which ↑ Up widens to the folder above. In a folder, a git repository is listed and searched with git; what is outside
// the repositories is walked (LIST and GREP below: rg, else find and grep). In a space on another machine (a space's
// `machine`) all of it runs there, and files open in the viewer from there.
// Covered are tracked files, new files, and files kept out by .git/info/exclude.
// A dialog in the middle of the window, opened by `mod.open:<mod>` (keys.json) or the command palette.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, props, closeOverlay, checking, shared, setShared, window, settings, run } from "herdr";
import { theme, page, pill, num, guard } from "./style.js";
import { openFile } from "./open.js";
import { fileType } from "./types.js";
import { core } from "./core.js";
import { gitBin, homeOf, repoState, repoTop } from "./repo.js";
import { MODE } from "./mode.js";

const ROW = 28, SHOWN = 60, PAGE = 14, PANEL = 270;
// Herdr stops a script step that runs long (about half a second), so a search works in steps of this many ms.
const FIRST = 10, NEXT = 16;
// Text search: lines shown, lines taken from one file, lines gathered in all, repositories searched at a time.
const TEXT_SHOWN = 120, PER_FILE = 20, TEXT_MAX = 600, AT_ONCE = 6;
const LABEL = {
  file: { hint: "File name: part of it, its capitals (FTO), or folder/name", keys: "↑↓ choose · Enter open · Tab folders · Alt+↑ wider · Esc close" },
  text: { hint: "Text to find in files (3 letters or more)", keys: "↑↓ choose · Enter open at the match · Alt+C case · Alt+W words · Alt+X regex · Tab folders · Alt+↑ wider · Esc close" },
  recent: { hint: "Recent files: type to narrow them", keys: "↑↓ choose · Enter open · Esc close" },
}[MODE];
const slash = path => path.replace(/\\/g, "/").replace(/\/+$/, "");
const lastPart = path => path.slice(path.lastIndexOf("/") + 1);
// A long path cut at its start, so the folders nearest the end stay readable: "…/data/app".
const tail = (path, max = 56) => {
  if (path.length <= max) return path;
  const parts = path.split("/");
  let out = parts.pop();
  while (parts.length && out.length + parts[parts.length - 1].length + 3 <= max) out = `${parts.pop()}/${out}`;
  return `…/${out}`;
};
// What was listed before, shown at once the next time and then refreshed: scope -> { top, repos, files }, folder -> its repositories.
const CACHE = new Map();

// `on`: the machine, null for this computer.
async function git(args, cwd, on) {
  const r = await exec("git", ["-c", "core.quotepath=false", ...args], { cwd, on, timeout: 30000 }).catch(() => null);
  return r && r.code === 0 ? r.stdout : null;
}
const list = out => (out ?? "").split("\0").filter(Boolean);

// The folder to search from: the focused terminal's, else a terminal's in the shown space.
function startFolder() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const tabs = new Set((space?.tabs ?? []).map(t => t.id));
  const cwd = pane?.cwd || f?.cwd || panes().find(p => tabs.has(p.tab) && p.terminal && p.cwd)?.cwd || space?.folder || null;
  return { cwd: cwd ? slash(cwd) : null, space: space?.id, on: space?.machine ?? null };
}

// The shell the walk runs in: the machine's own sh, or on Windows the one Git for Windows brings (its find, grep, sed
// and head come with it). Null when there is none. Only finished lookups are kept.
let gitSh;
async function shell(on) {
  if (on || window()?.platform !== "windows" || settings()?.wsl) return "sh";
  if (gitSh !== undefined) return gitSh;
  const bin = await gitBin();
  if (bin === null) return null; // not kept: tried again next time
  return gitSh = bin ? `${bin}/sh.exe` : null;
}

// Runs a script with its arguments as they are. Git's sh on Windows expands {2}, *, ~ and quotes in the arguments it is
// started with: there they go over as octal codes, which the script's first line turns back.
const DECODE = `for a; do shift; printf -v a %b "$a"; set -- "$@" "$a"; done; `;
const encoded = s => s.replace(/[\x00-\x1f!-*;<>?@[-^`{-\x7f]/g, c => `\\0${c.charCodeAt(0).toString(8).padStart(3, "0")}`);
const runSh = (sh, text, args, on) => sh === "sh"
  ? exec(sh, ["-c", text, "kit", ...args], { on, timeout: 30000 })
  : exec(sh, ["-c", DECODE + text, "kit", ...args.map(encoded)], { on, timeout: 30000 });

// What a walk leaves out besides hidden folders: build output and dependencies. And how many files it lists at most.
const SKIP = ["node_modules", "target", "build", "dist", "out", "venv", "__pycache__"];
const WALK_MAX = 20000;
// $1 the folder, $2 at most so many lines, then the repositories in it (relative paths), which git covers.
const LIST = `PATH=/usr/bin:/bin:$PATH; cd "$1" 2>/dev/null || exit 3; max=$2; shift 2; n=$#; i=0
if command -v rg >/dev/null 2>&1; then
  while [ "$i" -lt "$n" ]; do s=$1; shift; set -- "$@" -g "!/$s/"; i=$((i+1)); done
  rg --files --no-messages -g '!{${SKIP.join(",")}}/' "$@" | head -n "$max"
else
  while [ "$i" -lt "$n" ]; do s=$1; shift; set -- "$@" -o -path "./$s"; i=$((i+1)); done
  find . -mindepth 1 \\( -name '.?*' ${SKIP.map(n => `-o -name ${n}`).join(" ")} "$@" \\) -prune -o -type f -print 2>/dev/null | sed 's|^\\./||' | head -n "$max"
fi`;
// $1 the folder, $2 the text, $3 "-i" or "", $4 "-w" or "", $5 lines per file, $6 lines in all, then the repositories.
// The first line says which tool answered: rg prints path NUL line:column:text, grep path NUL line:text.
const GREP = `PATH=/usr/bin:/bin:$PATH; cd "$1" 2>/dev/null || exit 3; q=$2; ci=$3; w=$4; per=$5; max=$6; prefer=$7; fx=$8; shift 8; n=$#; i=0; rf=; [ "$fx" = -F ] && rf=-F
if command -v rg >/dev/null 2>&1; then
  while [ "$i" -lt "$n" ]; do s=$1; shift; set -- "$@" -g "!/$s/"; i=$((i+1)); done
  echo rg; rg --no-heading --with-filename -n --column $rf -0 --no-messages --max-count="$per" $ci $w -g '!{${SKIP.join(",")}}/' "$@" -e "$q" . | head -n "$max"
elif [ "$prefer" = git ]; then
  while [ "$i" -lt "$n" ]; do s=$1; shift; set -- "$@" ":(exclude,literal)$s"; i=$((i+1)); done
  echo git; git -c core.quotepath=false grep --no-index -n --column -I -z --no-color $fx --max-count="$per" $ci $w -e "$q" -- . ':(exclude,glob)**/.*/**' ${SKIP.map(n => `':(exclude,glob)**/${n}/**'`).join(" ")} "$@" 2>/dev/null | head -n "$max"
else
  while [ "$i" -lt "$n" ]; do s=$1; shift; set -- "$@" --exclude-dir="\${s##*/}"; i=$((i+1)); done
  echo grep; grep -rnI $fx -Z --max-count="$per" $ci $w --exclude-dir='.?*' ${SKIP.map(n => `--exclude-dir=${n}`).join(" ")} "$@" -e "$q" . 2>/dev/null | head -n "$max"
fi`;

// A walked folder's files as git prints its own lists (NUL between them). "" when it cannot be walked.
async function walkList(source) {
  const sh = await shell(source.on);
  if (!sh) return "";
  const r = await runSh(sh, LIST, [source.top, String(WALK_MAX), ...source.skip], source.on).catch(() => null);
  return r ? r.stdout.split("\n").map(l => l.replace(/\r$/, "")).filter(Boolean).join("\0") : "";
}

// Lines with the text in a walked folder, in git grep's form (path NUL line NUL column NUL text, one a line).
// git grep, its output cut where it runs: git grep limits lines per file only, and a common word printed tens of MB,
// more than exec brings back (cut at 8 MiB on Windows, failed on another machine).
const GIT_GREP = `PATH=/usr/bin:/bin:$PATH; cd "$1" 2>/dev/null || exit 3; shift; git -c core.quotepath=false "$@" | head -n ${TEXT_MAX}`;
async function gitGrep(args, cwd, on) {
  // The excluded-file pass needs Git pathspecs. All other paths are literal.
  if (!on && !args.includes("--no-exclude-standard")) {
    const split = args.indexOf("-e"), tail = args.slice(split + 2);
    const flags = args.slice(0, split);
    const result = await core("grep", cwd, {
      query: args[split + 1], cached: flags.includes("--cached"), regex: flags.includes("-E"),
      ignoreCase: flags.includes("-i"), word: flags.includes("-w"), paths: tail.length ? tail.slice(1) : undefined,
    });
    if (typeof result === "string") return result;
  }
  const sh = await shell(on);
  if (!sh) return git(args, cwd, on);
  const r = await runSh(sh, GIT_GREP, [cwd, ...args], on).catch(() => null);
  return r && r.code === 0 ? r.stdout : null;
}

// A repository's lines. On Windows, where opening files is what costs: the index for every file that git status calls
// unchanged (some four times faster on 60,000 files), and the changed and new files from disk, first. Elsewhere, or
// with many changed files, the work tree as a whole: on Linux reading it beats unpacking every file from the index.
// `args`: git grep's options without --untracked.
async function repoGrep(repo, args, q) {
  const whole = () => gitGrep([...args, "--untracked", "-e", q], repo.top, repo.on);
  if (repo.on || window()?.platform !== "windows" || settings()?.wsl) return whole();
  const [index, status] = await Promise.all([
    gitGrep([...args, "--cached", "-e", q], repo.top, repo.on),
    repoStatus(repo)]);
  if (index === null || status === null) return whole();
  const changed = new Map(list(status).map(e => [e.slice(3), e[0] === "D" || e[1] === "D"]));
  if (!changed.size) return index;
  if (changed.size > 200) return whole();
  const live = [...changed].filter(([, gone]) => !gone).map(([path]) => path);
  const disk = live.length ? await gitGrep(["--literal-pathspecs", ...args, "--untracked", "-e", q, "--", ...live], repo.top, repo.on) : "";
  const kept = index.split("\n").filter(rec => rec && !changed.has(rec.slice(0, rec.indexOf("\0"))));
  return [...(disk ?? "").split("\n").filter(Boolean), ...kept].join("\n");
}

// Whether git grep -E would take the pattern, as near as JavaScript can tell.
function validRegex(q) {
  try { new RegExp(q); return true; } catch { return false; }
}

async function walkGrep(source, q, flags) {
  const sh = await shell(source.on);
  if (!sh) return "";
  // On Windows Git's own grep reads a folder some ten times faster than the grep that comes with it (9.4 s against 0.97 s
  // on 25,000 files), as rg would.
  const prefer = !source.on && window()?.platform === "windows" && !settings()?.wsl ? "git" : "";
  const args = [source.top, q, flags.ci ? "-i" : "", flags.word ? "-w" : "", String(PER_FILE), String(TEXT_MAX), prefer, flags.regex ? "-E" : "-F"];
  const r = await runSh(sh, GREP, [...args, ...source.skip], source.on).catch(() => null);
  if (!r) return "";
  const [tool, ...lines] = r.stdout.split("\n"), out = [];
  for (const raw of lines) {
    const line = raw.replace(/\r$/, ""), cut = line.indexOf("\0");
    if (cut < 0) continue;
    // git grep prints path, line, column and text parted by NUL already.
    if (tool.trim() === "git") { out.push(line); continue; }
    const path = line.slice(0, cut).replace(/^\.\//, ""), m = tool.trim() === "rg" ? /^(\d+):(\d+):(.*)$/s.exec(line.slice(cut + 1)) : /^(\d+):(.*)$/s.exec(line.slice(cut + 1));
    const NUL = "\u0000";
    if (m) out.push(tool.trim() === "rg" ? [path, m[1], m[2], m[3]].join(NUL) : [path, m[1], "1", m[2]].join(NUL));
  }
  return out.join("\n");
}

// What a folder is searched as: with git when it is in a repository; else the repositories in it (one level down or
// two) and a walk of the rest. `prefix` goes before the paths shown ("" or a name and "/").
async function folderSources(folder, on, here, prefix) {
  // In a repository git lists and searches the folder itself: run in a folder below the top, it keeps to that folder.
  const found = await repoTop(folder, on);
  // `whole`: the folder is the repository itself, whose state the views share.
  if (found) return [{ top: folder, prefix, here, on, whole: found.toLowerCase() === folder.toLowerCase() }];
  const repos = await reposUnder(folder, on);
  return [...repos.map(r => ({ top: r, prefix: prefix + r.slice(folder.length + 1) + "/", here: false, on })), walkSource(folder, on, repos, prefix, here)];
}
const walkSource = (folder, on, repos, prefix, here) =>
  ({ top: folder, prefix, here, on, walk: true, skip: repos.map(r => (r.top ?? r).slice(folder.length + 1)).filter(Boolean) });

// The workspace: the terminal's folder (the top of its repository when it is in one) and the folders added in the
// Files panel that are not inside it.
async function workspaceFolders(where, lookup) {
  if (!where.cwd) return [];
  const found = await (lookup ?? repoTop(where.cwd, where.on)), main = found ? slash(found) : where.cwd;
  const inside = (a, b) => (a + "/").toLowerCase().startsWith(b.toLowerCase() + "/");
  const out = [main];
  out.inRepo = Boolean(found);
  for (const extra of addedFolders(where)) if (!out.some(f => inside(extra, f))) out.push(extra);
  return out;
}

// The folders added in the Files panel for this space (published by claude-files). They are this computer's.
function addedFolders(where) {
  if (where.on) return [];
  const all = shared("claude-files.roots") ?? {}, space = spaces().find(s => s.id === where.space);
  const key = (space?.folder ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return (all[space?.id ?? ""] ?? all[key] ?? []).map(slash);
}

// Git repositories directly in a folder or one level below. With a sh (another machine, or Git's on Windows) in
// one quick run; else PowerShell, which takes half a second or more to start.
async function reposUnder(folder, on) {
  const sh = await shell(on);
  if (sh) {
    const script = 'for d in "$1"/*/ "$1"/*/*/; do [ -e "$d.git" ] && printf "%s\\n" "${d%/}"; done';
    const r = await runSh(sh, script, [folder], on).catch(() => null);
    return r ? r.stdout.split("\n").map(l => slash(l.trim())).filter(Boolean) : [];
  }
  const quoted = folder.replace(/['‘’]/g, "''");
  const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-ChildItem -LiteralPath '${quoted}' -Directory -Depth 1 -ErrorAction SilentlyContinue | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName '.git') } | ForEach-Object { $_.FullName }`;
  const r = await exec("powershell", ["-NoProfile", "-Command", script], { timeout: 30000 }).catch(() => null);
  return r && r.code === 0 ? r.stdout.split(/\r?\n/).map(l => slash(l.trim())).filter(Boolean) : [];
}

// A folder's key in these lists: the folder, and its machine when not this computer.
const placeKey = (cwd, on) => on ? `${on}|${cwd}` : cwd;

// Pictures and archives turn up last: they are rarely what is looked for.
const DULL = /\.(png|jpe?g|gif|webp|ico|zip|jar|war|class|pdf|docx?|xlsx?|out|log)$/;

// `base`: what every file of this repository starts from in the score (its own repository first, kept-out files later).
// `prefix` is "" or ends with "/".
const entry = (top, rel, prefix, base) => {
  const cut = rel.lastIndexOf("/"), name = rel.slice(cut + 1), dir = cut < 0 ? prefix.slice(0, -1) : prefix + rel.slice(0, cut), lname = name.toLowerCase();
  return { abs: `${top}/${rel}`, name, lname, dir, ldir: dir ? `/${dir.toLowerCase()}/` : "/", base: base - (DULL.test(lname) ? 150 : 0) };
};

// The new (untracked) files in `git status --porcelain=v1 -z` output: "?? path". A rename or copy carries its old
// path as one more field. git status is about twice as fast as `ls-files --others` in a large repository.
const untrackedIn = out => {
  const found = [], parts = String(out ?? "").split("\0");
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (rec.startsWith("?? ")) found.push(rec.slice(3));
    else if (/^[RC]|^.[RC]/.test(rec)) i++;
  }
  return found;
};

// One repository's file names as git prints them. `more`: the files .git/info/exclude keeps out (notes, plans,
// drafts) instead of the tracked and new ones: slower, so it comes second.
async function repoStatus(repo) {
  // What the Files panel or Review read last, when nothing changed since; `whole`: the paths are from this folder.
  if (repo.whole) return (await repoState(repo.top, repo.on))?.files.map(([xy, path]) => `${xy} ${path}\0`).join("") ?? "";
  const data = await core("status", repo.top, {}, repo.on);
  return data ?? git(["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], repo.top, repo.on);
}

async function tracked(repo) {
  const data = await core("index", repo.top, {}, repo.on);
  if (typeof data?.paths === "string") {
    repo.indexId = data.id;
    return data.paths;
  }
  return git(["ls-files", "-z", "--cached"], repo.top, repo.on);
}

async function repoList(repo, more) {
  if (repo.walk) return more ? "" : walkList(repo);
  // Tracked files and the new ones from git status, side by side: faster than one `ls-files --others` walk.
  if (!more) {
    const [cached, status] = await Promise.all([repo.tracked ?? tracked(repo), repoStatus(repo)]);
    if (cached === null) return "";
    const fresh = untrackedIn(status);
    return fresh.length ? `${cached}${cached && !cached.endsWith("\0") ? "\0" : ""}${fresh.join("\0")}\0` : cached;
  }
  // Listing the kept-out files walks the whole tree: not when the exclude file holds only the comments git puts there.
  let exclude = `${repo.top}/.git/info/exclude`, text = await readTextFile(exclude, { on: repo.on }).catch(() => null);
  if (text === null) {
    // A worktree's .git is a file: ask git where its exclude file is.
    const at = (await git(["rev-parse", "--git-path", "info/exclude"], repo.top, repo.on))?.trim();
    if (!at) return "";
    exclude = /^([a-z]:)?\//i.test(at) ? at : `${repo.top}/${at}`;
    text = await readTextFile(exclude, { on: repo.on }).catch(() => null);
  }
  if (!text || !text.split("\n").some(l => l.trim() && !l.trim().startsWith("#"))) return "";
  return await git(["ls-files", "-z", "--others", "--ignored", `--exclude-from=${exclude}`], repo.top, repo.on) ?? "";
}
// The folders .git/info/exclude keeps out, as git pathspecs for a text search: "docs/plans", or the top folder when it
// holds many. Build output and dependencies are left alone even when listed there.
const HEAVY = /^(node_modules|target|build|dist|out|\.gradle|\.m2|\.venv|venv)$/;
function keptOut(text) {
  const tops = new Map();
  for (const rel of list(text)) {
    const parts = rel.split("/"), top = tops.get(parts[0]) ?? { whole: false, under: new Set() };
    if (parts.length < 3) top.whole = true; else top.under.add(parts[1]);
    tops.set(parts[0], top);
  }
  const out = [];
  for (const [name, top] of tops) {
    if (HEAVY.test(name)) continue;
    if (top.whole || top.under.size > 6) out.push(name);
    else for (const sub of top.under) if (!HEAVY.test(sub)) out.push(`${name}/${sub}`);
  }
  return out.slice(0, 40);
}
// Kept per repository for a while: listing the kept-out files takes longer than searching them.
const KEPT = new Map();
async function keptOutOf(repo) {
  const known = KEPT.get(placeKey(repo.top, repo.on));
  if (known && Date.now() - known.at < 120000) return known.specs;
  const specs = keptOut(await repoList(repo, true));
  KEPT.set(placeKey(repo.top, repo.on), { at: Date.now(), specs });
  return specs;
}

// One line of `git grep -n --column -z`: path, line, column and text, parted by NUL. The text is cut to what is
// around the match.
function grepLine(record, repo, more) {
  const parts = record.split("\0");
  if (parts.length < 4) return null;
  const rel = parts[0], line = +parts[1], col = +parts[2], cut = rel.lastIndexOf("/"), full = parts.slice(3).join(" ");
  const lead = full.length - full.trimStart().length, from = Math.max(lead, col - 1 - 36);
  const text = (from > lead ? "…" : "") + full.slice(from, from + 220).replace(/\t/g, "  ").trimEnd();
  return { e: { abs: `${repo.top}/${rel}`, name: rel.slice(cut + 1), dir: cut < 0 ? repo.prefix.slice(0, -1) : repo.prefix + rel.slice(0, cut) }, line, text, note: more ? "kept out" : "" };
}


const letter = c => (c > 47 && c < 58) || (c > 64 && c < 91) || (c > 96 && c < 123);
// Whether a word begins at `i`: after a separator, at a capital after a small letter, at a digit after a letter.
function startsAt(name, i) {
  const c = name.charCodeAt(i);
  if (!letter(c)) return false;
  if (i === 0) return true;
  const p = name.charCodeAt(i - 1);
  if (!letter(p)) return true;
  return (c > 64 && c < 91 && !(p > 64 && p < 91)) || (c < 58 && p > 57);
}

// "FTO" or "FiTrOb" for FileTransferObject: each letter continues a word or begins a later one.
// Only the places where the letter occurs are looked at (found natively), which keeps this cheap on a long list.
const humpAt = [];
function hump(q, e, i, prev) {
  if (i === q.length) return true;
  const name = e.lname, c = q[i];
  if (prev >= 0 && name.charCodeAt(prev + 1) === q.charCodeAt(i)) { humpAt[i] = prev + 1; if (hump(q, e, i + 1, prev + 1)) return true; }
  // The place right after the last letter was tried above, unless this is the first letter.
  for (let s = name.indexOf(c, prev + 1); s >= 0; s = name.indexOf(c, s + 1))
    if ((prev < 0 || s !== prev + 1) && startsAt(e.name, s)) { humpAt[i] = s; if (hump(q, e, i + 1, s)) return true; }
  return false;
}
const humps = (q, e) => hump(q, e, 0, -1) ? humpAt.slice(0, q.length) : null;
const inOrder = (q, name) => { let at = -1; for (let i = 0; i < q.length; i++) if ((at = name.indexOf(q[i], at + 1)) < 0) return false; return true; };

// Where the last fitted word sits in the name: a start index (the word as it is) or the places of its letters.
let fitAt = 0;
// How well a word fits a name, or null. `caps`: typed in capitals, so read as initials first, best where the name has those capitals.
function fit(q, e, caps) {
  const name = e.lname;
  if (caps && inOrder(q, name)) {
    const at = humps(q, e);
    if (at) { fitAt = at; return (at.every((i, n) => e.name[i] === q[n].toUpperCase()) ? 1100 : 900) - (at[at.length - 1] - at[0]) - name.length; }
  }
  const i = name.indexOf(q);
  if (i >= 0) {
    fitAt = i;
    // The whole name, or all of it before the extension.
    const whole = i === 0 && (name.length === q.length || (name.charCodeAt(q.length) === 46 && name.indexOf(".", q.length + 1) < 0));
    return (i === 0 ? 1000 : startsAt(e.name, i) ? 800 : 600) + (whole ? 300 : 0) - name.length;
  }
  if (q.length < 2 || !inOrder(q, name)) return null;
  const at = humps(q, e);
  if (!at) return null;
  fitAt = at;
  return 400 - (at[at.length - 1] - at[0]) - name.length;
}

// "name", "folder/name" or a folder's name alone, as typed; capitals alone are initials.
const words = query => query.trim().replace(/\\/g, "/").replace(/:\d*$/, "").split(/\s+/).filter(Boolean).map(w => {
  const low = w.toLowerCase(), cut = low.lastIndexOf("/");
  return { folder: cut < 0 ? "" : low.slice(0, cut + 1), name: cut < 0 ? low : low.slice(cut + 1), caps: /^[A-Z0-9]{2,}$/.test(w) && /[A-Z]/.test(w) };
});

// A file's score for the typed words, or null: every word must fit. `marks` collects the matched letters' places.
function match(typed, e, marks) {
  let score = e.base;
  for (let n = 0; n < typed.length; n++) {
    const w = typed[n];
    if (w.folder) { if (!e.ldir.includes(w.folder)) return null; score += 100; }
    if (!w.name) continue;
    const s = fit(w.name, e, w.caps);
    if (s !== null) {
      score += s;
      if (marks) { if (typeof fitAt === "number") for (let k = 0; k < w.name.length; k++) marks.push(fitAt + k); else marks.push(...fitAt); }
    } else if (!w.folder && e.ldir.includes(w.name)) score += 50;
    else return null;
  }
  return score;
}

// The best SHOWN of the scored files, in order, with the matched letters of each.
function best(typed, found, scores) {
  let pick = found.map((_e, i) => i);
  if (pick.length > SHOWN * 3) {
    const cut = Float64Array.from(scores).sort()[scores.length - SHOWN];
    pick = pick.filter(i => scores[i] >= cut).slice(0, SHOWN * 12);
  }
  pick.sort((a, b) => scores[b] - scores[a] || found[a].dir.length - found[b].dir.length || (found[a].abs < found[b].abs ? -1 : 1));
  return pick.slice(0, SHOWN).map(i => { const at = []; match(typed, found[i], at); return { e: found[i], at }; });
}

export default class FileFind extends View {
  init(_props, cx) {
    this.query = ""; this.at = 0; this.files = []; this.found = []; this.total = 0; this.state = "Looking for files…"; this.top = null; this.repos = 0;
    this.scroll = ScrollHandle.new(); this.handle = cx.focus_handle(); this.recent = [];
    this.turn = 0; this.typed = 0; this.searching = false; this.pools = []; this.took = null;
    // Text search: the lines found, whether there are more than were gathered, and the repositories to look in.
    this.hits = []; this.more = false; this.textRepos = null; this.searched = "";
    // Choosing a repository: a panel slides in on the right with its own filter box; the file list stays beside it.
    this.picking = false; this.choices = []; this.repoAt = 0; this.repoQuery = ""; this.repoScroll = ScrollHandle.new();
    this.repoInput = InputState.new({ placeholder: "Filter folders" });
    this.repoInput.on("change", (_e, cx) => { this.repoQuery = this.repoInput.value(); this.repoAt = 0; this.repoScroll.scroll_to_item(0); cx.notify(); });
    this.repoInput.on("submit", (_e, cx) => this.choose(this.repoRows()[this.repoAt], cx));
    this.where = startFolder();
    // { kind: "all" | "folder" | "repo", path, on }: all folders, or one chosen (`path`, on machine `on`). Remembered
    // between openings, per space: a folder chosen in one space would hide the others' files. "one", the terminal's
    // folder (its repository), only comes from a search handed over (go to declaration) and shows as the chosen folder.
    const saved = (shared("file-find.places") ?? {})[this.where.space];
    this.scope = ["folder", "repo"].includes(saved?.kind) && saved.path && (saved.on ?? null) === this.where.on ? saved : { kind: "all" };
    this.input = InputState.new({ placeholder: LABEL.hint });
    this.input.on("change", (_e, cx) => {
      const value = this.input.value();
      if (value === this.query) return; // set from code: the search is already under way
      this.query = value; this.search(cx);
    });
    this.input.on("submit", () => { const row = this.rows()[this.at]; if (row) this.open(row); });
    // Find in files' options (Alt+C, Alt+W, Alt+X) and text: the last search's, kept for the next opening.
    const last = MODE === "text" && !checking() ? shared("file-find.last") ?? {} : {};
    // `own` is what is kept: the person's options, without the ones a search handed over is run with.
    this.own = { cased: Boolean(last.cased), word: Boolean(last.word), regex: Boolean(last.regex) };
    Object.assign(this, this.own);
    // A search handed over by the viewer (go to declaration, find usages): { mode, query, from, scope, word, at },
    // taken once while fresh. `word`: whole words only.
    const start = shared("file-find.start");
    if (!checking() && start?.mode === MODE && Date.now() - start.at < 5000) {
      setShared("file-find.start", null);
      if (start.from) this.where = { ...this.where, cwd: slash(start.from), on: start.on ?? null };
      if (start.scope) this.scope = { kind: start.scope };
      // A folder from the Files panel's menu: searched alone.
      if (start.folder) this.scope = { kind: "folder", path: slash(start.folder), on: this.where.on };
      this.query = start.query ?? "";
      // A name handed over matches its case when it has capitals, and as plain text. With no name ("Find in files here")
      // the person types it, and their own options hold.
      if (this.query) { this.word = Boolean(start.word); this.cased = this.query !== this.query.toLowerCase(); this.regex = false; }
      this.input.set_value(this.query);
    } else if (MODE === "text" && !checking()) {
      // The last search, selected, so that typing replaces it; the viewer in front may hand over its selection instead.
      this.offer(last.query ?? "");
      if (shared("md-view")?.files?.[focused()?.tab]) cx.spawn(async cx => { await this.takeSelection(cx); });
      // Find in files starts from the row picked last in this space's Files panel, when it was picked after the folder
      // chosen here: the folder a file is in, the folder above a folder (it and the ones beside it, never above its
      // root), a root as it is.
      const p = shared("claude-files.picked");
      if (p && p.space === this.where.space && (p.on ?? null) === this.where.on && (p.at ?? 0) > (saved?.at ?? 0)) {
        const up = path => path.replace(/\/[^/]*$/, ""), inside = (a, b) => (a + "/").toLowerCase().startsWith(b.toLowerCase() + "/");
        const folder = p.isRoot ? p.path : up(p.path);
        this.scope = { kind: "folder", path: inside(folder, p.root) ? folder : p.root, on: this.where.on };
      }
    }
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    if (checking() || MODE === "recent") this.state = "";
    if (checking()) return;
    if (MODE !== "recent") cx.spawn(async cx => { await this.index(cx); });
    cx.spawn(async cx => {
      await this.loadRecent();
      if (MODE === "recent") {
        // The recent files are the whole list here; the one before the file in front is under the pointer.
        this.files = this.recent.map((r, i) => ({ ...r.e, lname: r.e.name.toLowerCase(), ldir: `/${r.e.dir.toLowerCase()}/`, base: -i }));
        const shown = shared("md-view")?.files?.[focused()?.tab];
        if (this.recent.length > 1 && shown && slash(shown).toLowerCase() === this.recent[0].e.abs.toLowerCase()) this.at = 1;
      }
      cx.notify();
    });
  }

  lookupRoot() {
    if (!this.where.cwd) return null;
    return this.rootLookup ??= repoTop(this.where.cwd, this.where.on);
  }

  // Lists the files of the scope: at once from the last listing, then again from disk.
  async index(cx) {
    const { cwd, on } = this.where, turn = ++this.turn, stale = () => turn !== this.turn;
    const say = text => { this.state = text; cx.notify(); };
    if (!cwd) return say("No folder to search: open a terminal in a project first");
    // All folders: a folder added to the Files panel or taken away makes another listing.
    const scope = this.scope, addedKey = scope.kind === "all" ? addedFolders(this.where).join("|").toLowerCase() : "";
    const key = `${scope.kind}|${placeKey(scope.path ?? cwd, on)}|${addedKey}`, cached = CACHE.get(key);
    const use = (files, index = null) => { this.nativeIndex = index; this.files = files; this.pools = []; this.state = files.length ? "" : "No files here"; this.search(cx); };
    if (cached) {
      this.top = cached.top; this.repos = cached.repos; this.folders = cached.folders; this.capped = cached.capped;
      if (this.files !== cached.files) use(cached.files, cached.index);
      // A listing this fresh is not asked for again: many repositories mean many git runs.
      if (Date.now() - cached.at < (scope.kind === "all" ? 30000 : 3000)) return;
    } else if (MODE === "file") { this.nativeIndex = null; this.files = []; this.pools = []; this.found = []; this.total = 0; say("Looking for files…"); }
    else { this.textRepos = null; this.hits = []; this.total = 0; say("Looking for folders…"); }
    let repos, top, folders = 1;
    if (scope.kind === "repo") { repos = [{ top: scope.path, prefix: "", here: false, on }]; top = scope.path; }
    else if (scope.kind === "folder" || scope.kind === "one") {
      // "one" (handed over by go to declaration) is the terminal's repository as a whole.
      top = scope.kind === "folder" ? scope.path : slash(await repoTop(cwd, on) || cwd);
      repos = await folderSources(top, on, true, "");
    } else {
      // All folders: what the Files panel shows, the terminal's folder (its repository) and the folders added there.
      // Never the folder around them: that can be a whole drive. ↑ Up widens on purpose.
      const list = await workspaceFolders(this.where, this.lookupRoot());
      if (stale()) return;
      top = list[0]; folders = list.length;
      // With added folders each one's paths start with its name, so that they can be told apart.
      repos = (await Promise.all(list.map((f, i) => {
        const prefix = list.length > 1 ? lastPart(f) + "/" : "";
        return i === 0 && list.inRepo ? [{ top: f, prefix, here: true, on }] : folderSources(f, on, i === 0, prefix);
      }))).flat();
    }
    if (scope.kind !== "all" && repos.length === 1 && !repos[0].walk) top = repos[0].top;
    if (stale()) return;
    // The same repository can come from two folders: it is searched once.
    const seen = new Set();
    repos = repos.filter(r => { const k = (r.walk ? "w:" : "") + r.top.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    if (!repos.length) return say("Nothing to search in this folder");
    this.top = top; this.repos = repos.filter(r => !r.walk).length; this.folders = folders; this.capped = false;
    if (MODE === "text") { this.textRepos = repos; this.state = ""; this.searched = ""; this.search(cx); return; }
    let done = 0;
    const each = more => Promise.all(repos.map(async r => {
      const text = await repoList(r, more);
      if (!cached && !more && repos.length > 1 && !stale()) say(`Looking for files… ${++done} of ${repos.length} repositories`);
      return text;
    }));
    // The lists become files 4,000 at a time, with a breath between: one step that makes 60,000 of them at once is
    // stopped by Herdr, and the dialog stayed on "Looking for files…".
    const build = async (texts, more) => {
      const out = [];
      for (let i = 0; i < repos.length; i++) {
        const repo = repos[i], rels = list(texts[i]), base = (repo.here ? 15 : 0) - (more ? 20 : 0);
        for (let k = 0; k < rels.length; k += 4000) {
          for (let j = k, end = Math.min(rels.length, k + 4000); j < end; j++) out.push(entry(repo.top, rels[j], repo.prefix, base));
          await cx.sleep(1);
          if (stale()) return out;
        }
      }
      return out;
    };
    const names = repos.map(r => r.top).join("\n");
    // Only a single unprefixed repository has the worker's exact path order.
    const native = count => repos.length === 1 && !repos[0].prefix && repos[0].indexId && count > 4000
      ? { dir: repos[0].top, id: repos[0].indexId, count } : null;
    let quickFiles = null;
    // A first opening shows the tracked files at once: listing them is some ten times faster than with the new ones.
    if (!cached && repos.some(r => !r.walk)) {
      const quick = await Promise.all(repos.map(async r => r.walk ? "" : (r.tracked = await tracked(r)) ?? ""));
      if (stale()) return;
      if (quick.some(Boolean)) {
        const files = await build(quick, false);
        if (stale()) return;
        quickFiles = files; use(files, native(files.length));
      }
      if (stale()) return;
    }
    const main = await each(false);
    if (stale()) return;
    this.capped = repos.some((r, i) => r.walk && list(main[i]).length >= WALK_MAX);
    // Nothing new on disk: the files shown stay as they are, and so does what was found in them.
    const same = cached && cached.names === names && cached.main.every((text, i) => text === main[i]);
    const unchanged = quickFiles && repos.every((r, i) => (r.tracked ?? "") === main[i]);
    const first = same ? cached.first : unchanged ? quickFiles : await build(main, false);
    if (stale()) return;
    const index = quickFiles ? native(quickFiles.length) : null;
    if (!cached && !unchanged) use(first, index);
    const extra = await each(true);
    if (stale()) return;
    if (same && cached.extra.every((text, i) => text === extra[i])) { cached.at = Date.now(); return; }
    const files = extra.some(Boolean) ? first.concat(await build(extra, true)) : first;
    if (stale()) return;
    // The last few listings only: one of a large repository holds some 10 MB.
    CACHE.delete(key);
    while (CACHE.size >= 4) CACHE.delete(CACHE.keys().next().value);
    CACHE.set(key, { at: Date.now(), top: this.top, repos: this.repos, folders: this.folders, capped: this.capped, names, main, extra, first, files, index });
    if (this.files !== files) use(files, index);
  }

  // With nothing typed: the files open in viewer tabs, then the ones Claude Code wrote last; those of the space's
  // machine only (md-view's .machines says where a tab's file is; its history is this computer's).
  async loadRecent() {
    const on = this.where.on, out = new Map(), add = (path, note) => { const abs = slash(path); if (!out.has(abs.toLowerCase())) out.set(abs.toLowerCase(), { abs, note }); };
    const viewer = shared("md-view") ?? {};
    const tabs = Object.entries(viewer.files ?? {}).filter(([tab]) => (viewer.machines?.[tab] ?? null) === on).map(([, path]) => path);
    const open = new Set(tabs.map(p => slash(p).toLowerCase()));
    if (!on) for (const path of viewer.history ?? []) add(path, open.has(slash(path).toLowerCase()) ? "open" : "");
    for (const path of tabs) add(path, "open");
    try {
      const where = await homeOf(on);
      const wrote = where ? JSON.parse(await readTextFile(`${where}/.claude/run/herdr-recent/recent.json`, { on }) ?? "[]") : [];
      for (const r of wrote.slice().reverse()) if (r?.path) add(r.path, r.kind === "edit" ? "edited" : "new");
    } catch { /* no list yet */ }
    // This space's folders come first. Recent files lists the rest after them, under a line; Find file, which
    // searches this space, leaves them out. A space with no folder known keeps the whole list.
    const roots = (await workspaceFolders(this.where, this.lookupRoot()).catch(() => [])).map(f => slash(f).toLowerCase() + "/");
    let list = [...out.values()];
    if (roots.length) {
      const mine = list.filter(x => roots.some(root => x.abs.toLowerCase().startsWith(root)));
      const others = list.filter(x => !mine.includes(x)).map((x, i) => ({ ...x, other: true, first: i === 0 && mine.length > 0 }));
      list = MODE === "recent" ? [...mine, ...others] : mine;
    }
    this.others = list.filter(x => x.other).length;
    this.recent = list.slice(0, MODE === "recent" ? 50 : 30).map(({ abs, note, other, first }) => {
      const cut = abs.lastIndexOf("/");
      return { e: { abs, name: abs.slice(cut + 1), dir: abs.slice(0, cut) }, at: [], note, other, first };
    });
  }

  // Searches the listed files for what is typed, and is done at once when it can be.
  // - A longer text is looked for only in what the shorter one found (`pools`: one entry per finished search, so
  //   Backspace goes back to an earlier one without searching).
  // - Herdr stops a script step that runs long: the search works for FIRST ms right away and, if not done, goes on
  //   in steps of NEXT ms. A newer key starts over.
  search(cx, narrowed = null) {
    if (MODE === "text") return this.grep(cx);
    const raw = this.query.trim().replace(/\\/g, "/").replace(/:\d*$/, ""), text = raw.toLowerCase();
    const typed = words(this.query), turn = ++this.typed, began = Date.now();
    this.at = 0; this.scroll.scroll_to_item(0);
    if (!typed.length) { this.found = []; this.total = 0; this.searching = false; this.took = null; cx.notify(); return; }
    // A word that gains a "/" may match files the shorter text did not: then the earlier finds do not hold.
    const within = pool => text.startsWith(pool.text) && !text.slice(pool.text.length).includes("/");
    while (this.pools.length && !within(this.pools[this.pools.length - 1])) this.pools.pop();
    const last = this.pools[this.pools.length - 1], again = last?.raw === raw;
    const index = this.nativeIndex;
    if (index && !last && !narrowed && typed.every(w => !w.folder && w.name)) {
      this.searching = true; cx.notify();
      cx.spawn(async cx => {
        const hits = await core("candidates", index.dir, { id: index.id, words: typed.map(w => w.name) });
        if (turn !== this.typed || index !== this.nativeIndex) return;
        // Untracked and explicitly included files follow the tracked portion.
        const pool = Array.isArray(hits) && hits.length < index.count / 2
          ? hits.map(i => this.files[i]).concat(this.files.slice(index.count)) : this.files;
        this.search(cx, pool);
      });
      return;
    }
    const pool = again ? [] : last ? last.found : narrowed ?? this.files;
    const found = again ? last.found : [], scores = again ? last.scores : [];
    let i = 0;
    const scan = budget => {
      const until = Date.now() + budget;
      while (i < pool.length) {
        for (const end = Math.min(pool.length, i + 400); i < end; i++) { const s = match(typed, pool[i], null); if (s !== null) { found.push(pool[i]); scores.push(s); } }
        if (Date.now() >= until) break;
      }
      return i >= pool.length;
    };
    const finish = () => {
      if (!again) { this.pools.push({ raw, text, found, scores }); if (this.pools.length > 40) this.pools.shift(); }
      this.total = found.length; this.found = best(typed, found, scores); this.searching = false; this.took = Date.now() - began; cx.notify();
    };
    if (scan(FIRST)) return finish();
    this.searching = true; cx.notify();
    cx.spawn(async cx => {
      for (;;) {
        await cx.sleep(1);
        if (turn !== this.typed) return;
        if (scan(NEXT)) break;
      }
      finish();
    });
  }

  // Text search: asks git in every repository of the scope, a few at a time, once the typing pauses. Tracked and new
  // files come first, then the folders .git/info/exclude keeps out. A newer key starts over.
  grep(cx) {
    const q = this.query.trim(), turn = ++this.typed, began = Date.now(), repos = this.textRepos;
    const key = JSON.stringify([q, this.cased, this.word, this.regex]);
    this.at = 0; this.scroll.scroll_to_item(0);
    this.bad = this.regex && q.length >= 3 && !validRegex(q);
    if (q.length < 3 || !repos || this.bad) { this.hits = []; this.total = 0; this.more = false; this.searching = false; this.took = null; this.searched = ""; cx.notify(); return; }
    // Back at the text whose lines are shown: nothing to ask again.
    if (key === this.searched) { this.searching = false; cx.notify(); return; }
    this.searching = true; cx.notify();
    cx.spawn(async cx => {
      await cx.sleep(this.where.on ? 250 : 100);
      const stale = () => turn !== this.typed;
      if (stale()) return;
      const flags = { ci: !this.cased, word: this.word, regex: this.regex };
      const args = ["grep", "-n", "--column", "-I", "-z", "--no-color", flags.regex ? "-E" : "-F", `--max-count=${PER_FILE}`,
        ...(flags.ci ? ["-i"] : []), ...(flags.word ? ["-w"] : [])];
      const hits = [], seen = new Set();
      const take = (repo, out, more) => {
        for (const record of (out ?? "").split("\n")) {
          if (hits.length >= TEXT_MAX) break;
          const hit = record ? grepLine(record, repo, more) : null, id = hit ? `${hit.e.abs.toLowerCase()}:${hit.line}` : "";
          if (hit && !seen.has(id)) { seen.add(id); hits.push(hit); }
        }
      };
      const show = () => { this.total = hits.length; this.more = hits.length >= TEXT_MAX; this.hits = hits.slice(0, TEXT_SHOWN); cx.notify(); };
      // This repository first, so its lines lead the list.
      const order = repos.slice().sort((a, b) => Number(b.here) - Number(a.here));
      for (const more of [false, true]) {
        for (let i = 0; i < order.length && hits.length < TEXT_MAX; i += AT_ONCE) {
          const part = order.slice(i, i + AT_ONCE);
          const outs = await Promise.all(part.map(async repo => {
            const specs = more ? await keptOutOf(repo) : null;
            if (more && !specs.length) return "";
            if (repo.walk) return more ? "" : walkGrep(repo, q, flags);
            return more ? gitGrep([...args, "--untracked", "--no-exclude-standard", "-e", q, "--", ...specs], repo.top, repo.on) : repoGrep(repo, args, q);
          }));
          if (stale()) return;
          part.forEach((repo, n) => take(repo, outs[n], more));
          if (outs.some(Boolean)) show();
        }
      }
      this.searching = false; this.searched = key; this.took = Date.now() - began;
      setShared("file-find.last", { query: q, ...this.own });
      show();
    });
  }

  repoRows() {
    const q = this.repoQuery.trim().toLowerCase();
    return q ? this.choices.filter(r => r.label.toLowerCase().includes(q)) : this.choices;
  }

  rows() {
    if (MODE === "text") return this.hits;
    if (this.query.trim()) return this.found;
    // Folders under the searched place are shown from its root, like the results.
    const top = this.top ? this.top.toLowerCase() + "/" : null;
    return this.recent.map(r => top && r.e.dir.toLowerCase().concat("/").startsWith(top) ? { ...r, e: { ...r.e, dir: r.e.dir.slice(top.length) } } : r);
  }

  setScope(scope, cx) {
    this.picking = false;
    // The time is kept with it: a row picked in the Files panel after it wins, one picked before does not.
    this.scope = scope; setShared("file-find.places", { ...(shared("file-find.places") ?? {}), [this.where.space]: { ...scope, at: Date.now() } });
    this.input.focus();
    cx.spawn(async cx => { await this.index(cx); });
    cx.notify();
  }

  // Slides the folders in from the right (the workspace's folders and the repositories in them); typing then filters
  // them until one is chosen.
  pick(cx) {
    if (this.picking) return this.unpick(cx);
    this.picking = true; this.repoQuery = ""; this.repoAt = 0;
    this.repoInput.set_value(""); this.repoInput.focus();
    cx.spawn(async cx => {
      const { on } = this.where, list = await workspaceFolders(this.where), rows = [];
      for (const folder of list) {
        // A folder that is a repository is marked so; one that is not lists the repositories in it.
        const top = await repoTop(folder, on) ?? "";
        rows.push({ top: folder, folder: true, repo: top.toLowerCase() === folder.toLowerCase(), label: folder });
        if (!top) for (const r of await reposUnder(folder, on)) rows.push({ top: r, folder: false, label: `${lastPart(folder)}/${r.slice(folder.length + 1)}` });
      }
      const seen = new Set();
      this.choices = rows.filter(r => !seen.has(r.top.toLowerCase()) && seen.add(r.top.toLowerCase()));
      // The chosen folder under the pointer, else the first.
      const now = this.scope.path?.toLowerCase();
      this.repoAt = Math.max(0, this.repoRows().findIndex(r => r.top.toLowerCase() === now));
      this.repoScroll.scroll_to_item(this.repoAt);
      cx.notify();
    });
    cx.notify();
  }

  unpick(cx) {
    this.picking = false;
    this.input.focus();
    cx.notify();
  }

  choose(choice, cx) {
    if (choice) this.setScope({ kind: choice.folder ? "folder" : "repo", path: choice.top, on: this.where.on }, cx);
  }

  // Tab: all folders, then the panel to choose one from, and back.
  nextScope(cx) {
    if (this.picking) return this.unpick(cx);
    if (this.scope.kind === "all") this.pick(cx);
    else this.setScope({ kind: "all" }, cx);
  }

  // Alt+Up: the searched folder's parent, which is that folder and the ones beside it.
  up(cx) {
    const from = this.scope.path ?? (this.scope.kind === "one" ? this.top ?? this.where.cwd : null);
    const parent = from?.replace(/\/[^/]*$/, "");
    if (!parent || parent === from || /^[a-z]:$/i.test(parent) && from.length <= 3) return;
    this.setScope({ kind: "folder", path: parent, on: this.where.on }, cx);
  }

  close() { closeOverlay(props().overlay); }

  // Puts text in the box, selected, as the query.
  offer(text) {
    this.query = text;
    this.input.set_value(text);
    this.input.set_selected_range({ start: 0, end: text.length });
  }

  toggle(name, cx) {
    this.own[name] = this[name] = !this[name];
    this.input.focus();
    this.search(cx);
  }

  // The selection (or the name under the caret) of the viewer in front, asked for when the dialog opens. Taken while
  // the box still holds what the dialog put there.
  async takeSelection(cx) {
    const asked = Date.now(), offered = this.query;
    run("md-view.selection");
    for (let i = 0; i < 25; i++) {
      await cx.sleep(20);
      const got = shared("file-find.selection");
      if (!got || got.at < asked) continue;
      if (got.text && this.input.value() === offered) {
        this.offer(got.text);
        if (this.regex) this.regex = this.own.regex = false; // a selection is meant as it is written
        this.search(cx);
      }
      return;
    }
  }

  open(row) {
    this.close();
    // "Foo.java:120" in Find file: the name finds the file, the number is the line to open it at.
    const asked = MODE === "file" ? /:(\d+)$/.exec(this.query.trim()) : null;
    // A hit of Find in files selects the text found.
    const q = this.query.trim(), mark = MODE === "text" && row.line ? { find: q, ci: !this.cased, re: this.regex } : undefined;
    openFile(row.e.abs, this.where.space, row.line ?? (asked ? Number(asked[1]) : undefined), this.where.on ?? undefined, mark);
  }

  moveRepo(by) {
    const n = this.repoRows().length;
    if (!n) return;
    this.repoAt = Math.abs(by) > 1 ? Math.max(0, Math.min(n - 1, this.repoAt + by)) : (this.repoAt + by + n) % n;
    this.repoScroll.scroll_to_item(this.repoAt);
  }

  move(by) {
    if (this.picking) return this.moveRepo(by);
    const n = this.rows().length;
    if (!n) return;
    this.at = Math.abs(by) > 1 ? Math.max(0, Math.min(n - 1, this.at + by)) : (this.at + by + n) % n;
    this.scroll.scroll_to_item(this.at);
  }

  icon(name, t) {
    const type = fileType(name);
    if (type?.icon) return svg(type.icon).size(14).flex_none().text_color(type.color);
    if (type?.text) return h_flex().w(14).h(14).flex_none().justify_center().items_center().text_size(type.text.length > 1 ? 8.5 : 11).font_bold().text_color(type.color).child(type.text);
    return svg("mods/claude-files/file.svg").size(14).flex_none().text_color(t.muted);
  }

  // The name with the matched letters in the accent color.
  name(row, t) {
    const hit = new Set(row.at), parts = [];
    for (let i = 0; i < row.e.name.length; i++) {
      const on = hit.has(i), last = parts[parts.length - 1];
      if (last && last.on === on) last.text += row.e.name[i]; else parts.push({ on, text: row.e.name[i] });
    }
    return h_flex().flex_none().max_w(420).overflow_hidden().text_color(t.foreground)
      .children(parts.map(p => p.on ? div().flex_none().font_bold().text_color(t.accent).child(p.text) : div().flex_none().child(p.text)));
  }

  // A found line: the file and line number, the text with what was typed marked, and the folder.
  textRow(r, i, t) {
    const q = this.query.trim().toLowerCase(), at = q ? r.text.toLowerCase().indexOf(q) : -1;
    const parts = at < 0 ? [[r.text, false]] : [[r.text.slice(0, at), false], [r.text.slice(at, at + q.length), true], [r.text.slice(at + q.length), false]];
    const dim = i === this.at ? t.muted : t.dim; // readable on the selected row too
    // A space at the edge of a piece would be dropped: keep it as a no-break space.
    const piece = ([text, on]) => { const el = div().flex_none().child(text.replace(/ /g, "\u00a0")); return on ? el.font_bold().text_color(t.accent) : el; };
    return h_flex().id(`ff-${i}`).h(ROW).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.selected)).when(i !== this.at, el => el.hover(s => s.bg(t.hover))).on_click(() => this.open(r))
      .child(this.icon(r.e.name, t))
      .child(h_flex().flex_none().max_w(260).overflow_hidden().child(div().flex_none().text_color(t.foreground).child(r.e.name)).child(div().flex_none().text_color(dim).child(`:${r.line}`)))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().text_size(12).text_color(t.muted).children(parts.filter(p => p[0]).map(piece)))
      .child(div().flex_none().max_w(210).truncate().text_size(11).text_color(dim).child(r.e.dir));
  }

  row(r, i, t) {
    if (MODE === "text") return this.textRow(r, i, t);
    const dim = i === this.at ? t.muted : t.dim;
    return h_flex().id(`ff-${i}`).h(ROW).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.selected)).when(i !== this.at, el => el.hover(s => s.bg(t.hover))).on_click(() => this.open(r))
      // The first file from outside this space's folders: a line above it.
      .when(Boolean(r.first) && !this.query.trim(), el => el.border_t(1).border_color(t.border))
      .child(this.icon(r.e.name, t))
      .child(this.name(r, t))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(dim).child(r.e.dir))
      .when(!!r.note, el => el.child(div().flex_none().text_size(10.5).text_color(r.note === "new" ? t.accent : r.note === "edited" ? t.ansi4 : dim).child(r.note)));
  }

  // The panel that slides in from the right: a filter box and the folders, the searched one marked. A folder shows
  // where it is; a repository the folder it is in, and "repo".
  repoPanel(t) {
    const rows = this.repoRows(), now = this.scope.path?.toLowerCase() ?? null;
    const line = (r, i) => {
      const dim = i === this.repoAt ? t.muted : t.dim, name = lastPart(r.top), on = now ? r.top.toLowerCase() === now : false;
      const folder = r.folder ? r.top.slice(0, -name.length - 1) : r.label.slice(0, -name.length).replace(/\/$/, "");
      return h_flex().id(`ff-repo-${i}`).h(ROW).flex_none().px(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(i === this.repoAt, el => el.bg(t.selected)).when(i !== this.repoAt, el => el.hover(s => s.bg(t.hover))).on_click((_e, cx) => this.choose(r, cx))
        .child(svg("mods/claude-files/folder.svg").size(14).flex_none().text_color(on ? t.accent : t.muted))
        .child(div().flex_none().max_w(170).truncate().text_color(on ? t.accent : t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(dim).child(folder))
        .when(!r.folder || r.repo, el => el.child(div().flex_none().text_size(10.5).text_color(dim).child("repo")));
    };
    // The width moves natively between 0 and PANEL; what is inside keeps its width and is cut off meanwhile.
    return div().id("ff-repos").h_full().flex_none().overflow_hidden().w(this.picking ? PANEL : 0).transition("width", { duration: 170, easing: "ease-out" })
      .child(v_flex().w(PANEL).h_full().pl(10).gap(6).border_l(1).border_color(t.border)
        .child(h_flex().h(28).flex_none().px(8).gap(6).items_center().rounded(7).border_1().border_color(t.border).bg(t.background)
          .child(Input.new(this.repoInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(rows.length
          ? v_flex().id("ff-repo-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.repoScroll).children(rows.map(line))
          : div().flex_1().px(8).text_size(11.5).text_color(t.dim).child(this.choices.length ? "No folder with that name" : "Looking for folders…"))
        .child(div().flex_none().px(8).text_size(11).text_color(t.dim).child(`${rows.length} folder${rows.length === 1 ? "" : "s"} · Enter chooses · Esc back`)));
  }

  // Nothing found with an option on: which ones, and the keys that turn them off. It stays while the next text is looked for.
  narrowed() {
    if (MODE !== "text" || !this.searched || this.hits.length) return "";
    const on = [this.cased && "Match case (Alt+C)", this.word && "Words (Alt+W)", this.regex && "Regex (Alt+X)"].filter(Boolean);
    if (!on.length) return "";
    return on.length === 1 ? `${on[0]} is on: turn it off to find more` : `${on.slice(0, -1).join(", ")} and ${on[on.length - 1]} are on: turn them off to find more`;
  }

  render() {
    const t = theme(), rows = this.rows(), typed = !!this.query.trim(), kind = this.picking ? "pick" : this.scope.kind;
    const more = (this.folders ?? 1) - 1;
    const place = `${tail(this.top ?? this.where.cwd ?? "")}${more ? ` and ${more} added folder${more > 1 ? "s" : ""}` : ""}${this.repos > 1 ? ` · ${this.repos} repositories` : ""}`;
    // An empty result says where it looked and how to look wider.
    const all = this.scope.kind === "all", top = this.top ?? this.scope.path ?? this.where.cwd ?? "", parent = top.includes("/") ? top.replace(/\/[^/]*$/, "") : "";
    const nothing = all ? `Nothing in ${more ? "all folders" : lastPart(top) || "this folder"}`
      : `Nothing in ${lastPart(top)} · Tab: all folders${parent && !/^[a-z]:$/i.test(parent) ? ` · Alt+↑: ${lastPart(parent) || "/"}` : ""}`;
    const count = rows.length ? (this.total > rows.length ? `first ${rows.length} of ${this.total}${this.more ? "+" : ""}` : `${this.total} found`) : nothing;
    const note = this.state || (MODE === "text"
      ? this.query.trim().length < 3 ? (typed ? "Type 3 letters or more" : `Text in ${place}`) : (this.bad ? "Not a valid regular expression · Alt+X: plain text" : [this.cased && "Match case", this.word && "Words", this.regex && "Regex", ""].filter(s => s !== false).join(" · ") + (this.searching ? (rows.length ? `${count} · still searching…` : "Searching…") : count + (this.took === null ? "" : ` · ${this.took} ms`)))
      : typed
        ? this.searching ? "Searching…" : count + (this.took === null ? "" : ` · ${this.took} ms`)
        : MODE === "recent" ? `${this.recent.length} recent files${this.others ? ` · ${this.others} from other folders, under the line` : ""}`
          : `${this.files.length} files in ${place}${this.capped ? ` · a folder stopped at ${WALK_MAX} files: choose a smaller one` : ""}`);
    const chip = (id, label, on, act) => pill(h_flex(), on, t).id(id).px(10).h(26).flex_none().max_w(190).items_center().cursor_pointer().text_size(12)
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => act(cx)).child(div().truncate().child(label));
    const option = (id, label, tip, on, act) => div().id(id).px(5).h(22).flex_none().rounded(5).flex().items_center().cursor_pointer()
      .text_size(11.5).font_family("monospace").accessibility_label(tip).tooltip(tip)
      .when(on, el => el.bg(t.selected).text_color(t.foreground)).when(!on, el => el.text_color(t.dim).hover(s => s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => act(cx)).child(label);
    const chosen = this.scope.kind === "all" ? "Choose folder ▾" : `${lastPart(this.scope.path ?? this.top ?? this.where.cwd ?? "")} ▾`;
    return page(v_flex(), t).id(`${MODE}-find`).track_focus(this.handle).size_full().min_h(0).p(14).gap(8).text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") { if (!this.picking) return this.close(); this.unpick(cx); }
        else if (k === "down") this.move(1);
        else if (k === "up" && e.modifiers?.alt && MODE !== "recent") this.up(cx);
        else if (k === "up") this.move(-1);
        else if (k === "pagedown") this.move(PAGE);
        else if (k === "pageup") this.move(-PAGE);
        else if (k === "tab" && MODE !== "recent") this.nextScope(cx);
        else if (k === "r" && e.modifiers?.alt && MODE !== "recent") this.pick(cx);
        else if (MODE === "text" && e.modifiers?.alt && ["c", "w", "x"].includes(k)) this.toggle({ c: "cased", w: "word", x: "regex" }[k], cx);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().flex_none().gap(8).items_center()
        .child(h_flex().h(36).flex_1().min_w(0).px(10).gap(8).items_center().rounded(10).border_1().border_color(t.border).bg(t.panel)
          .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none().text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))
          .when(MODE === "text", el => el.child(h_flex().flex_none().gap(2)
            .child(option("ff-case", "Cc", "Match case (Alt+C)", this.cased, cx => this.toggle("cased", cx)))
            .child(option("ff-word", "W", "Words (Alt+W)", this.word, cx => this.toggle("word", cx)))
            .child(option("ff-regex", ".*", "Regex (Alt+X)", this.regex, cx => this.toggle("regex", cx))))))
        .when(MODE !== "recent", el => el.child(h_flex().flex_none().gap(4)
          .child(chip("ff-all", "All folders", kind === "all", cx => this.setScope({ kind: "all" }, cx)))
          .child(chip("ff-pick", chosen, kind !== "all", cx => this.pick(cx)))
          .when(kind !== "all" && kind !== "pick", el => el.child(chip("ff-up", "↑ Up", false, cx => this.up(cx)))))))
      .child(h_flex().flex_1().min_h(0).items_stretch()
        .child(v_flex().flex_1().min_w(0).min_h(0).gap(8)
          .when(MODE === "file" && !typed && rows.length > 0, el => el.child(div().flex_none().px(4).text_size(11).text_color(t.dim).child("Recently opened and written files")))
          .when(rows.length > 0, el => el.child(v_flex().id("ff-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
            .children(rows.map((r, i) => this.row(r, i, t)))))
          .when(rows.length === 0, el => el.child(h_flex().flex_1().min_w(0).items_center().justify_center().text_size(12.5).text_color(t.muted).child(this.narrowed()))))
        .child(this.repoPanel(t)))
      .child(h_flex().flex_none().px(4).gap(10).items_center().text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(note))
        .child(div().flex_none().child(LABEL.keys)));
  }
}

guard(FileFind);
