// File structure for code (Ctrl+F12, as IntelliJ's): classes, methods and functions of Java, JavaScript or TypeScript,
// and Python, found line by line with patterns, not a parser. A declaration's level is how many types hold it, by
// indentation. Lines inside block comments, and comment lines, are skipped.

const JAVA_MOD = "(?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp|synchronized|native|default|transient|volatile)\\s+)*";
const JAVA_TYPE = new RegExp(`^(\\s*)(?:@\\w+(?:\\([^)]*\\))?\\s+)*${JAVA_MOD}(class|interface|enum|record|@interface)\\s+(\\w+)`);
const JAVA_METHOD = new RegExp(`^(\\s*)(?:@\\w+(?:\\([^)]*\\))?\\s+)*(${JAVA_MOD})(?:<[^>]+>\\s+)?([\\w.$]+(?:<[^()]*>)?(?:\\[\\])*)\\s+(\\w+)\\s*\\(`);
const JAVA_CTOR = new RegExp(`^(\\s*)(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:public\\s+|protected\\s+|private\\s+)?(\\w+)\\s*\\(`);
const NOT_TYPES = new Set(["return", "new", "else", "throw", "case", "yield", "await", "package", "import", "goto", "assert", "if", "for", "while", "switch", "catch", "do", "try", "synchronized"]);

const JS_CLASS = /^(\s*)(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|enum)\s+(\w+)/;
const JS_FUNCTION = /^(\s*)(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*(?:<[^>]*>)?\s*\(/;
const JS_ARROW = /^(\s*)(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>)/;
const JS_METHOD = /^(\s+)(?:(?:public|private|protected|static|async|get|set|override|readonly|abstract)\s+)*\*?\s*(#?\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::[^{]+)?\{\s*(?:\/\/.*)?$/;
const JS_NOT_METHODS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "with", "else"]);

const PY = /^(\s*)(?:async\s+)?(def|class)\s+(\w+)\s*(\([^)]*\)?)?/;

// The language of a file, or null when it has no structure here.
export function structureOf(file) {
  const ext = /\.(\w+)$/.exec(file ?? "")?.[1]?.toLowerCase();
  if (ext === "java") return "java";
  if (["js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts"].includes(ext)) return "js";
  if (ext === "py" || ext === "pyi") return "py";
  return null;
}

// The parameters as written on the line, shortened: "(String name, int n)" -> "(String, int)".
function params(rest, lang) {
  const close = rest.indexOf(")");
  if (close < 0) return "(…)";
  const inner = rest.slice(rest.indexOf("(") + 1, close).trim();
  if (!inner) return "()";
  const parts = inner.split(",").map(p => p.trim()).filter(Boolean).map(p => {
    if (lang === "java") return p.replace(/@\w+\s+/g, "").replace(/\bfinal\s+/, "").replace(/\s+\w+$/, "");
    return p.replace(/[:=].*$/, "").trim();
  });
  const text = `(${parts.join(", ")})`;
  return text.length > 48 ? text.slice(0, 46) + "…)" : text;
}

