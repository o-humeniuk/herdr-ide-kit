// Ctrl+click on a path in a terminal: a file opens as a tab beside that terminal's tabs, at the line of "path:12", as
// from the Files panel; a folder opens in the system's file manager. What the viewer cannot show goes to the system's
// program for it.
import { exec, readTextFile, run, settings, window } from "herdr";
import { openFile } from "./open.js";

const SYSTEM = /\.(png|jpe?g|gif|bmp|ico|webp|tiff?|psd|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|zip|7z|rar|gz|tgz|bz2|xz|tar|jar|war|ear|exe|msi|dll|so|dylib|class|mp3|wav|flac|ogg|mp4|mkv|avi|mov|webm|woff2?|ttf|otf|eot|sqlite|db)$/i;
// Read as text without asking: the viewer's own types.
const TEXT = /\.(md|markdown|txt|log|java|kt|kts|groovy|gradle|scala|py|go|rb|php|lua|rs|c|h|cpp|cs|js|mjs|cjs|jsx|ts|tsx|json|jsonc|json5|xml|xsd|xsl|wsdl|bpmn|rptdesign|rptlibrary|tld|fmx|html|htm|xhtml|jsp|jspf|ftl|ftlh|http|vue|css|scss|less|yaml|yml|toml|properties|ini|conf|cfg|sql|drl|sh|bash|ps1|bat|cmd|tf|tfvars|hcl|csv|svg|patch|diff)$/i;

// The file manager, showing the folder. On Windows Herdr's own opener does it ("pass"): it runs in the window that was
// clicked, so Explorer comes to the front. Explorer started by `exec` (also through `start`) stayed behind Herdr.
async function showFolder(path) {
  if (window()?.platform === "windows") return "pass";
  try { await exec(window()?.platform === "macos" ? "open" : "xdg-open", [path], { timeout: 10000 }); return "handled"; }
  catch { return "pass"; }
}

