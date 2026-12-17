// "Copy as rich text": Markdown turned into HTML and put on the clipboard with the Markdown as plain text, so an editor
// such as Jira's keeps the headings, lists, tables and code. HTML written in the Markdown is copied as text.
import { exec, window, settings, appHome, readTextFile, writeTextFile } from "herdr";

export function cells(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out = []; let cur = "", tick = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (ch === "`") tick = !tick;
    if (ch === "|" && !tick) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}
export const isSeparator = line => line.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);

const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(src) {
  const keep = [], hold = html => `\u0000${keep.push(html) - 1}\u0000`;
  let s = src
    .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _t, code) => hold(`<code>${esc(code.replace(/^ ([\s\S]*) $/, "$1"))}</code>`))
    .replace(/( {2,}|\\)\n/g, () => hold("<br>"))
    .replace(/\\([!-/:-@[-`{-~])/g, (_m, ch) => hold(esc(ch)));
  s = esc(s)
    .replace(/&lt;br\s*\/?&gt;/gi, () => hold("<br>"))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;.*?&quot;)?\)/g, (_m, alt, url) => hold(`<a href="${url}">${alt || url}</a>`))
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;.*?&quot;)?\)/g, (_m, text, url) => `${hold(`<a href="${url}">`)}${text}${hold("</a>")}`)
    .replace(/&lt;((?:https?|mailto):[^\s&]+)&gt;/g, (_m, url) => hold(`<a href="${url}">${url}</a>`))
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|\W)__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/\*(?=\S)([\s\S]*?\S)\*/g, "<em>$1</em>")
    .replace(/(^|\W)_(?=\S)([\s\S]*?\S)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  for (let n = 0; n < 4 && s.includes("\u0000"); n++) s = s.replace(/\u0000(\d+)\u0000/g, (_m, k) => keep[k]);
  return s;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*(?:#+[ \t]*)?$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
const isTable = (lines, k) => lines[k].includes("|") && k + 1 < lines.length && isSeparator(lines[k + 1]);
const starts = (lines, k) => { const l = lines[k]; return FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l) || isTable(lines, k); };

function blocks(lines) {
  const out = [];
  let i = 0, m;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if ((m = FENCE.exec(line))) {
      const close = new RegExp(`^ {0,3}${m[1][0] === "`" ? "`" : "~"}{${m[1].length},}\\s*$`), indent = new RegExp(`^ {0,${line.match(/^ */)[0].length}}`), code = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) code.push(lines[i].replace(indent, ""));
      i++;
      out.push(`<pre><code${m[2] ? ` class="language-${esc(m[2])}"` : ""}>${esc(code.join("\n"))}</code></pre>`);
    } else if (RULE.test(line)) { out.push("<hr>"); i++; }
    else if ((m = HEADING.exec(line))) { out.push(`<h${m[1].length}>${inline(m[2] ?? "")}</h${m[1].length}>`); i++; }
    else if (isTable(lines, i)) {
      const head = cells(line), rows = [];
      const align = cells(lines[i + 1]).map(a => /^:-+:$/.test(a) ? "center" : /-:$/.test(a) ? "right" : "");
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      const cell = (tag, text, c) => `<${tag}${align[c] ? ` style="text-align:${align[c]}"` : ""}>${inline(text ?? "")}</${tag}>`;
      out.push(`<table><thead><tr>${head.map((h, c) => cell("th", h, c)).join("")}</tr></thead><tbody>` +
        `${rows.map(r => `<tr>${head.map((_h, c) => cell("td", r[c], c)).join("")}</tr>`).join("")}</tbody></table>`);
    } else if (QUOTE.test(line)) {
      const inner = [];
      for (; i < lines.length && (m = QUOTE.exec(lines[i])); i++) inner.push(m[1]);
      out.push(`<blockquote>${blocks(inner)}</blockquote>`);
    } else if (ITEM.test(line)) i = list(lines, i, out);
    else {
      const para = [line.replace(/^ +/, "")];
      for (i++; i < lines.length && lines[i].trim() && !starts(lines, i); i++) para.push(lines[i].replace(/^ +/, ""));
      out.push(`<p>${inline(para.join("\n").replace(/\s+$/, ""))}</p>`);
    }
  }
  return out.join("");
}

// One list from line `i`: its items' lines, without their indent, are Markdown of their own (nested lists, code).
// A line indented past the list's own marker belongs to the item above, even when short of its text's column.
function list(lines, i, out) {
  const first = ITEM.exec(lines[i]), ordered = /\d/.test(first[2]), base = first[1].length, items = [];
  let loose = false;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || m[1].length < base || m[1].length > base + 1 && items.length || /\d/.test(m[2]) !== ordered) break;
    const offset = m[1].length + m[2].length + (m[3].length > 4 || !m[3] ? 1 : m[3].length);
    const body = [m[4].replace(/^\[([ xX])\]\s+/, (_s, x) => x === " " ? "\u2610 " : "\u2611 ")];
    let blank = false;
    for (i++; i < lines.length; i++) {
      const l = lines[i], ind = l.match(/^ */)[0].length;
      if (!l.trim()) { blank = true; body.push(""); continue; }
      if (ind >= offset) body.push(l.slice(offset));
      else if (ind > base && ITEM.test(l)) body.push(l.slice(ind));
      else if (!blank && !starts(lines, i)) body.push(l.trim());
      else break;
      blank = false;
    }
    while (body.length > 1 && body[body.length - 1] === "") { body.pop(); if (i < lines.length && ITEM.test(lines[i])) loose = true; }
    items.push({ body, start: parseInt(m[2], 10) });
  }
  const html = items.map(it => { const h = blocks(it.body); return `<li>${loose ? h : h.replace(/^<p>([\s\S]*?)<\/p>/, "$1")}</li>`; });
  const start = items[0].start;
  out.push(ordered ? `<ol${start !== 1 ? ` start="${start}"` : ""}>${html.join("")}</ol>` : `<ul>${html.join("")}</ul>`);
  return i;
}

export const toHtml = md => blocks(md.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"));

// Everything past ASCII as a character reference, so CF_HTML's offsets, counted in bytes, are the string's length.
const ascii = s => s.replace(/[^\x00-\x7f]/gu, ch => `&#${ch.codePointAt(0)};`);

// The clipboard's HTML format on Windows: the document with a header that gives where it and the fragment start and end.
function cfHtml(html) {
  const pre = '<html><head><meta charset="utf-8"></head><body><!--StartFragment-->', post = "<!--EndFragment--></body></html>";
  const p = n => String(n).padStart(10, "0"), head = n => `Version:0.9\r\nStartHTML:${p(n[0])}\r\nEndHTML:${p(n[1])}\r\nStartFragment:${p(n[2])}\r\nEndFragment:${p(n[3])}\r\n`;
  const at = head([0, 0, 0, 0]).length;
  return head([at, at + pre.length + html.length + post.length, at + pre.length, at + pre.length + html.length]) + pre + html + post;
}

// Writes a file whatever it holds now (writeTextFile refuses a stale snapshot, so read it first).
async function put(path, text) {
  for (let n = 0; ; n++) {
    try { await writeTextFile(path, text, await readTextFile(path)); return; } catch (e) { if (n >= 2) throw e; }
  }
}

// Puts `md` on the clipboard as HTML and as plain text. Returns null, or what went wrong. The two files go through the
// Herdr home because exec has no input stream, and a command line is too short for a whole file; they are emptied after.
export async function copyRich(md) {
  const html = ascii(toHtml(md)), home = appHome().replace(/\\/g, "/"), hf = `${home}/herdr-ide-kit-clip.html`, tf = `${home}/herdr-ide-kit-clip.txt`;
  const windows = window()?.platform === "windows", macos = window()?.platform === "macos";
  await put(hf, windows ? cfHtml(html) : html);
  await put(tf, md);
  try {
    const q = path => `'${path.replace(/\//g, "\\").replace(/['‘’]/g, "''")}'`;
    // With WSL on, programs run in the distro and reach Windows' PowerShell by its .exe name.
    const r = windows ? await exec(settings()?.wsl ? "powershell.exe" : "powershell", ["-NoProfile", "-NonInteractive", "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; $u = [Text.Encoding]::UTF8; $d = New-Object System.Windows.Forms.DataObject; " +
        `$d.SetData('HTML Format', [IO.File]::ReadAllText(${q(hf)}, $u)); $d.SetData('UnicodeText', [IO.File]::ReadAllText(${q(tf)}, $u)); ` +
        "[System.Windows.Forms.Clipboard]::SetDataObject($d, $true)"], { timeout: 30000 })
      : macos ? await exec("osascript", ["-e", "on run argv", "-e",
          "set the clipboard to {«class HTML»:(read (POSIX file (item 1 of argv)) as «class HTML»), «class utf8»:(read (POSIX file (item 2 of argv)) as «class utf8»)}",
          "-e", "end run", hf, tf], { timeout: 30000 })
        : await exec("sh", ["-c", 'wl-copy --type text/html < "$1" 2>/dev/null || xclip -i -selection clipboard -t text/html "$1"', "copy", hf], { timeout: 15000 });
    return r.code === 0 ? null : (r.stderr || r.stdout || "it did not work").trim();
  } catch (e) { return String(e?.message ?? e); }
  finally { await put(hf, "").catch(() => {}); await put(tf, "").catch(() => {}); }
}
