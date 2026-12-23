// Writes a text file on another machine: Herdr's writeTextFile knows this computer only, and exec hands a program its
// arguments and nothing to read. The text goes over in pieces as arguments into a temporary file there; cksum says that
// it arrived whole and that the file is still the one that was read, and only then is it written, into the same file, so
// its owner, mode and links stay.
import { exec } from "herdr";

// Windows starts a program with some 32,000 characters of arguments at most, and quotes count more than once: a piece that
// does not fit is halved.
const PIECE = 24000, LEAST = 1000;
let table = null;
// What `cksum` prints for the text: POSIX's CRC over the UTF-8 bytes and their number.
export function cksum(text) {
  if (!table) table = Int32Array.from({ length: 256 }, (_, n) => { let c = n << 24; for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; return c; });
  let crc = 0, size = 0;
  const add = b => { crc = (crc << 8) ^ table[((crc >>> 24) ^ b) & 255]; };
  const byte = b => { size++; add(b); };
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) { byte(c); continue; }
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) c = 0x10000 + ((c - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00);
    if (c < 0x800) byte(0xc0 | c >> 6);
    else { if (c < 0x10000) byte(0xe0 | c >> 12); else { byte(0xf0 | c >> 18); byte(0x80 | c >> 12 & 63); } byte(0x80 | c >> 6 & 63); }
    byte(0x80 | c & 63);
  }
  for (let n = size; n > 0; n = Math.floor(n / 256)) add(n & 255);
  return `${~crc >>> 0} ${size}`;
}

const START = 'umask 077; mktemp "${TMPDIR:-/tmp}/herdr-kit-edit.XXXXXX"';
const MORE = 'printf %s "$2" >> "$1"';
// $1 the file, $2 the temporary one, $3 its cksum, $4 the file's as it was read, or "" for whatever it is now.
const DONE = `sum() { set -- $(cksum < "$1"); echo "$1 $2"; }
[ "$(sum "$2")" = "$3" ] || { rm -f "$2"; exit 7; }
[ -z "$4" ] || [ "$(sum "$1")" = "$4" ] || { rm -f "$2"; exit 9; }
[ -w "$1" ] || { rm -f "$2"; exit 6; }
cat "$2" > "$1" || exit 8
rm -f "$2"`;
const DROP = 'rm -f "$1"';

// `expected`: the text the file must still hold, or null for any. Throws with what to tell the person; `changed` is set
// on the error when the file is another one by now.
export async function writeThere(on, file, text, expected, pause = async () => {}) {
  const sh = (script, ...args) => exec("sh", ["-c", script, "kit", ...args], { on, timeout: 30000 });
  const begun = await sh(START), tmp = begun.stdout.trim();
  if (begun.code !== 0 || !tmp) throw new Error(`no temporary file on ${on}: ${begun.stderr.trim()}`);
  let r;
  try {
    for (let i = 0, piece = PIECE; i < text.length;) {
      let end = Math.min(text.length, i + piece);
      // Never between the two halves of one character.
      if (end < text.length && (text.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--;
      try { r = await sh(MORE, tmp, text.slice(i, end)); }
      catch (e) { if (piece <= LEAST) throw e; piece = Math.floor(piece / 2); continue; } // did not start
      if (r.code !== 0) throw new Error(r.stderr.trim() || `the text did not reach ${on}`);
      i = end;
    }
    const sum = cksum(text);
    await pause();
    r = await sh(DONE, file, tmp, sum, expected === null ? "" : cksum(expected));
  } catch (e) { await sh(DROP, tmp).catch(() => null); throw e; }
  if (r.code === 0) return;
  if (r.code === 9) throw Object.assign(new Error("the file changed since it was read"), { changed: true });
  throw new Error(r.code === 6 ? "the file is read-only" : r.code === 7 ? `the text did not reach ${on} whole` : r.code === 8 ? `${r.stderr.trim()}; your text is in ${tmp} on ${on}` : r.stderr.trim() || `sh ended with ${r.code}`);
}
