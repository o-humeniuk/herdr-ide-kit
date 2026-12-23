// Go to declaration and find usages in the viewer, without a language server: git finds the file.
// - A Java (or Kotlin, Groovy, Scala) type opens <Name>.java: the one an import names, else the one in the same
//   folder, else the only one. Several left: Find file opens with the name typed.
// - An ExtJS class string ('App.view.Main', or App.view.Main in a .js file) opens the file with its Ext.define;
//   an xtype ('mainpanel') the file with alias 'widget.mainpanel'.
// - Nothing found in the repository: Find file or Find in files opens on all repositories around it.
import { exec, run, setShared } from "herdr";
import { repoTop } from "./repo.js";
import { openFile } from "./open.js";
import { parseFrame, resolveFrame, spaceDirs } from "./frames.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const TYPE_FILES = ["java", "kt", "groovy", "scala"];
// Types a Java file uses without an import.
const JAVA_LANG = new Set(("String Object Integer Long Boolean Double Float Short Byte Character Number Math System Thread Runnable " +
  "Exception RuntimeException Throwable Error Iterable Comparable Enum Record Class Void StringBuilder Override Deprecated " +
  "FunctionalInterface SuppressWarnings SafeVarargs AutoCloseable CharSequence IllegalArgumentException IllegalStateException " +
  "NullPointerException UnsupportedOperationException InterruptedException").split(" "));
const esc = s =>s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `on`: the machine the file is on, null for this computer.
async function git(args, cwd, on) {
  const r = await exec("git", [...READ, ...args], { cwd, on, timeout: 20000 }).catch(() => null);
  return r && r.code === 0 ? r.stdout : null;
}

// What is under the cursor at `offset` of `text`: the identifier, the dotted name around it, the quoted string it is
// in (on that line), and the line's text before that string.
export function wordAt(text, offset) {
  const start = text.lastIndexOf("\n", offset - 1) + 1, endAt = text.indexOf("\n", offset), end = endAt < 0 ? text.length : endAt;
  const line = text.slice(start, end), at = offset - start;
  const span = re => { let a = at, b = at; while (a > 0 && re.test(line[a - 1])) a--; while (b < line.length && re.test(line[b])) b++; return line.slice(a, b); };
  const word = span(/[\w$]/), dotted = span(/[\w$.]/).replace(/^\.+|\.+$/g, "");
  let quoted = null, before = "";
  for (const m of line.matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g)) {
    if (m.index < at && at <= m.index + m[0].length - 1) { quoted = m[2]; before = line.slice(0, m.index); break; }
  }
  return { word, dotted, quoted, before };
}

// The line of a declaration in a file, from a git grep pattern; 1 when not found.
async function lineOf(top, rel, pattern, on) {
  const out = await git(["grep", "-n", "-I", "-E", "-e", pattern, "--", rel], top, on);
  const first = out?.split("\n").find(Boolean);
  return first ? Number(first.split(":")[1]) || 1 : 1;
}

// Files that git grep finds for a pattern, with the line of the first hit.
async function grepFiles(top, pattern, on) {
  const out = await git(["grep", "-n", "-I", "--untracked", "-E", "-e", pattern], top, on);
  const files = new Map();
  for (const rec of (out ?? "").split("\n")) {
    const m = /^(.*?):(\d+):/.exec(rec);
    if (m && !files.has(m[1])) files.set(m[1], Number(m[2]));
  }
  return [...files].map(([rel, line]) => ({ rel, line }));
}

const findDialog = (mode, query, from, scope, word = false, on = null) => {
  setShared("file-find.start", { mode, query, from, on, scope, word, at: Date.now() });
  run("mod.open", { name: mode === "text" ? "text-find" : "file-find" });
};

