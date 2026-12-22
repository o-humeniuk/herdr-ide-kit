// The worker owns a single endpoint per Herdr home, even across mod reloads.
// Cache only finished values. A closing view can drop its pending requests.
import { appHome, checking, exec, readTextFile, settings, window } from "herdr";

let endpoint, retry = 0, restart = false;
const valid = e => Number.isInteger(e?.port) && e.port > 0 && e.port <= 65535 && /^[0-9a-f]{64}$/.test(e.token);

async function connect() {
  if (endpoint) return endpoint;
  if (Date.now() < retry) return null;
  retry = Date.now() + 4000;
  const path = `${appHome()}/herdr-kit-core`;
  try {
    const current = restart ? null : JSON.parse(await readTextFile(`${path}.endpoint`) ?? "null");
    if (valid(current)) return endpoint = current;
  } catch { /* The worker may be starting. */ }
  try {
    // Rejects at once when the optional worker is not installed, before PowerShell's start is paid for.
    await exec(`${path}.exe`, ["installed"], { timeout: 3000 });
    // `start` hands its stdout on to the worker, so reading it waits until the worker exits (0.2.0). Start-Process
    // passes no pipe on. A new worker writes a new endpoint file; one that already runs keeps its own.
    const script = "& { param($e) $f = [IO.Path]::ChangeExtension($e, 'endpoint'); $read = { if (Test-Path -LiteralPath $f) { Get-Content -Raw -LiteralPath $f } else { '' } }; $old = & $read; Start-Process -FilePath $e -ArgumentList shared -WindowStyle Hidden; for ($i = 0; $i -lt 100; $i++) { Start-Sleep -Milliseconds 20; $now = & $read; if ($now -match 'token' -and $now.Trim().EndsWith('}') -and $now -ne $old) { break } }; $now } '"
      + `${path}.exe`.replace(/'/g, "''") + "'";
    const result = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 10000 });
    const started = JSON.parse(result.stdout);
    if (valid(started)) { restart = false; return endpoint = started; }
  } catch { /* Not installed, or blocked. */ }
  retry = Date.now() + 60000;
  return null;
}

export async function core(op, dir, options = {}, on = null) {
  if (on || checking() || window()?.platform !== "windows" || settings()?.wsl) return null;
  const server = await connect();
  if (!server) return null;
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/v1`, {
      method: "POST", headers: { "X-Herdr-Kit": server.token }, body: JSON.stringify({ op, dir, ...options }),
    });
    if (response.ok) return await response.json();
  } catch { /* An idle worker exits, so launch again on the next request. */ }
  if (endpoint === server) { endpoint = null; restart = true; retry = Date.now() + 500; }
  return null;
}
