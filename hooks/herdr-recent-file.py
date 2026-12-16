"""PostToolUse hook for Write and Edit: lists the files Claude Code created or changed, for the Herdr Files panel."""
import json
import os
import sys
import time

KEEP = 200
MAX_AGE_MS = 24 * 60 * 60 * 1000
# A file created this recently is still shown as new after an edit.
NEW_MS = 30 * 60 * 1000


def main():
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
    kept.append({"path": path, "at": now, "kind": kind})
    tmp = "%s.%d.tmp" % (target, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(kept[-KEEP:], f)
    os.replace(tmp, target)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