// Goes to what the cursor is on in `file`. Returns a short note on what happened.
export async function goToDeclaration(file, text, offset, on = null) {
  const path = file.replace(/\\/g, "/"), dir = path.slice(0, path.lastIndexOf("/")), ext = path.split(".").pop().toLowerCase();
  // A stack frame on this line ("at a.b.C.m(C.java:12)", or a bare "C.java:12"): its code.
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1, lineEnd = text.indexOf("\n", offset);
  const frame = parseFrame(text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd));
  if (frame) return openFrame(frame, dir, on);
  const { word, dotted, quoted, before } = wordAt(text, offset);
  if (!word && !quoted) return "Put the cursor on a name first";
  // A method, field, function, variable or nested type declared in this file: there first.
  const local = word && !quoted ? declaredHere(text, word, offset) : 0;
  if (local) { openFile(path, null, local, on ?? undefined, { find: word }); return `${word}: line ${local} of this file`; }
  const found = await repoTop(dir, on);
  if (!found) { findDialog("text", word, dir, "one", true, on); return `Not in a git repository: finding ${word}`; }
  const top = found.replace(/\\/g, "/"), here = path.toLowerCase().startsWith(top.toLowerCase() + "/") ? path.slice(top.length + 1) : path;
  const name = (quoted || word || "").split(".").pop();
  const open = (rel, line) => { openFile(`${top}/${rel}`, null, line, on ?? undefined, name ? { find: name } : undefined); return `${rel}${line > 1 ? `:${line}` : ""}`; };

  // ExtJS: an xtype, then a class name in quotes, or a dotted name in a script.
  if (quoted && /xtype\s*:\s*$/.test(before) && /^[\w.-]+$/.test(quoted)) {
    const hits = await grepFiles(top, `['"]widget\\.${esc(quoted)}['"]`, on);
    if (hits.length === 1) return open(hits[0].rel, hits[0].line);
    findDialog("text", `widget.${quoted}`, dir, hits.length ? "one" : "all", false, on);
    return hits.length ? `${hits.length} files define xtype ${quoted}` : `No alias widget.${quoted} here: searching all repositories`;
  }
  // A quoted name is the class; a dotted one in a script may end in a method or field, so every prefix that ends in a
  // capitalized part is tried, the longest defined one wins.
  const names = quoted && /^[A-Za-z_$][\w$]*(\.[\w$]+)+$/.test(quoted) ? [quoted]
    : /^(js|mjs|ts)$/.test(ext) && /\./.test(dotted) && /^[A-Z]/.test(dotted)
      ? dotted.split(".").map((_p, i, all) => all.slice(0, i + 1)).filter(p => p.length > 1 && /^[A-Z]/.test(p[p.length - 1])).map(p => p.join(".")).reverse()
      : [];
  if (names.length) {
    const hits = await grepFiles(top, `Ext\\.define\\(\\s*['"](${names.map(esc).join("|")})['"]`, on);
    const named = new Map();
    for (const h of hits) {
      const m = /Ext\.define\(\s*['"]([^'"]+)['"]/.exec(await git(["grep", "-h", "-m", "1", "-E", "-e", "Ext\\.define\\(", "--", h.rel], top, on) ?? "");
      if (m) (named.get(m[1]) ?? named.set(m[1], []).get(m[1])).push(h);
    }
    const best = names.find(n => named.has(n)), defined = best ? named.get(best) : [];
    if (defined.length === 1) return open(defined[0].rel, defined[0].line);
    const name = best ?? names[0];
    if (defined.length > 1) { findDialog("text", `'${name}'`, dir, "one", false, on); return `${defined.length} files define ${name}`; }
    findDialog("text", `'${name}'`, dir, "all", false, on);
    return `No Ext.define of ${name} here: searching all repositories`;
  }

  // A type: a file named after it.
  if (/^[A-Z][\w$]*$/.test(word)) {
    const exts = TYPE_FILES.includes(ext) ? TYPE_FILES : [...TYPE_FILES, "js", "ts"];
    const out = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...exts.map(e => `:(glob)**/${word}.${e}`)], top, on);
    const files = (out ?? "").split("\0").filter(Boolean);
    const pattern = `\\b(class|interface|enum|record|@interface|object|trait)\\s+${esc(word)}\\b`;
    // The import of this file names its package.
    const imp = new RegExp(`^\\s*import\\s+(?:static\\s+)?([\\w.]+)\\.${esc(word)}\\s*;?\\s*$`, "m").exec(text);
    // Not in the repository and only a JDK package can supply it: no search over every repository.
    const jdkStar = /^\s*import\s+(java|javax)\.[\w.]+\.\*\s*;/m.exec(text), anyStar = /^\s*import\s+[\w.]+\.\*\s*;/gm;
    const onlyJdkStar = jdkStar && [...text.matchAll(anyStar)].every(m => /import\s+(java|javax)\./.test(m[0]));
    if (!files.length && TYPE_FILES.includes(ext) && (imp ? /^(java|javax|jdk|sun)\./.test(imp[1]) : JAVA_LANG.has(word) || onlyJdkStar))
      return `${word} is in the JDK (${imp ? imp[1] : JAVA_LANG.has(word) ? "java.lang" : "a java.* import"}), not in these repositories`;
    let pick = files.length === 1 ? files[0] : null;
    if (!pick && files.length > 1) {
      // The package the import names; else the same folder, as Java's own package.
      const byImport = imp ? files.filter(f => f.endsWith(`${imp[1].replace(/\./g, "/")}/${word}.${f.split(".").pop()}`)) : [];
      const folder = here.slice(0, here.lastIndexOf("/") + 1);
      const sameDir = files.filter(f => f.startsWith(folder) && !f.slice(folder.length).includes("/"));
      pick = byImport.length === 1 ? byImport[0] : sameDir.length === 1 ? sameDir[0] : null;
    }
    if (pick) return open(pick, await lineOf(top, pick, pattern, on));
    findDialog("file", `${word}.`, dir, files.length ? "one" : "all", false, on);
    return files.length ? `${files.length} files are named ${word}: choose one` : `No ${word} file here: searching all repositories`;
  }

  findDialog("text", word, dir, "one", true, on);
  return `Finding ${word}`;
}