// [{ title, kind: "class" | "method" | "function", level, line }] for `text` with "\n" line ends. Level 1 is the top.
export function codeStructure(text, lang) {
  const out = [], types = []; // types: the open types, { indent, name, iface }
  const lines = text.split("\n");
  let inComment = false;
  const indentOf = s => s.replace(/\t/g, "    ").length;
  const holder = indent => { while (types.length && types[types.length - 1].indent >= indent) types.pop(); return types[types.length - 1] ?? null; };
  // A member sits at the indentation of its type's first member; deeper ones are in a body (an anonymous class, an
  // object literal) and are left out.
  const member = (owner, indent) => { owner.member ??= indent; return indent <= owner.member; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (lang !== "py") {
      if (inComment) { if (line.includes("*/")) inComment = false; continue; }
      const t = line.trimStart();
      if (t.startsWith("//") || t.startsWith("*")) continue;
      if (t.startsWith("/*")) { if (!t.includes("*/")) inComment = true; continue; }
    } else if (line.trimStart().startsWith("#")) continue;
    let m;
    if (lang === "java") {
      if ((m = JAVA_TYPE.exec(line))) {
        const indent = indentOf(m[1]); holder(indent);
        out.push({ title: m[3], kind: "class", level: types.length + 1, line: i + 1 });
        types.push({ indent, name: m[3], iface: m[2] === "interface" || m[2] === "@interface" });
        continue;
      }
      if ((m = JAVA_METHOD.exec(line)) && !NOT_TYPES.has(m[3]) && !NOT_TYPES.has(m[4]) && !/=/.test(line.slice(0, m.index + m[0].length))) {
        const indent = indentOf(m[1]), owner = holder(indent);
        if (!owner || !member(owner, indent)) continue;
        // A call such as "foo.bar(x);" has no type before its name; a field "int x = y();" has "=". A method ends its
        // header with "{", ")" or "throws …", or ";" only when it has no body (interface, abstract, native).
        const tail = line.slice(m.index + m[0].length);
        if (/;\s*(?:\/\/.*)?$/.test(tail) && !owner.iface && !/\b(abstract|native)\b/.test(m[2])) continue;
        out.push({ title: m[4] + params(line.slice(m.index + m[0].length - 1), lang), kind: "method", level: types.length + 1, line: i + 1 });
        continue;
      }
      if ((m = JAVA_CTOR.exec(line))) {
        const indent = indentOf(m[1]), owner = holder(indent);
        if (owner && owner.name === m[2] && !/;\s*$/.test(line) && member(owner, indent)) out.push({ title: m[2] + params(line.slice(line.indexOf("(", m.index)), lang), kind: "method", level: types.length + 1, line: i + 1 });
      }
    } else if (lang === "js") {
      if ((m = JS_CLASS.exec(line))) {
        const indent = indentOf(m[1]); holder(indent);
        out.push({ title: m[3], kind: "class", level: types.length + 1, line: i + 1 });
        types.push({ indent, name: m[3] });
        continue;
      }
      const fn = JS_FUNCTION.exec(line), arrow = fn ? null : JS_ARROW.exec(line);
      if ((m = fn ?? arrow)) {
        const indent = indentOf(m[1]), owner = holder(indent);
        // Only top-level functions and those directly in a class: nested helpers would crowd the list.
        if (owner ? !member(owner, indent) : indent > 0) continue;
        let sig = "()";
        if (fn) sig = params(line.slice(m.index + m[0].length - 1), lang);
        else {
          const a = /=\s*(?:async\s+)?(?:function\s*\*?\s*\w*\s*(\([^)]*\))|(\([^)]*\))|(\w+)\s*=>)/.exec(line.slice(m.index + m[1].length));
          if (a) sig = params(a[1] ?? a[2] ?? `(${a[3]})`, lang);
        }
        out.push({ title: m[2] + sig, kind: "function", level: types.length + 1, line: i + 1 });
        continue;
      }
      if ((m = JS_METHOD.exec(line)) && !JS_NOT_METHODS.has(m[2])) {
        const indent = indentOf(m[1]), owner = holder(indent);
        if (owner && member(owner, indent)) out.push({ title: m[2] + params(`(${m[3]})`, lang), kind: "method", level: types.length + 1, line: i + 1 });
      }
    } else if ((m = PY.exec(line))) {
      const indent = indentOf(m[1]);
      // Python nests by indentation alone: a def inside a def is a local helper, left out.
      while (types.length && types[types.length - 1].indent >= indent) types.pop();
      const inside = types[types.length - 1];
      if (inside && inside.kind !== "class") continue;
      if (m[2] === "class") {
        out.push({ title: m[3], kind: "class", level: types.length + 1, line: i + 1 });
        types.push({ indent, name: m[3], kind: "class" });
      } else {
        out.push({ title: m[3] + params(m[4] ?? "(…)", lang).replace(/^\(self(, )?|^\(cls(, )?/, "("), kind: inside ? "method" : "function", level: types.length + 1, line: i + 1 });
        types.push({ indent, name: m[3], kind: "def" });
      }
    }
  }
  return out;
}
