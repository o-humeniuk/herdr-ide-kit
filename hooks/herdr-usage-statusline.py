"""Claude Code status line command of the Herdr IDE kit: keeps the plan's usage limits for the Herdr usage chip.

Claude Code hands its status line command a JSON object on stdin: the session's model and effort and, for a
subscription, rate_limits (the 5-hour and the 7-day limit). This saves them to
<claude home>/run/herdr-usage/status.json and prints nothing itself.
If a status line command was configured before the kit was installed, it is kept in the file named by --then and
run with the same input, so its line still shows.
"""
import json
import os
import subprocess
import sys
import time

SESSIONS = 12          # the sessions kept, newest first
SESSION_AGE = 2 * 86400


def save(event):
    home = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    folder = os.path.join(home, "run", "herdr-usage")
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, "status.json")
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
        }
    fresh = sorted(((k, v) for k, v in sessions.items() if isinstance(v, dict) and now - (v.get("at") or 0) < SESSION_AGE * 1000),
                   key=lambda kv: -kv[1]["at"])[:SESSIONS]

    tmp = "%s.%d.tmp" % (target, os.getpid())
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"at": at, "rate_limits": limits, "sessions": dict(fresh)}, f)
        os.replace(tmp, target)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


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
                done = subprocess.run(command, shell=True, input=raw, stdout=subprocess.PIPE, timeout=10)
                sys.stdout.buffer.write(done.stdout)
        except Exception:
            pass


if __name__ == "__main__":
    main()