// Words that stand before a name in a statement without declaring it ("return value;").
const NOT_A_TYPE = "return|new|throw|else|case|await|yield|typeof|delete|void|in|of|instanceof|do|goto|assert|import|package|export|from|as|is|not|and|or|lambda|print";
// The line (from 1) where `word` is declared in `text`, other than the cursor's own line; 0 when it is not.
// Patterns, not a parser: Java, Kotlin, C#, JavaScript, TypeScript and Python declarations, comments skipped.
export function declaredHere(text, word, offset) {
  const w = esc(word);
  const patterns = [
    `\\b(class|interface|enum|record|object|trait|struct|type)\\s+${w}\\b`,
    `\\b(def|function|fun|func|sub|fn)\\s+\\*?${w}\\s*[(<\\[]`,
    `\\b(const|let|var|val)\\s+${w}\\b`,
    // A type, then the name, then "(" (a method), "=" or ";" (a field).
    `^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|default|transient|volatile|override|readonly|async|open|suspend)\\s+)*(?!(?:${NOT_A_TYPE})\\b)[\\w$][\\w$<>\\[\\],.?]*(?:\\s*<[^>]*>)?\\s+${w}\\s*(?:\\(|=(?!=)|;)`,
    // A method in a JavaScript class or object.
    `^\\s*(?:(?:async|static|get|set|public|private|protected)\\s+)*\\*?${w}\\s*\\([^)]*\\)\\s*\\{`,
    `^\\s*${w}\\s*[:=]\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*=>|[\\w$]+\\s*=>)`,
    `^\\s*this\\.${w}\\s*=(?!=)`, `^\\s*self\\.${w}\\s*(?::[^=]*)?=(?!=)`, `^${w}\\s*(?::[^=]*)?=(?!=)`,
  ].map(source => new RegExp(source));
  const own = text.slice(0, offset).split("\n").length, lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i + 1 === own || !line.includes(word) || /^\s*(\/\/|\*|\/\*|#)/.test(line)) continue;
    if (patterns.some(re => re.test(line))) return i + 1;
  }
  return 0;
}

// A stack frame's code: the file at the frame's line, Find file when several share a bare name, or why not.
export async function openFrame(frame, dir, on = null) {
  const at = await resolveFrame(frame, spaceDirs(dir ? [dir] : [], on), on);
  if (at.path) { openFile(at.path, null, at.line, on ?? undefined); return `${at.path.split("/").pop()}:${at.line}`; }
  if (at.several) { findDialog("file", frame.file, dir, "all", false, on); return `${at.several.length} files are named ${frame.file}`; }
  return at.missing;
}

// Find usages: the word everywhere in the file's repository, as a whole word, whatever folder the dialog was last on.
export function findUsages(file, text, offset, selected, on = null) {
  const path = file.replace(/\\/g, "/"), dir = path.slice(0, path.lastIndexOf("/"));
  const word = selected || wordAt(text, offset).word;
  if (!word || word.length < 3) return "Put the cursor on a name of 3 letters or more";
  findDialog("text", word, dir, "one", !selected, on);
  return `Usages of ${word}`;
}
