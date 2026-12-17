// Ctrl+click on a path in a terminal: a file opens as a tab beside that terminal's tabs, at the line of "path:12", as
// from the Files panel; a folder opens in the system's file manager. What the viewer cannot show goes to the system's
// program for it.
import { exec, readTextFile, window } from "herdr";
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

export async function handleLink({ link, source }) {
  const path = link.path;
  if (!path || SYSTEM.test(path)) return "pass";
  if (!TEXT.test(path)) {
    // Herdr reads no folder: that is how one is told from a file, without starting a process.
    let kind;
    try { kind = (await readTextFile(path)) === null ? "missing" : "file"; }
    catch (e) { kind = /not a regular file/i.test(String(e?.message ?? e)) ? "folder" : "file"; }
    if (kind === "folder") return showFolder(path);
    if (kind === "missing") return "pass";
  }
  openFile(path, source?.space, link.line);
  return "handled";
}
