"""Runs the same events through hooks/*.py and the worker's `hook` and `statusline`, and compares what they saved.
Run after cargo build --release, from any directory. Uses only temporary folders."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

here = Path(__file__).resolve().parent
exe = str(here / "target" / "release" / ("herdr-kit-core.exe" if os.name == "nt" else "herdr-kit-core"))
hooks = here.parent / "hooks"
RECENT, TURN, LINE = (str(hooks / n) for n in ("herdr-recent-file.py", "herdr-turn.py", "herdr-usage-statusline.py"))


def bare(value):
    """Without the times, which differ from run to run."""
    if isinstance(value, dict):
        return {k: bare(v) for k, v in value.items() if k not in ("at", "from", "first")}
    return [bare(v) for v in value] if isinstance(value, list) else value


class Side:
    def __init__(self, folder, native):
        self.home, self.native = Path(folder), native
        self.env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "HC_TERMINAL_ID", "HERDR_IDE_KIT_REVIEWER")}
        self.env.update(HOME=folder, USERPROFILE=folder, HC_TERMINAL_ID="t1")

    def run(self, script, event, *more, env=None):
        command = [exe, "statusline" if script == LINE else "hook", script] if self.native else [sys.executable, "-I", script]
        given = event if isinstance(event, bytes) else json.dumps(event, ensure_ascii=False).encode()
        done = subprocess.run(command + list(more), input=given, env=dict(self.env, **(env or {})), capture_output=True, timeout=60)
        assert done.returncode == 0 and not done.stderr, (command, done)
        return done.stdout.replace(b"\r\n", b"\n")

    def saved(self):
        out = {}
        for path in sorted((self.home / ".claude").rglob("*.json")):
            out[path.relative_to(self.home).as_posix()] = bare(json.loads(path.read_text(encoding="utf-8")))
        return out


def edit(tool, path, response=None, **more):
    return dict({"hook_event_name": "PostToolUse", "tool_name": tool, "tool_input": {"file_path": path}, "tool_response": response or {}}, **more)


def patch(text, response="Exit code: 0"):
    return {"hook_event_name": "PostToolUse", "tool_name": "apply_patch", "tool_input": {"command": text}, "tool_response": response}


with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
    folder = os.path.realpath(folder)
    work = os.path.join(folder, "wörk dir")
    os.makedirs(os.path.join(work, "sub"))
    for name in ("python", "native"):
        os.makedirs(os.path.join(folder, name))
    sides = [Side(os.path.join(folder, "python"), False), Side(os.path.join(folder, "native"), True)]

    def both(label, script, event, *more, **options):
        said = [s.run(script, event, *more, **options) for s in sides]
        assert said[0] == said[1], (label, said)
        a, b = (s.saved() for s in sides)
        assert a == b, "%s\npython: %s\nnative: %s" % (label, json.dumps(a, ensure_ascii=False), json.dumps(b, ensure_ascii=False))
        print("same:", label)

    for label, event in [
        ("a new file", edit("Write", "a.txt", {"type": "create"}, cwd=work)),
        ("the new file edited", edit("Edit", "a.txt", cwd=work)),
        ("an overwrite", edit("Write", os.path.join(work, "b.txt"), {"type": "update"}, cwd=work)),
        ("dots in the path", edit("Edit", "sub/../sub/./ü.txt", cwd=work)),
        ("a notebook", {"tool_name": "NotebookEdit", "tool_input": {"notebook_path": "n.ipynb"}, "cwd": work}),
        ("a patch", dict(patch("*** Begin Patch\n*** Add File: p1.txt\n+x\n*** Update File: p2.txt\n*** Move to: p3.txt\n*** Delete File: p4.txt\n*** End Patch"), cwd=work)),
        ("a refused patch", dict(patch("*** Add File: p9.txt\n+x", "Exit code: 1\nno"), cwd=work)),
        ("no file", {"tool_name": "Write", "tool_input": {}, "cwd": work}),
        ("not JSON", b"{nope"),
        ("empty", b""),
    ]:
        both(label, RECENT, event)
    both("a review the kit started", RECENT, edit("Write", "never.txt", cwd=work), env={"HERDR_IDE_KIT_REVIEWER": "1"})

    usage = {"session_id": "s1", "session_name": "nämé", "model": {"id": "m", "display_name": "M"}, "effort": {"level": "high"}, "cwd": work,
             "workspace": {"current_dir": work, "project_dir": work}, "context_window": {"used_percentage": 12.5},
             "rate_limits": {"five_hour": {"used_percentage": 3, "resets_at": 1900000000}}}
    both("a status line", LINE, usage)
    times = [(s.home / ".claude/run/herdr-usage/status.json").stat().st_mtime_ns for s in sides]
    both("the same again", LINE, usage)
    assert times == [(s.home / ".claude/run/herdr-usage/status.json").stat().st_mtime_ns for s in sides], "an unchanged status was written"
    both("only the week's window", LINE, dict(usage, rate_limits={"seven_day": {"used_percentage": 40, "resets_at": 1900000001}}))
    both("another session, no limits", LINE, {"session_id": "s2", "model": {"id": "m2"}, "cwd": work})
    then = os.path.join(folder, "then.txt")
    Path(then).write_text('"%s" -c "import sys;print(len(sys.stdin.read())>9, sys.argv[1])" "two words"' % sys.executable, encoding="utf-8")
    both("the person's own status line", LINE, usage, "--then", then)

    def git(*args):
        subprocess.run(["git", "-c", "user.name=x", "-c", "user.email=x@example.invalid", *args], cwd=work, check=True, capture_output=True)

    git("init", "-q")
    Path(work, "f.txt").write_text("1\n")
    git("add", "f.txt")
    git("commit", "-qm", "x")
    talk = os.path.join(folder, "talk.jsonl")
    Path(talk).write_text("", encoding="utf-8")
    base = {"session_id": "s1", "cwd": work, "transcript_path": talk}

    def turn(label, event):
        for s in sides:
            began = time.time()
            s.run(TURN, dict(base, **event))
            s.waited = time.time() - began
        # The snapshot runs on by itself.
        for _ in range(200):
            time.sleep(.1)
            a, b = (s.saved() for s in sides)
            if a == b and a != turn.last:
                break
        assert a == b and a != turn.last, "%s\npython: %s\nnative: %s" % (label, json.dumps(a), json.dumps(b))
        turn.last = a
        print("same: %s (waited %d and %d ms)" % (label, sides[0].waited * 1000, sides[1].waited * 1000))

    turn.last = sides[0].saved()
    turn("a session starts", {"hook_event_name": "SessionStart", "source": "startup"})
    turn("a prompt", {"hook_event_name": "UserPromptSubmit", "prompt": "  dö\n this " + "x" * 300})
    Path(work, "f.txt").write_text("2\n")
    turn("the turn ends", {"hook_event_name": "Stop", "background_tasks": [
        {"type": "bash", "command": "sleep 9", "status": "running"}, {"type": "agent", "description": "d" * 200, "status": "completed"}, {"status": "running", "agent_type": "Explore"}]})
print("the hooks do the same")
