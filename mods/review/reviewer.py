"""Review's "Ask for a review": runs a fresh Claude Code, or Codex when the request's model is "codex", on the request the review mod wrote and keeps its answer.

Called as `reviewer.py <request.json>`; the request holds the prompt, the model, the session and where the answer goes.
Claude runs with no tools, no MCP servers and no settings files (so no hooks, the kit's own included) and keeps no
session: it only reads the prompt and answers. The answer file says it is running first, then holds
{at, done, model, session, turns, summary, files: [{path, level, why, check, lines}], error}.
Codex cannot be started without tools: it runs in a read-only sandbox, in a folder that holds nothing of the project.

`reviewer.py --detach <request.json>` runs Claude Code's own /code-review at the request's level in its repository, in
a process of its own (a high review takes minutes), read only: auto permission mode with the editing tools denied. It
answers {kind, at, done, model, level, repo, session, findings: [{path, line, end, severity, text}], text, error}.
For "codex" it runs `codex exec review`, in a read-only sandbox, and answers in the same form.
Every run carries HERDR_IDE_KIT_REVIEWER, which the kit's hooks pass over: a review is no agent's work."""
import json
import locale
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

NO_WINDOW = 0x08000000 if os.name == "nt" else 0
LEVELS = ("high", "medium", "low")
CODE_LEVELS = ("low", "medium", "high", "xhigh", "max")
# A finding of /code-review: "path:12 · important · text" (the separator's encoding varies), more lines after it.
FINDING = re.compile(r"^(?P<path>\S[^:]*?):(?P<line>\d+)(?:-(?P<end>\d+))?\s+\S{1,3}\s+(?P<sev>[A-Za-z_-]+)\s+\S{1,3}\s+(?P<text>.+)$")
# A finding of codex review: "- [P1] title — path:12-30", its text indented under it.
CODEX_FINDING = re.compile(r"^- \[(?P<sev>P\d)\] (?P<text>.+) \S{1,3} (?P<path>\S.*?):(?P<line>\d+)-(?P<end>\d+)$")
ENV = dict(os.environ, HERDR_IDE_KIT_REVIEWER="1")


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


def decode(data):
    """Claude's output: UTF-8, else (seen on Windows) the system's code page."""
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode(locale.getpreferredencoding(False) or "cp1252", errors="replace")


def findings(text):
    """The findings in /code-review's answer, a block each: its first line is path:line · severity · text."""
    out, cur = [], None
    for raw in (text or "").splitlines():
        line = raw.strip()
        m = FINDING.match(line)
        if m:
            cur = {"path": m["path"].strip("`"), "line": int(m["line"]), "end": int(m["end"]) if m["end"] else None,
                   "severity": m["sev"].lower(), "text": m["text"]}
            out.append(cur)
        elif not line:
            cur = None
        elif cur:
            cur["text"] += " " + line
    for x in out:
        x["text"] = cut(x["text"].replace("\ufffd", "·"), 900)
    return out[:40]


def codex(args, prompt, cwd, timeout):
    """Codex's last message. Hooks are off (it is no agent's work), the sandbox is read only, no session is kept."""
    fd, last = tempfile.mkstemp(prefix="herdr-review-", suffix=".txt")
    os.close(fd)
    try:
        r = subprocess.run([shutil.which("codex") or "codex", "exec", "--ephemeral", "--disable", "hooks", "--skip-git-repo-check", "-s", "read-only",
                            "-o", last] + args, input=prompt.encode("utf-8"), capture_output=True, timeout=timeout, cwd=cwd, env=ENV, creationflags=NO_WINDOW)
        with open(last, "rb") as f:
            text = decode(f.read())
        if r.returncode != 0 or not text.strip():
            # Its reason is the last ERROR line; the lines before it are warnings.
            lines = [x.strip() for x in decode(r.stderr).splitlines() if x.strip()]
            reason = next((x[6:].strip() for x in reversed(lines) if x.startswith("ERROR:")), None)
            raise RuntimeError((reason or (lines or ["codex did not answer"])[-1])[:400])
        return text
    finally:
        try:
            os.remove(last)
        except OSError:
            pass


def codex_scope(cwd):
    """What `codex exec review` is asked: the branch since origin/HEAD with what is not committed, as /code-review looks."""
    def git(*args):
        r = subprocess.run(["git", "--no-optional-locks"] + list(args), cwd=cwd, capture_output=True, encoding="utf-8", errors="replace", timeout=30, creationflags=NO_WINDOW)
        return r.stdout.strip() if r.returncode == 0 else ""
    base = git("merge-base", "HEAD", "origin/HEAD")
    if not base or base == git("rev-parse", "HEAD"):
        return ["review", "--uncommitted"], ""
    return ["review", "-"], ("Review the code changes since commit %s, those not committed yet and untracked files included: run "
                             "`git diff %s` and `git status --short`. Provide prioritized, actionable findings." % (base, base))


