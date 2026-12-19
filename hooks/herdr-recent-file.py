"""PostToolUse hook for Write and Edit: lists the files Claude Code created or changed, for the Herdr Files panel."""
import json
import os
import sys
import time

KEEP = 200
MAX_AGE_MS = 24 * 60 * 60 * 1000
# A file created this recently is still shown as new after an edit.
NEW_MS = 30 * 60 * 1000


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
    # A review Review started (reviewer.py) is no agent's work.
    if os.environ.get("HERDR_IDE_KIT_REVIEWER"):
        return
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return
    tool_input = event.get("tool_input") or {}
    path = tool_input.get("file_path") or tool_input.get("notebook_path")
    if not path:
        return
    response = event.get("tool_response")
    # Only a Write that did not overwrite makes a new file; everything else changes one.
    created = event.get("tool_name", "Write") == "Write" and not (isinstance(response, dict) and response.get("type") == "update")
    if not os.path.isabs(path):
        path = os.path.join(event.get("cwd") or os.getcwd(), path)
    path = os.path.normpath(path)

    folder = os.path.join(os.path.expanduser("~"), ".claude", "run", "herdr-recent")
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, "recent.json")
    locked(target, lambda: record(target, path, created))


def record(target, path, created):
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
        elif e.get("kind", "new") == "new" and now - e.get("at", 0) < NEW_MS:
            kind = "new"
    entry = {"path": path, "at": now, "kind": kind}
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
