"""Adds up the tokens Claude Code or Codex used in the last 7 days, from its session transcripts, for the Herdr
claude-usage mod.

  python usage.py [--agent claude|codex] [--claude-home DIR] [--codex-home DIR]

Writes <claude home>/run/herdr-usage/usage.json, for Codex codex-usage.json beside it. A transcript is read once and then only where it grew: what was
counted is kept in scan.json beside it. Only token counts, model names, times and project folder names are kept.
For Codex the last limits and sessions are taken from the transcripts too: its hooks report them only at a turn's end,
once they are trusted, and not for a turn that was refused.
"""
import argparse
import glob
import json
import os
import sys
import time

KEEP_DAYS = 8
SLOT = 600  # seconds: tokens are kept per 10 minutes, per model
TAIL = 40   # the last messages of a file, kept so that a later line of the same message replaces its count
FIELDS = ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")


def parse_time(text):
    # "2026-12-15T10:31:28.941Z" -> epoch seconds
    try:
        base = time.strptime(text[:19], "%Y-%m-%dT%H:%M:%S")
    except (TypeError, ValueError):
        return None
    import calendar
    return calendar.timegm(base)


def scan(path, known, cutoff):
    """Reads what was added to a transcript since `known` and returns the file's updated record."""
    size = os.path.getsize(path)
    rec = known if known and known.get("offset", 0) <= size else {"offset": 0, "slots": {}, "tail": {}, "project": None}
    if rec["offset"] == size:
        return rec
    slots, tail = rec["slots"], rec["tail"]
    with open(path, "rb") as f:
        f.seek(rec["offset"])
        data = f.read()
    end = data.rfind(b"\n")
    if end < 0:
        return rec
    for raw in data[:end].split(b"\n"):
        if b'"usage"' not in raw or b'"assistant"' not in raw:
            continue
        try:
            line = json.loads(raw)
        except ValueError:
            continue
        message = line.get("message")
        if line.get("type") != "assistant" or not isinstance(message, dict) or not isinstance(message.get("usage"), dict):
            continue
        model = message.get("model") or "unknown"
        if model.startswith("<"):  # "<synthetic>": no request was made
            continue
        at = parse_time(line.get("timestamp"))
        if at is None:
            continue
        if rec["project"] is None and line.get("cwd"):
            rec["project"] = os.path.basename(line["cwd"].replace("\\", "/").rstrip("/")) or line["cwd"]
        usage = message["usage"]
        counts = [int(usage.get(field) or 0) for field in FIELDS]
        key = "%d|%s" % (at - at % SLOT, model)
        ident = message.get("id") or line.get("uuid")
        # A message is written once per content block, with the same id: the last line's counts stand.
        earlier = tail.pop(ident, None) if ident else None
        if earlier:
            old = slots.get(earlier[0])
            if old:
                for i in range(4):
                    old[i] -= earlier[1][i]
                old[4] -= 1
        slot = slots.setdefault(key, [0, 0, 0, 0, 0])
        for i in range(4):
            slot[i] += counts[i]
        slot[4] += 1
        if ident:
            tail[ident] = [key, counts]
            if len(tail) > TAIL:
                del tail[next(iter(tail))]
    rec["offset"] += end + 1
    rec["slots"] = {k: v for k, v in slots.items() if int(k.split("|", 1)[0]) >= cutoff and v[4] > 0}
    return rec