def codex_findings(text, cwd):
    """(what it says of the whole, the findings) of codex review's answer, with paths as in the repository."""
    out, head, cur = [], [], None
    root = os.path.normcase(os.path.abspath(cwd)).replace("\\", "/").rstrip("/") + "/"
    for line in (text or "").splitlines():
        m = CODEX_FINDING.match(line.strip()) if line.startswith("- [P") else None
        if m:
            path = m["path"].replace("\\", "/")
            if os.path.normcase(path).replace("\\", "/").startswith(root):
                path = path[len(root):]
            cur = {"path": path, "line": int(m["line"]), "end": int(m["end"]) if m["end"] != m["line"] else None,
                   "severity": m["sev"].lower(), "text": m["text"], "title": True}
            out.append(cur)
        elif cur and line.strip():
            cur["text"] += (" " if cur.pop("title", None) is None else ". ") + line.strip()
        elif not cur and line.strip() and not re.match(r"^(Full review comments|Review comment):$", line.strip()):
            head.append(line.strip())
    for x in out:
        x.pop("title", None)
        x["text"] = cut(x["text"], 900)
    return " ".join(head), out[:40]


def code_review(req):
    """/code-review in the repository; its findings and its summary go to the answer file."""
    out = {"kind": "code-review", "at": req["at"], "model": req.get("model") or "sonnet", "level": req.get("level"),
           "repo": req["cwd"], "session": req.get("session"), "running": True}
    if out["model"] == "codex":
        try:
            args, prompt = codex_scope(req["cwd"])
            out["text"], out["findings"] = codex_findings(codex(args, prompt, req["cwd"], 4 * 3600), req["cwd"])
            out["text"] = cut(out["text"], 3000)
        except subprocess.TimeoutExpired:
            out["error"] = "No answer within 4 hours"
        except Exception as e:
            out["error"] = str(e)[:400]
        out["running"] = False
        out["done"] = int(time.time() * 1000)
        write(req["out"], out)
        return
    claude = shutil.which("claude") or "claude"
    args = [claude, "-p", "/code-review %s" % out["level"], "--model", out["model"], "--output-format", "stream-json",
            "--verbose", "--permission-mode", "auto", "--disallowedTools", "Edit", "Write", "NotebookEdit",
            "--strict-mcp-config", "--no-session-persistence"]
    try:
        r = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=4 * 3600, cwd=req["cwd"], env=ENV,
                           creationflags=NO_WINDOW)
        events = []
        for line in decode(r.stdout).splitlines():
            try:
                events.append(json.loads(line))
            except ValueError:
                pass
        # The skill's own answer, as it handed it back; else the session's last words.
        skill = next((e["tool_use_result"].get("result") for e in events if e.get("type") == "user"
                      and isinstance(e.get("tool_use_result"), dict) and e["tool_use_result"].get("commandName") == "code-review"), None)
        final = next((e for e in reversed(events) if e.get("type") == "result"), {})
        if final.get("is_error") or (not skill and not final.get("result")):
            raise RuntimeError((final.get("result") or decode(r.stderr) or "claude did not answer").strip()[:400])
        out["findings"] = findings(skill or final.get("result"))
        out["text"] = cut((final.get("result") or skill).replace("\ufffd", "·"), 3000)
    except subprocess.TimeoutExpired:
        out["error"] = "No answer within 4 hours"
    except Exception as e:
        out["error"] = str(e)[:400]
    out["running"] = False
    out["done"] = int(time.time() * 1000)
    write(req["out"], out)


def claude_answer(args, req, out_path):
    """A fresh Claude's answer to the request, away from any repository so that nothing of it is taken for an agent's work."""
    r = subprocess.run(args, input=req["prompt"], text=True, encoding="utf-8", errors="replace", capture_output=True,
                       timeout=540, cwd=os.path.dirname(out_path), env=ENV, creationflags=NO_WINDOW)
    data = json.loads(r.stdout) if r.stdout.strip().startswith("{") else {}
    text = data.get("result") or ""
    if r.returncode != 0 or data.get("is_error"):
        raise RuntimeError((text or r.stderr or r.stdout or "claude did not answer").strip()[:400])
    return text


def main():
    if len(sys.argv) > 2 and sys.argv[1] == "--code-review":
        code_review(json.loads(sys.argv[2]))
        return
    if len(sys.argv) > 2 and sys.argv[1] == "--detach":
        # Says it runs at once, then leaves the review to a process of its own.
        with open(sys.argv[2], encoding="utf-8") as f:
            req = json.load(f)
        req["at"] = int(time.time() * 1000)
        if req.get("level") not in CODE_LEVELS:
            req["level"] = "medium"
        write(req["out"], {"kind": "code-review", "at": req["at"], "model": req.get("model"), "level": req["level"],
                           "repo": req["cwd"], "session": req.get("session"), "running": True})
        flags = (0x00000200 | 0x08000000) if os.name == "nt" else 0  # CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
        subprocess.Popen([sys.executable, "-I", os.path.abspath(__file__), "--code-review", json.dumps(req)], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True, creationflags=flags,
                         start_new_session=os.name != "nt", env=ENV)
        return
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
        if out["model"] == "codex":
            text = codex(["-"], req["prompt"], os.path.dirname(out_path), 540)
        else:
            text = claude_answer(args, req, out_path)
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
