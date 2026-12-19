"""Review's "Ask for a review": runs a fresh Claude Code on the request the review mod wrote and keeps its answer.

Called as `reviewer.py <request.json>`; the request holds the prompt, the model, the session and where the answer goes.
Claude runs with no tools, no MCP servers and no settings files (so no hooks, the kit's own included) and keeps no
session: it only reads the prompt and answers. The answer file says it is running first, then holds
{at, done, model, session, turns, summary, files: [{path, level, why, check, lines}], error}."""
import json
import os
import re
import shutil
import subprocess
import sys
import time

NO_WINDOW = 0x08000000 if os.name == "nt" else 0
LEVELS = ("high", "medium", "low")


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s.%d.tmp" % (path, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def cut(text, n):
    """At most n characters, cut at a word."""
    text = str(text or "").strip()
    return text if len(text) <= n else text[:n].rsplit(" ", 1)[0] + "…"


def parse(text):
    """The JSON object in the answer, cleaned: a summary and at most 20 files."""
    m = re.search(r"\{[\s\S]*\}", text or "")
    obj = json.loads(m.group(0)) if m else {}
    files = []
    for x in obj.get("files") or []:
        if not isinstance(x, dict) or not x.get("path"):
            continue
        lines = x.get("lines")
        lines = [int(lines[0]), int(lines[-1])] if isinstance(lines, list) and lines and all(isinstance(n, int) for n in lines) else None
        files.append({"path": str(x["path"])[:300], "level": x.get("level") if x.get("level") in LEVELS else "medium",
                      "why": cut(x.get("why"), 400), "check": cut(x.get("check"), 400), "lines": lines})
    return {"summary": cut(obj.get("summary"), 1500), "files": files[:20]}


def main():
    with open(sys.argv[1], encoding="utf-8") as f:
        req = json.load(f)
    out_path = req["out"]
    out = {"at": int(time.time() * 1000), "model": req.get("model") or "sonnet", "session": req.get("session"),
           "turns": req.get("turns"), "running": True}
    write(out_path, out)
    claude = shutil.which("claude") or "claude"
    args = [claude, "-p", "--output-format", "json", "--model", out["model"], "--restricted", "--tools", "",
            "--strict-mcp-config", "--no-session-persistence"]
    try:
        # Away from any repository, so that nothing of this run is taken for an agent's work.
        r = subprocess.run(args, input=req["prompt"], text=True, encoding="utf-8", errors="replace", capture_output=True,
                           timeout=540, cwd=os.path.dirname(out_path), creationflags=NO_WINDOW)
        data = json.loads(r.stdout) if r.stdout.strip().startswith("{") else {}
        text = data.get("result") or ""
        if r.returncode != 0 or data.get("is_error"):
            raise RuntimeError((text or r.stderr or r.stdout or "claude did not answer").strip()[:400])
        out.update(parse(text))
        if not out["summary"] and not out["files"]:
            raise RuntimeError("The answer had no review in it: " + text.strip()[:300])
    except subprocess.TimeoutExpired:
        out["error"] = "No answer within 9 minutes"
    except Exception as e:
        out["error"] = str(e)[:400]
    out["running"] = False
    out["done"] = int(time.time() * 1000)
    write(out_path, out)


if __name__ == "__main__":
    main()