def scan_codex(path, known, cutoff):
    """scan for a Codex transcript. Each response has a token_usage_record; in transcripts of an earlier Codex without
    them the token_count events are taken. Its input count holds the cached tokens: they are told apart here."""
    size = os.path.getsize(path)
    rec = known if known and "status" in known and known.get("offset", 0) <= size else {
        "offset": 0, "slots": {}, "project": None, "model": None, "records": False, "status": {}}
    if rec["offset"] == size:
        return rec
    slots = rec["slots"]
    with open(path, "rb") as f:
        f.seek(rec["offset"])
        data = f.read()
    end = data.rfind(b"\n")
    if end < 0:
        return rec
    for raw in data[:end].split(b"\n"):
        if not any(mark in raw for mark in (b'"session_meta"', b'"turn_context"', b'"token_usage_record"', b'"token_count"', b'"task_complete"')):
            continue
        try:
            line = json.loads(raw)
        except ValueError:
            continue
        kind, p = line.get("type"), line.get("payload")
        if not isinstance(p, dict):
            continue
        if kind in ("session_meta", "turn_context"):
            if rec["project"] is None and p.get("cwd"):
                rec["project"] = os.path.basename(p["cwd"].replace("\\", "/").rstrip("/")) or p["cwd"]
            rec["model"] = p.get("model") or rec["model"]
            codex_session(rec["status"], kind, p, line)
            continue
        codex_limits(rec["status"], p, line)
        if kind == "token_usage_record":
            if not rec["records"]:
                rec["records"] = True
                slots.clear()  # counted from the events so far: the records say it exactly
            usage, model = p.get("usage"), p.get("model")
        elif p.get("type") == "token_count" and not rec["records"]:
            usage, model = (p.get("info") or {}).get("last_token_usage"), None
        else:
            continue
        at = parse_time(line.get("timestamp"))
        if at is None or not isinstance(usage, dict):
            continue
        cached, written = int(usage.get("cached_input_tokens") or 0), int(usage.get("cache_write_input_tokens") or 0)
        counts = [max(0, int(usage.get("input_tokens") or 0) - cached - written), int(usage.get("output_tokens") or 0), written, cached, 1]
        if not any(counts[:4]):
            continue  # a copied or refused turn: no tokens
        add(slots.setdefault("%d|%s" % (at - at % SLOT, model or rec["model"] or "unknown"), [0, 0, 0, 0, 0]), counts)
    rec["offset"] += end + 1
    rec["slots"] = {k: v for k, v in slots.items() if int(k.split("|", 1)[0]) >= cutoff}
    return rec


def codex_session(status, kind, p, line):
    if kind == "session_meta":
        status["id"] = p.get("id") or status.get("id")
        # Its helpers' (reviewers, subagents) and codex exec runs: their limits count, they are no session to show.
        status["helper"] = isinstance(p.get("source"), dict) or p.get("source") == "exec"
    status["cwd"] = p.get("cwd") or status.get("cwd")
    status["model"], status["effort"] = p.get("model") or status.get("model"), p.get("effort") or status.get("effort")
    status["at"] = (parse_time(line.get("timestamp")) or 0) * 1000 or status.get("at")


def codex_limits(status, p, line):
    """The plan's limits as this transcript reported them last, in the form of the status line's, and a turn refused."""
    at = (parse_time(line.get("timestamp")) or 0) * 1000
    if p.get("type") == "token_count":
        status["at"] = at or status.get("at")
        info, limits = p.get("info"), p.get("rate_limits")
        if isinstance(info, dict) and info.get("model_context_window"):
            status["context"] = min(100, 100 * ((info.get("last_token_usage") or {}).get("total_tokens") or 0) / info["model_context_window"])
        for w in (limits.get("primary"), limits.get("secondary")) if isinstance(limits, dict) else ():
            name = {300: "five_hour", 10080: "seven_day"}.get(w.get("window_minutes")) if isinstance(w, dict) else None
            if name:
                status.setdefault("limits", {})[name] = {"used_percentage": w.get("used_percent"), "resets_at": w.get("resets_at")}
                status["limits_at"] = at
    elif p.get("type") == "task_complete" and isinstance(p.get("error"), dict) and p["error"].get("codex_error_info") == "usage_limit_exceeded":
        status["refused_at"] = at


def codex_status(files, now):
    """What the hooks keep in codex.json, put together from the transcripts: the newest limits and the sessions of two days."""
    seen = [rec["status"] for rec in files.values() if rec.get("status")]
    newest = max((s for s in seen if s.get("limits")), key=lambda s: s["limits_at"], default={})
    limits, at = {k: dict(v) for k, v in (newest.get("limits") or {}).items()}, newest.get("limits_at")
    refused = max((s.get("refused_at") or 0 for s in seen), default=0)
    if refused > (at or 0):
        at = refused
        # A refusal does not say which limit it was: the one used most, of those that have not started over since.
        open_ = [w for w in limits.values() if (w.get("resets_at") or 0) > refused / 1000]
        if open_:
            max(open_, key=lambda w: w.get("used_percentage") or 0).update(used_percentage=100, reached=True)
    sessions = {s["id"]: {"at": s["at"], "model": s.get("model"), "effort": s.get("effort"), "cwd": s.get("cwd"), "project": s.get("cwd"),
                          "context": s.get("context")}
                for s in seen if s.get("id") and s.get("model") and not s.get("helper") and s.get("at") and now * 1000 - s["at"] < 2 * 86400000}
    return {"at": at, "rate_limits": limits, "sessions": sessions}


def add(total, counts):
    for i in range(5):
        total[i] += counts[i]


