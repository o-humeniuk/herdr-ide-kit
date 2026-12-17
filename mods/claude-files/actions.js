// The Files panel's menu actions that reach outside Herdr: show in the file manager, copy the file itself to the
// clipboard, move to the Recycle Bin (Trash). Each runs the system's own tool; a path is passed as an argument or, for
// PowerShell, inside single quotes with its quotes doubled, never spliced into a shell line.
import { exec, window, settings } from "herdr";

const platform = () => window()?.platform === "windows" && !settings()?.wsl ? "windows" : window()?.platform === "macos" ? "macos" : "linux";
const win = path => path.replace(/\//g, "\\");
const quoted = path => `'${win(path).replace(/['‘’]/g, "''")}'`;
const ps = script => exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30000 });
const osa = (lines, path) => exec("osascript", [...["on run argv", ...lines, "end run"].flatMap(l => ["-e", l]), path], { timeout: 30000 });

export const labels = () => ({ windows: "Show in Explorer", macos: "Show in Finder", linux: "Show in the file manager" })[platform()];
export const trashName = () => platform() === "windows" ? "the Recycle Bin" : "the Trash";

// The folder in the file manager, or a file selected in its folder.
export async function reveal(path, isDir) {
  const p = platform();
  // Explorer started from Herdr stays behind Herdr's window: once its window for the folder is there, it is brought
  // to the front with SwitchToThisWindow, which a process in the background may call.
  if (p === "windows") {
    const dir = isDir ? win(path) : win(path.replace(/\/[^/]*$/, ""));
    return ps(`$p = ${quoted(path)}; $dir = ${quoted(dir)}; ` +
      `Start-Process explorer.exe -ArgumentList ${isDir ? "('\"' + $p + '\"')" : "('/select,\"' + $p + '\"')"}; ` +
      "Add-Type -Name W -Namespace K -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void SwitchToThisWindow(IntPtr h, bool alt);'; " +
      "for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 100; " +
      "$w = @((New-Object -ComObject Shell.Application).Windows() | Where-Object { try { $_.Document.Folder.Self.Path -eq $dir } catch { $false } }) | Select-Object -Last 1; " +
      "if ($w) { [K.W]::SwitchToThisWindow([IntPtr]$w.HWND, $true); break } }").catch(() => null);
  }
  if (p === "macos") return exec("open", isDir ? [path] : ["-R", path], { timeout: 15000 });
  return exec("xdg-open", [isDir ? path : path.replace(/\/[^/]*$/, "")], { timeout: 15000 });
}

// The file or folder itself on the clipboard, to paste in the file manager. Returns null, or what went wrong.
export async function copyItem(path) {
  const p = platform();
  // Set-Clipboard -LiteralPath leaves nothing once PowerShell ends: the data object is put there to stay ($true).
  const r = p === "windows" ? await ps("Add-Type -AssemblyName System.Windows.Forms; $c = New-Object System.Collections.Specialized.StringCollection; " +
      `[void]$c.Add(${quoted(path)}); $d = New-Object System.Windows.Forms.DataObject; $d.SetFileDropList($c); [System.Windows.Forms.Clipboard]::SetDataObject($d, $true)`)
    : p === "macos" ? await osa(["set the clipboard to (POSIX file (item 1 of argv))"], path)
    : await exec("sh", ["-c", 'printf "file://%s\\n" "$1" | { wl-copy --type text/uri-list 2>/dev/null || xclip -i -selection clipboard -t text/uri-list; }', "copy", path], { timeout: 15000 });
  return r.code === 0 ? null : (r.stderr || r.stdout || "it did not work").trim();
}

// To the Recycle Bin or the Trash, so it can be brought back. Returns null, or what went wrong.
export async function trash(path, isDir) {
  const p = platform();
  const r = p === "windows"
    ? await ps(`Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${isDir ? "DeleteDirectory" : "DeleteFile"}(${quoted(path)}, 'OnlyErrorDialogs', 'SendToRecycleBin')`)
    : p === "macos" ? await osa(['tell application "Finder" to delete (POSIX file (item 1 of argv))'], path)
    : await exec("gio", ["trash", "--", path], { timeout: 30000 });
  return r.code === 0 ? null : (r.stderr || r.stdout || "it did not work").trim();
}
