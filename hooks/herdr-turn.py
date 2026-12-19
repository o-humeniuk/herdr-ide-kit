"""UserPromptSubmit and Stop hook: saves the work tree of the agent's git repository before and after each turn, for
the "Last turn" of Herdr's Review tab. Nothing in the repository changes: a copy of the index takes in the files
(`git add -A` on the copy) and `git write-tree` stores them as a tree object. The tree has no ref, so git's gc
removes it after some weeks. Ignored files are left out, as git leaves them out.
The hook answers Claude Code at once and takes the snapshot in a detached copy of itself (about 0.3 s on a large
repository), so a prompt is not held up; the agent takes longer than that before its first edit."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

KEEP = 50  # repositories remembered
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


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


def git(args, cwd, env=None):
    return subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false"] + args, cwd=cwd, env=env,
                          capture_output=True, text=True, timeout=60, creationflags=NO_WINDOW)


def snapshot(cwd):
    """(repository root, tree id) of the work tree as it is now, or None outside a repository."""
    where = git(["rev-parse", "--show-toplevel", "--git-path", "index"], cwd)
    if where.returncode != 0:
        return None
    root, index = where.stdout.splitlines()[:2]
    index = os.path.join(cwd, index)
    fd, tmp = tempfile.mkstemp(prefix="herdr-turn-", suffix=".index")
    os.close(fd)
    try:
        # A copy of the real index: files whose stat matches are not read again, so this is about as quick as status.
        if os.path.isfile(index):
            shutil.copyfile(index, tmp)
        else:
            os.remove(tmp)
        env = dict(os.environ, GIT_INDEX_FILE=tmp)
        git(["add", "-A", "--ignore-errors"], root, env)
        tree = git(["write-tree"], root, env)
        return (root.replace("\\", "/"), tree.stdout.strip()) if tree.returncode == 0 and tree.stdout.strip() else None
    finally:
        for path in (tmp, tmp + ".lock"):
            try:
                os.remove(path)
            except OSError:
                pass


def record(target, root, tree, event, session, now):
    try:
        with open(target, encoding="utf-8") as f:
            turns = json.load(f)
    except (OSError, ValueError):
        turns = {}
    if not isinstance(turns, dict):
        turns = {}
    entry = turns.get(root) if isinstance(turns.get(root), dict) else {}
    started = entry.setdefault("open", {})
    if event == "UserPromptSubmit":
        # A snapshot that finishes after the turn's end was recorded belongs to no turn.
        if (entry.get("last") or {}).get("session") == session and entry["last"].get("at", 0) > now:
            return
        started[session] = {"before": tree, "at": now}
    else:
        begun = started.get(session)
        if not begun or begun.get("at", 0) > now:
            return
        del started[session]
        entry["last"] = {"before": begun["before"], "after": tree, "from": begun["at"], "at": now, "session": session,
                         "terminal": os.environ.get("HC_TERMINAL_ID")}
    entry["at"] = max(entry.get("at", 0), now)
    turns[root] = entry
    # The repositories used last; a turn that never ended is forgotten after a day.
    for e in turns.values():
        if isinstance(e, dict):
            e["open"] = {s: o for s, o in (e.get("open") or {}).items() if now - o.get("at", 0) < 86400000}
    kept = sorted(turns.items(), key=lambda kv: kv[1].get("at", 0) if isinstance(kv[1], dict) else 0)[-KEEP:]
    write_json(target, dict(kept))


def snap(job):
    """The detached part: the snapshot, then the record."""
    found = snapshot(job["cwd"])
    if not found:
        return
    folder = os.path.join(os.path.expanduser("~"), ".claude", "run", "herdr-recent")
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, "turns.json")
    locked(target, lambda: record(target, found[0], found[1], job["event"], job["session"], job["at"]))


def main():
    if len(sys.argv) > 2 and sys.argv[1] == "--snap":
        snap(json.loads(sys.argv[2]))
        return
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return
    name = event.get("hook_event_name")
    if name not in ("UserPromptSubmit", "Stop"):
        return
    job = {"event": name, "cwd": event.get("cwd") or os.getcwd(), "session": event.get("session_id") or "?", "at": int(time.time() * 1000)}
    # Detached: Claude Code does not wait for it, and it outlives this process.
    flags = (0x00000200 | 0x08000000) if os.name == "nt" else 0  # CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    subprocess.Popen([sys.executable, "-I", os.path.abspath(__file__), "--snap", json.dumps(job)], stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True, creationflags=flags,
                     start_new_session=os.name != "nt")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