def codex_models(home):
    """The models Codex offers and their effort levels, from the list it keeps for its own /model."""
    try:
        with open(os.path.join(home, "models_cache.json"), encoding="utf-8") as f:
            listed = [m for m in json.load(f)["models"] if m.get("visibility") == "list" and m.get("slug")]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return [{"id": m["slug"], "name": m.get("display_name") or m["slug"],
             "efforts": [x.get("effort") for x in m.get("supported_reasoning_levels") or [] if x.get("effort")]}
            for m in sorted(listed, key=lambda m: m.get("priority") or 0)][:12]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--claude-home", default=os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude"))
    parser.add_argument("--codex-home", default=os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex"))
    parser.add_argument("--agent", choices=["claude", "codex"], default="claude")
    args = parser.parse_args()
    codex = args.agent == "codex"
    folder = os.path.join(args.claude_home, "run", "herdr-usage")
    os.makedirs(folder, exist_ok=True)
    state_path, out_path = (os.path.join(folder, ("codex-" if codex else "") + name) for name in ("scan.json", "usage.json"))
    now = time.time()
    cutoff = now - KEEP_DAYS * 86400
    try:
        with open(state_path, encoding="utf-8") as f:
            state = json.load(f)
    except (OSError, ValueError):
        state = {}
    projects = os.path.join(args.codex_home, "sessions") if codex else os.path.join(args.claude_home, "projects")
    paths = (glob.glob(os.path.join(projects, "*", "*", "*", "*.jsonl")) if codex
             else glob.glob(os.path.join(projects, "*", "*.jsonl")) + glob.glob(os.path.join(projects, "*", "*", "subagents", "*.jsonl")))
    files = {}
    for path in paths:
        try:
            if os.path.getmtime(path) < cutoff:
                continue
            rel = os.path.relpath(path, projects).replace("\\", "/")
            files[rel] = (scan_codex if codex else scan)(path, state.get(rel), cutoff)
        except OSError:
            continue

    # The 5-hour window is the plan's own when the status line has reported it, else the last five hours.
    h5_from = now - 5 * 3600
    try:
        with open(os.path.join(folder, "codex.json" if codex else "status.json"), encoding="utf-8") as f:
            resets = ((json.load(f).get("rate_limits") or {}).get("five_hour") or {}).get("resets_at")
        if isinstance(resets, (int, float)) and resets > now:
            h5_from = resets - 5 * 3600
    except (OSError, ValueError, AttributeError):
        pass
    local = time.localtime(now)
    midnight = time.mktime((local.tm_year, local.tm_mon, local.tm_mday, 0, 0, 0, 0, 0, -1))
    d7_from = now - 7 * 86400
    windows = {"h5": [h5_from, {}], "today": [midnight, {}], "d7": [d7_from, {}]}
    days = [[midnight - n * 86400, [0, 0, 0, 0, 0]] for n in range(6, -1, -1)]
    by_project = {}
    for rel, rec in files.items():
        # A subagent's tokens count for the project of the session that started it.
        project = rec.get("project") or rel.split("/", 1)[0]
        for key, counts in rec["slots"].items():
            at, model = key.split("|", 1)
            at = int(at)
            for start, models in windows.values():
                if at >= start - SLOT:
                    add(models.setdefault(model, [0, 0, 0, 0, 0]), counts)
            if at >= d7_from - SLOT:
                add(by_project.setdefault(project, [0, 0, 0, 0, 0]), counts)
            for start, total in days:
                if start <= at < start + 86400:
                    add(total, counts)
    out = {
        "at": int(now * 1000),
        "fields": ["input", "output", "cache_write", "cache_read", "messages"],
        "windows": {name: {"from": int(start * 1000), "models": models} for name, (start, models) in windows.items()},
        "days": [{"day": time.strftime("%a %d", time.localtime(start)), "counts": total} for start, total in days],
        "projects": sorted(([name, counts] for name, counts in by_project.items()), key=lambda p: -(p[1][0] + p[1][1] + p[1][2]))[:12],
        "transcripts": len(files),
    }
    if codex:
        out["models"] = codex_models(args.codex_home)
        out["status"] = codex_status(files, now)
    for path, value in ((state_path, files), (out_path, out)):
        tmp = "%s.%d.tmp" % (path, os.getpid())
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(value, f, separators=(",", ":"))
        os.replace(tmp, path)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # the mod shows the reason
        sys.stderr.write("usage.py: %s\n" % error)
        sys.exit(1)
