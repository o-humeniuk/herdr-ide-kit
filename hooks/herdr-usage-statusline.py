"""Claude Code status line command of the Herdr IDE kit: keeps the plan's usage limits for the Herdr usage chip.

Claude Code hands its status line command a JSON object on stdin: the session's model and effort and, for a
subscription, rate_limits (the 5-hour and the 7-day limit). This saves them to
<claude home>/run/herdr-usage/status.json and prints nothing itself.
If a status line command was configured before the kit was installed, it is kept in the file named by --then and
run with the same input, so its line still shows.
"""
import json
import os
import sys
import time

SESSIONS = 12          # the sessions kept, newest first
SESSION_AGE = 2 * 86400
REST_MS = 30000         # a report that says nothing new is written this often at most: each write wakes the views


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


def save(event):
    home = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    folder = os.path.join(home, "run", "herdr-usage")
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, "status.json")
    locked(target, lambda: merge(target, event))


def merge(target, event):
    try:
        with open(target, encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}
    if not isinstance(old, dict):
        old = {}
    now = int(time.time() * 1000)

    # A window is absent from an event now and then: the one reported last stays.
    limits = dict(old.get("rate_limits") or {})
    at = old.get("at")
    reported = event.get("rate_limits")
    if isinstance(reported, dict):
        for name in ("five_hour", "seven_day"):
            if isinstance(reported.get(name), dict):
                limits[name] = reported[name]
                at = now

    def part(name):
        return event.get(name) if isinstance(event.get(name), dict) else {}

    sessions = old.get("sessions") if isinstance(old.get("sessions"), dict) else {}
    told = dict(sessions)
    ident = event.get("session_id")
    if ident:
        sessions[ident] = {
            "at": now,
            "model": part("model").get("display_name") or part("model").get("id"),
            "effort": part("effort").get("level"),
            "name": event.get("session_name"),
            "cwd": part("workspace").get("current_dir") or event.get("cwd"),
            "project": part("workspace").get("project_dir"),
            "context": part("context_window").get("used_percentage"),
            "terminal": os.environ.get("HC_TERMINAL_ID"),
        }
    fresh = sorted(((k, v) for k, v in sessions.items() if isinstance(v, dict) and now - (v.get("at") or 0) < SESSION_AGE * 1000),
                   key=lambda kv: -kv[1]["at"])[:SESSIONS]

    new = {"at": at, "rate_limits": limits, "sessions": dict(fresh)}
    last = (told.get(ident) or {}).get("at") if ident and isinstance(told.get(ident), dict) else None
    if last and now - last < REST_MS and timeless(new) == timeless(dict(old, sessions=told)):
        return
    write_json(target, new)


def timeless(status):
    """The status without its times, and with its sessions in no order."""
    return {"rate_limits": status.get("rate_limits"),
            "sessions": {k: {n: x for n, x in v.items() if n != "at"} for k, v in status["sessions"].items() if isinstance(v, dict)}}


def main():
    raw = sys.stdin.buffer.read()
    try:
        event = json.loads(raw.decode("utf-8", "replace"))
        if isinstance(event, dict):
            save(event)
    except Exception:
        pass
    if len(sys.argv) > 2 and sys.argv[1] == "--then":
        try:
            with open(sys.argv[2], encoding="utf-8") as f:
                command = f.read().strip()
            if command:
                import subprocess  # only here: the import costs some 9 ms on every status line refresh
                done = subprocess.run(command, shell=True, input=raw, stdout=subprocess.PIPE, timeout=10)
                sys.stdout.buffer.write(done.stdout)
        except Exception:
            pass


if __name__ == "__main__":
    main()
