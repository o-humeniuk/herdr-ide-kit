"""PostToolUse hook for Write and Edit: lists the files an agent created or changed, for the Herdr Files panel.

Claude Code names the file in the tool's input. Codex reports its one edit tool, apply_patch, with the patch as text:
the files are in its "*** Add File:" lines. Both agents' files go into one list."""
import json
import os
import re
import sys
import time

KEEP = 200
MAX_AGE_MS = 24 * 60 * 60 * 1000
# A file created this recently is still shown as new after an edit.
NEW_MS = 30 * 60 * 1000
# A file's line in a Codex patch; "Move to" follows the "Update File" it renames.
PATCH = re.compile(r"^\*\*\* (Add File|Update File|Move to): (.+?)\s*$", re.M)


def locked(target, change):
    """Runs change() holding <target>.lock, so hooks of agents working at once do not overwrite each other's entries."""
    lock, fd = target + ".lock", None
    for _ in range(200):
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            break
        except (FileExistsError, PermissionError):
            try:
                if time.time() - os.path.getmtime(lock) > 5:
                    os.remove(lock)  # left behind by a run that was stopped
                    continue
            except OSError:
                pass
            time.sleep(0.005)
        except OSError:
            break
    # Without the lock after a second, write anyway: an entry that may be lost beats none.
    try:
        change()
    finally:
        if fd is not None:
            os.close(fd)
            try:
                os.remove(lock)
            except OSError:
                pass


def write_json(target, data):
    """Writes through a temporary file and replaces target, retrying while a reader holds it (Windows refuses then)."""
    tmp = "%s.%d.tmp" % (target, os.getpid())
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f)
        for attempt in range(25):
            try:
                os.replace(tmp, target)
                return
            except PermissionError:
                if attempt == 24:
                    raise
                time.sleep(0.02)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def main():
    # When the edit was made: in the background a later edit's hook can finish first.
    at = int(time.time() * 1000)
    # A review Review started (reviewer.py) is no agent's work.
    if os.environ.get("HERDR_IDE_KIT_REVIEWER"):
        return
    try:
        # As UTF-8, what both agents write: sys.stdin would read it in the code page of Windows.
        event = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except ValueError:
        return
    files = patched(event) if event.get("tool_name") == "apply_patch" else written(event)
    if not files:
        return
    cwd = event.get("cwd") or os.getcwd()

    folder = os.path.join(os.path.expanduser("~"), ".claude", "run", "herdr-recent")
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, "recent.json")

    def change():
        for path, created in files:
            record(target, os.path.normpath(os.path.join(cwd, path)), created, at)
    locked(target, change)


def written(event):
    """[(path, created)] of a Claude Code edit tool."""
    tool_input = event.get("tool_input") or {}
    path = tool_input.get("file_path") or tool_input.get("notebook_path")
    if not path:
        return []
    response = event.get("tool_response")
    # Only a Write that did not overwrite makes a new file; everything else changes one.
    return [(path, event.get("tool_name", "Write") == "Write" and not (isinstance(response, dict) and response.get("type") == "update"))]


def patched(event):
    """[(path, created)] of a Codex patch, each file once; none when the patch was refused."""
    tool_input, response = event.get("tool_input"), event.get("tool_response")
    text = tool_input.get("command") if isinstance(tool_input, dict) else None
    if not isinstance(text, str) or (isinstance(response, str) and re.match(r"Exit code: [^0]", response)):
        return []
    found = {}
    last = None
    for kind, path in PATCH.findall(text):
        if kind == "Move to":
            found.pop(last, None)  # renamed: the old name is gone
        found[path] = kind != "Update File"
        last = path
    return list(found.items())


def record(target, path, created, at):
    now = int(time.time() * 1000)
    try:
        with open(target, encoding="utf-8") as f:
            entries = json.load(f)
    except (OSError, ValueError):
        entries = []
    same = os.path.normcase(path)
    kept, kind = [], "new" if created else "edit"
    for e in entries if isinstance(entries, list) else []:
        if not isinstance(e, dict) or not e.get("path") or now - e.get("at", 0) >= MAX_AGE_MS:
            continue
        if os.path.normcase(e["path"]) != same:
            kept.append(e)
            continue
        at = max(at, e.get("at", 0))
        if e.get("kind", "new") == "new" and now - e.get("at", 0) < NEW_MS:
            kind = "new"
    entry = {"path": path, "at": at, "kind": kind}
    # The Herdr terminal of the agent that wrote it, so a view can tell agents apart.
    if os.environ.get("HC_TERMINAL_ID"):
        entry["terminal"] = os.environ["HC_TERMINAL_ID"]
    kept.append(entry)
    write_json(target, kept[-KEEP:])


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