// A folder in the file manager, started here. With WSL on, programs run in the distro: Explorer is reached by its .exe
// name, and a Linux path is turned into one it can open (\\wsl.localhost\...) by wslpath, in the same process.
function openFolder(path) {
  const platform = window()?.platform;
  const windowsPath = /^[a-z]:[\\/]/i.test(path);
  if (platform === "windows" && settings()?.wsl && !windowsPath)
    return exec("sh", ["-c", 'exec explorer.exe "$(wslpath -w "$1")"', "folder", path], { timeout: 10000 });
  if (platform === "windows") return exec("explorer.exe", [path.replace(/\//g, "\\")], { timeout: 10000 });
  return exec(platform === "macos" ? "open" : "xdg-open", [path], { timeout: 10000 });
}

// Herdr reads no folder: that is how one is told from a file, without starting a process. Other errors are
// "unreadable": on Windows also text with a colon after the name, which reads as an NTFS stream ("a.py:12 see").
async function kindOf(path, on) {
  try { return (await readTextFile(path, { on })) === null ? "missing" : "file"; }
  catch (e) { return /not a regular file/i.test(String(e?.message ?? e)) ? "folder" : "unreadable"; }
}

// A path with its line: "path:12", "path:12:5", "path:12-30", "path#L12-L30" and Maven's "path:[12,5]". Maven writes
// a Windows path as "/C:/...": the slash goes. { path, line }, line undefined when there is none.
export function splitLine(text) {
  const drive = t => t.replace(/^\/([a-z]:[\\/])/i, "$1");
  const m = /^(.+?)(?::(\d+)(?:-\d+)?(?::\d+)?|:\[(\d+),\d+\]|#L(\d+)(?:-L?\d+)?):?$/.exec(text);
  if (!m || /^\/?[a-z]$/i.test(m[1])) return { path: drive(text), line: undefined };
  return { path: drive(m[1]), line: Number(m[2] ?? m[3] ?? m[4]) };
}

// Herdr's link can run on past a path into the words after it ("docs/notes.md is updated"), and the whole of it is
// then missing. Cut it back at a space to the longest part that exists, without trailing punctuation, and take its
// ":12" or ":12:5" as the line. Null when no part exists.
async function cutPath(path, on) {
  for (let at = path.lastIndexOf(" "), tries = 0; at > 0 && tries < 12; at = path.lastIndexOf(" ", at - 1), tries++) {
    const text = path.slice(0, at).replace(/[\s.,;!?'"`)\]}>]+$/, "");
    const { path: part, line } = splitLine(text);
    if (!part || /[\s:]$/.test(part)) continue;
    const kind = await kindOf(part, on);
    if (kind === "file" || kind === "folder") return { path: part, line, kind };
  }
  return null;
}

// The first of these paths that is a folder on that machine, in one process: Herdr's read gives null for a remote
// folder, as for a missing path. Each path is the clicked text, then cut back at a space as in cutPath.
async function remoteFolder(path, on) {
  const paths = [path];
  for (let at = path.lastIndexOf(" "); at > 0 && paths.length < 13; at = path.lastIndexOf(" ", at - 1))
    paths.push(path.slice(0, at).replace(/[\s.,;!?'"`)\]}>]+$/, ""));
  const script = 'for p; do [ -n "$p" ] && [ -d "$p" ] && { printf %s "$p"; exit 0; }; done; exit 1';
  const r = await exec("sh", ["-c", script, "folders", ...paths], { on, timeout: 10000 }).catch(() => null);
  return r && r.code === 0 && r.stdout ? r.stdout : null;
}

// A terminal on that machine, in the folder, beside the terminal that was clicked (its pane is focused first, since
// terminal.open splits the focused one).
function terminalAt(folder, source) {
  if (source.pane) run("pane.focus", { pane: source.pane });
  run("terminal.open", { folder, place: "right" });
}

// A path clicked in a terminal on another machine: Herdr gives no path for it, so it is made here from the text and
// the terminal's folder, and read on that machine. A file opens in the viewer, a folder in a terminal there; anything
// else is left to Herdr.
async function remoteLink(link, source) {
  const on = source.machine;
  let text = String(link.raw ?? "").trim(), line = link.line;
  const uri = /^file:\/\/[^/]*(\/.*)$/i.exec(text);
  if (uri) { try { text = decodeURIComponent(uri[1]); } catch { return "pass"; } }
  else {
    const split = splitLine(text);
    text = split.path; line = line ?? split.line;
  }
  if (text.startsWith("~/") || text === "~") {
    const home = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 10000 }).catch(() => null);
    if (!home || home.code !== 0 || !home.stdout) return "pass";
    text = home.stdout + text.slice(1);
  } else if (!text.startsWith("/")) {
    if (!source.cwd) return "pass";
    text = `${source.cwd.replace(/\/+$/, "")}/${text.replace(/^\.\//, "")}`;
  }
  let path = text, kind = await kindOf(path, on);
  if (kind !== "file" && /\s/.test(path)) {
    const found = await cutPath(path, on);
    if (found) { path = found.path; kind = found.kind; line = found.line ?? line; }
  }
  if (kind !== "file") {
    const folder = await remoteFolder(text, on);
    if (!folder) return "pass";
    terminalAt(folder, source);
    return "handled";
  }
  if (SYSTEM.test(path)) return "pass";
  openFile(path, source.space, line, on);
  return "handled";
}

export async function handleLink({ link, source }) {
  if (!link.path && source?.machine) return remoteLink(link, source);
  let path = link.path, line = link.line, cut = false;
  // Herdr resolves "path:12" and its ranges; Maven's "/C:/.../B.java:[12,5]" it may not: read from the text.
  if (!path || (line === undefined && /:\[\d+,\d+\]$/.test(link.raw ?? ""))) {
    const split = splitLine(String(link.raw ?? "").trim());
    if (split.line !== undefined && await kindOf(split.path) === "file") { path = split.path; line = split.line; }
    else if (!path) return "pass";
  }
  if (SYSTEM.test(path)) return "pass";
  let kind = TEXT.test(path) && !/\s/.test(path) ? "file" : await kindOf(path);
  if ((kind === "missing" || kind === "unreadable") && /\s/.test(path)) {
    const found = await cutPath(path);
    if (found) { ({ path, line, kind } = found); cut = true; }
  }
  // As before: the viewer shows why a file it cannot read failed.
  if (kind === "unreadable") kind = "file";
  if (kind === "folder") {
    if (!cut) return showFolder(path);
    // Herdr's opener would get the uncut text, so a cut folder is opened here, on Windows behind Herdr's window.
    try { await openFolder(path); } catch {}
    return "handled";
  }
  if (kind === "missing" && !TEXT.test(path)) return "pass";
  if (cut && SYSTEM.test(path)) return "pass";
  openFile(path, source?.space, line);
  return "handled";
}
