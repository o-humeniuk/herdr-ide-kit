// Ctrl+click on a path in a terminal: a file opens as a tab beside that terminal's tabs, at the line of "path:12", as
// from the Files panel; a folder opens in the system's file manager. What the viewer cannot show goes to the system's
// program for it.
import { exec, readTextFile, window } from "herdr";
import { openFile } from "./open.js";

const SYSTEM = /\.(png|jpe?g|gif|bmp|ico|webp|tiff?|psd|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|zip|7z|rar|gz|tgz|bz2|xz|tar|jar|war|ear|exe|msi|dll|so|dylib|class|mp3|wav|flac|ogg|mp4|mkv|avi|mov|webm|woff2?|ttf|otf|eot|sqlite|db)$/i;
// Read as text without asking: the viewer's own types.
const TEXT = /\.(md|markdown|txt|log|java|kt|kts|groovy|gradle|scala|py|go|rb|php|lua|rs|c|h|cpp|cs|js|mjs|cjs|jsx|ts|tsx|json|jsonc|json5|xml|xsd|xsl|wsdl|bpmn|rptdesign|html|htm|jsp|ftl|vue|css|scss|less|yaml|yml|toml|properties|ini|conf|cfg|sql|drl|sh|bash|ps1|bat|cmd|tf|tfvars|hcl|csv|svg|patch|diff)$/i;

// The file manager, showing the folder. Windows: Explorer wants backslashes, and ends with code 1 when it worked.
async function showFolder(path) {
  const platform = window()?.platform;
  const [program, args] = platform === "windows" ? ["explorer.exe", [path.replace(/\//g, "\\")]]
    : platform === "macos" ? ["open", [path]] : ["xdg-open", [path]];
  try { await exec(program, args, { timeout: 10000 }); return "handled"; } catch { return "pass"; }
}

export async function handleLink({ link, source }) {
  const path = link.path;
  if (!path || SYSTEM.test(path)) return "pass";
  if (!TEXT.test(path)) {
    // Herdr reads no folder: that is how one is told from a file, without starting a process.
    let kind;
    try { kind = (await readTextFile(path)) === null ? "missing" : "file"; }
    catch (e) { kind = /not a regular file/i.test(String(e?.message ?? e)) ? "folder" : "file"; }
    // A path from WSL is a Linux one: the file manager of Windows cannot take it.
    if (kind === "folder") return path.startsWith("/") && window()?.platform === "windows" ? "pass" : showFolder(path);
    if (kind === "missing") return "pass";
  }
  openFile(path, source?.space, link.line);
  return "handled";
}
