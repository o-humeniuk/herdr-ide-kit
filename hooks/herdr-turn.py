"""UserPromptSubmit, Stop and SessionStart hook: saves the work tree of the agent's git repository before and after
each turn, for the agent sessions of Herdr's Review tab. Nothing in the repository changes: a copy of the index takes in
the files (`git add -A` on the copy) and `git write-tree` stores them as a tree object. The tree has no ref, so git's
gc removes it after some weeks. Ignored files are left out, as git leaves them out.
That copy is kept per repository between snapshots (in run/herdr-recent/index, the INDEXES used last), so only files
changed since the last snapshot are read: a fresh copy of the real index holds no untracked files, and hashing them
all again took 1.6 s on 50,000 files with 3,000 untracked; a kept one, about 0.3 s.
The hook answers the agent at once and takes the snapshot in a detached copy of itself, so a prompt is not held up.
At a turn's end it also keeps what the session left running (Claude Code's `background_tasks`: shells, subagents),
per terminal, in background.json, for the kit's Agents overview. A Claude Code without that field records nothing.
Each repository's sessions are kept in sessions/<name>.json (named in its turns.json entry): per session its turns, with
the start of each prompt, and the paths they changed, for Review's sessions. A file of its own, as Herdr reads 1 MiB.
At a turn's end it also reads what the session's transcript added since the last time: the goal, the plan files, the
files Claude's tools wrote and the model, for Review's session Overview and Plan.
A session can work in several repositories: each turn snapshots all it has met (session-repos.json keeps them per
session), and a turn's end adds those it wrote files in or committed in (`cd` / `git -C`). A repository met during a turn
is compared with its last commit for that turn, less what was uncommitted before it, and the turn is marked
approximate.
On SessionStart (a new claude, or /clear) the session is kept at once with no turns, so Review shows it before its first
turn ends. The transcript's names are kept too: a /rename (`title`), Claude's title (`ai_title`), and the name /clear
carried over from the session before (`inherited`), which is not this session's.
Codex runs the same hook. Its transcript is another format (read_codex); its goal is in a database of its own and its
thread names in an index, both in the Codex home. It has no status line command, so the plan limits, model and effort
its transcript reports are kept here too, in run/herdr-usage/codex.json, for the usage chip."""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

KEEP = 50  # repositories remembered
INDEXES = 20  # kept index copies (one per repository; a few MB each on a large one)
SESSIONS, TURNS, PATHS, PROMPT = 8, 60, 500, 160  # per repository file: about 400 KB at most
GOAL, PLANS, EDITS, TASKS = 4000, 10, 100, 20  # kept per session from its transcript
USAGE_SESSIONS, USAGE_AGE = 12, 2 * 86400000  # sessions in codex.json, as the status line script keeps Claude's
# What is kept of a transcript until the session is in a repository, lists with how many of them.
EARLY = {"goal": 0, "model": 0, "title": 0, "ai_title": 0, "inherited": 0, "plans": PLANS, "edits": EDITS, "dirs": 20}
FIRST_READ = 32 << 20  # a transcript read the first time: at most its last 32 MB
REPOS, REPOS_KEPT, NEW_ROOTS = "session-repos.json", 50, 8  # each session's repositories; at most 8 new ones a turn
GIT_TIMEOUT, SLOW_REST = 60, 3600  # seconds a git run may take; how long a repository is left alone after that
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
# What a command does in turn: goes to a folder (cd X), or changes a repository through git, with git's own options (-C X).
ARG = r'(?:"[^"]*"|\'[^\']*\'|[^\s;&|)"\'])+'
STEPS = re.compile(r'\b(?:cd|pushd)\s+(?P<cd>' + ARG + r')'
                   r'|\bgit(?P<options>(?:\s+(?:-[Cc]\s+' + ARG + r'|--?[\w-]+(?:=' + ARG + r')?))*)\s+'
                   r'(?:commit|add|am|apply|checkout|switch|merge|rebase|reset|restore|rm|mv|stash(?!\s+(?:list|show)\b)|cherry-pick|revert)(?![\w-])')
GIT_FOLDER = re.compile(r'\s-C\s+(' + ARG + r')')
# A plan file named anywhere: …/plans/[<folders>/]<name>.md or a superpowers spec, absolute or relative to the session's folder.
PLAN = re.compile(r'(?:[A-Za-z]:)?(?:[^\s\x22\x27`<>|*?:;,()\[\]]*[\\/])?(?:plans|superpowers[\\/]specs)[\\/]'
                  r'(?:[^\s\x22\x27`<>|*?:;,()\[\]\\/]+[\\/]){0,3}[^\s\x22\x27`<>|*?:;,()\[\]\\/]+\.md', re.I)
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


def git(args, cwd, env=None, given=None):
    return subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false"] + args, cwd=cwd, env=env, input=given,
                          capture_output=True, encoding="utf-8", errors="replace", timeout=GIT_TIMEOUT, creationflags=NO_WINDOW)


def tree_of(root, index_file):
    """Takes the work tree into index_file and writes it as a tree: its id, or None (also when the index is locked)."""
    env = dict(os.environ, GIT_INDEX_FILE=index_file)
    try:
        added = git(["add", "-A", "--ignore-errors"], root, env)
    except subprocess.TimeoutExpired:
        # The stopped git leaves its lock; on Windows it can hold it a moment longer.
        for _ in range(20):
            try:
                os.remove(index_file + ".lock")
                break
            except FileNotFoundError:
                break
            except OSError:
                time.sleep(0.05)
        raise
    # Named in full: git also warns about line ends in the person's own yarn.lock.
    if os.path.basename(index_file) + ".lock" in (added.stderr or ""):
        return None
    # Nothing changed since the last snapshot: git left the index as it was, and its tree is known.
    told, mark = index_file + ".tree", index_mark(index_file)
    try:
        with open(told, encoding="utf-8") as f:
            was, tree = f.read().split()
        # Not after a week: git gc may have dropped a tree nothing refers to.
        if mark and was == mark and time.time() - os.path.getmtime(told) < 7 * 86400:
            return tree
    except (OSError, ValueError):
        pass
    tree = git(["write-tree"], root, env)
    tree = tree.stdout.strip() if tree.returncode == 0 else ""
    mark = index_mark(index_file)
    if tree and mark:
        try:
            with open(told, "w", encoding="utf-8") as f:
                f.write("%s %s" % (mark, tree))
        except OSError:
            pass
    return tree or None


def index_mark(path):
    """The checksum git ends an index with; None when there is none (index.skipHash writes zeros)."""
    try:
        with open(path, "rb") as f:
            f.seek(-20, os.SEEK_END)
            mark = f.read()
        return mark.hex() if any(mark) else None
    except OSError:
        return None


def place(cwd):
    """(top, index) of the repository around a folder, from its .git (a file in a worktree or a submodule), or None;
    asked of git when the environment says where the repository is."""
    if not any(os.environ.get(k) for k in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES")):
        top = repo_root(os.path.realpath(cwd))
        if not top:
            return None
        if os.path.isfile(top + "/.git/HEAD"):
            return top, top + "/.git/index"
        try:
            with open(top + "/.git", encoding="utf-8") as f:
                inside = os.path.join(top, f.read().partition("gitdir:")[2].strip())
            if os.path.isfile(os.path.join(inside, "HEAD")):
                return top, os.path.join(inside, "index")
        except OSError:
            pass
    where = git(["rev-parse", "--show-toplevel", "--git-path", "index"], cwd)
    if where.returncode != 0:
        return None
    top, index = where.stdout.splitlines()[:2]
    return top, os.path.join(cwd, index)


def snapshot(cwd, folder=None):
    """(repository root, tree id) of the work tree as it is now, or None outside a repository."""
    where = place(cwd)
    if not where:
        return None
    root, index = where
    name = root.replace("\\", "/")
    if not folder:
        return copied(name, root, index)
    kept_dir = os.path.join(folder, "index")
    kept = os.path.join(kept_dir, hashlib.sha1(name.lower().encode()).hexdigest()[:16])
    slow = kept + ".slow"
    try:
        if time.time() - os.path.getmtime(slow) < SLOW_REST:
            return None
        os.remove(slow)
    except OSError:
        pass
    try:
        try:
            os.makedirs(kept_dir, exist_ok=True)
            # A lock left by a snapshot that was stopped would send every later one to the slow path.
            if os.path.exists(kept + ".lock") and time.time() - os.path.getmtime(kept + ".lock") > 120:
                os.remove(kept + ".lock")
            if not os.path.isfile(kept) and os.path.isfile(index):
                shutil.copyfile(index, kept)
            tree = tree_of(root, kept)
            if tree:
                prune(kept_dir)
                return name, tree
        except OSError:
            pass
    except subprocess.TimeoutExpired:
        # Gigabytes of new files: every prompt and turn end would try again, in vain. The other repositories go on.
        try:
            with open(slow, "w"):
                pass
        except OSError:
            pass
        return None
    # Another snapshot of this repository holds the kept index (two agents at once), or there is none.
    try:
        return copied(name, root, index)
    except subprocess.TimeoutExpired:
        return None  # no rest: the snapshot that holds the kept index makes the next one quick


def copied(name, root, index):
    """snapshot with a fresh copy of the real index, which goes afterwards."""
    fd, tmp = tempfile.mkstemp(prefix="herdr-turn-", suffix=".index")
    os.close(fd)
    try:
        # A copy of the real index: files whose stat matches are not read again, so this is about as quick as status.
        if os.path.isfile(index):
            shutil.copyfile(index, tmp)
        else:
            os.remove(tmp)
        tree = tree_of(root, tmp)
        return (name, tree) if tree else None
    finally:
        for path in (tmp, tmp + ".lock", tmp + ".tree"):
            try:
                os.remove(path)
            except OSError:
                pass


def prune(kept_dir):
    """Keeps the INDEXES index copies used last."""
    try:
        files = [os.path.join(kept_dir, f) for f in os.listdir(kept_dir) if "." not in f]
        for path in sorted(files, key=os.path.getmtime)[:-INDEXES]:
            os.remove(path)
            if os.path.exists(path + ".tree"):
                os.remove(path + ".tree")
    except OSError:
        pass


def strings(value):
    """Every string in a tool's input, however deep."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from strings(v)


def plans_in(text):
    """Plan files named in a text; a long one (a file's content) is not searched, the pattern would take too long."""
    low = text.lower()
    if len(text) > 20000 or not ("plans" in low or "specs" in low):
        return []
    # A tool's path argument is one path, spaces and all: the pattern alone would cut it at "Registry Office".
    if "\n" not in text and low.endswith(".md") and any(text.endswith(m) for m in PLAN.findall(text)):
        return [text.strip()]
    return PLAN.findall(text)


def added_lines(path, offset):
    """(the JSON lines a transcript added from offset, where it was read to); None for the second when it is gone."""
    try:
        size = os.path.getsize(path)
    except OSError:
        return [], None
    if offset > size:
        offset = 0  # the file was written anew
    offset = max(offset, size - FIRST_READ)
    with open(path, "rb") as f:
        f.seek(offset)
        data = f.read()
    end = data.rfind(b"\n") + 1  # a line still being written is read next time
    out = []
    for line in data[:end].splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, dict):
            out.append(e)
    return out, offset + end


def note(found, kind, p, cwd):
    p = os.path.normpath(p if os.path.isabs(p) else os.path.join(cwd or "", p))
    if kind == "plans" and not os.path.isfile(p):
        return
    found[kind].append(p.replace("\\", "/"))


def note_dirs(found, command):
    """The folders a command changes a repository in through git: git's -C, else the last cd. A folder that is only
    looked at is not one. True when it changes one in the folder it was started in."""
    if not isinstance(command, str) or len(command) > 20000:
        return False
    here, own = "", False
    for m in STEPS.finditer(command):
        if m["cd"]:
            here = os.path.join(here, re.sub("[\"']", "", m["cd"]))
            continue
        at = here
        for d in GIT_FOLDER.findall(m["options"]):
            at = os.path.join(at, re.sub("[\"']", "", d))
        if os.path.isabs(at) or re.match(r"^[A-Za-z]:", at):
            found["dirs"].append(os.path.normpath(at).replace("\\", "/"))
        else:
            own = True
    return own


def read_transcript(path, offset):
    """What the transcript added from offset: {goal, plans, edits, model, title, ai_title, inherited, scan}, plans and
    edits newest last."""
    found = {"plans": [], "edits": [], "dirs": []}
    # A /rename name written before the session's first prompt was taken over at /clear from the session before.
    begun = offset > 0
    lines, scan = added_lines(path, offset)
    if scan is None:
        return found
    found["scan"] = scan
    for e in lines:
        cwd, att, msg = e.get("cwd"), e.get("attachment"), e.get("message")
        kind = e.get("type")
        if kind == "user":
            begun = True
        elif kind == "custom-title" and e.get("customTitle"):
            found["title" if begun else "inherited"] = str(e["customTitle"])[:PROMPT]
        elif kind == "ai-title" and e.get("aiTitle") and begun:
            found["ai_title"] = str(e["aiTitle"])[:PROMPT]
        if isinstance(att, dict) and att.get("type") == "goal_status" and att.get("condition"):
            found["goal"] = {"text": str(att["condition"])[:GOAL], "met": bool(att.get("met")), "at": e.get("timestamp")}
        if not isinstance(msg, dict):
            continue
        if e.get("type") == "assistant" and msg.get("model"):
            found["model"] = msg["model"]
        content = msg.get("content")
        # The person's own words can point at a plan ("carry out plans/x.md").
        if e.get("type") == "user" and isinstance(content, str):
            for m in plans_in(content):
                note(found, "plans", m, cwd)
        for block in content if isinstance(content, list) else []:
            if not isinstance(block, dict) or block.get("type") != "tool_use":
                continue
            name, data_in = block.get("name"), block.get("input") or {}
            if name in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
                p = data_in.get("file_path") or data_in.get("notebook_path")
                if isinstance(p, str):
                    note(found, "edits", p, cwd)
            if name in ("Bash", "PowerShell"):
                note_dirs(found, data_in.get("command"))
            for text in strings(data_in):
                for m in plans_in(text):
                    note(found, "plans", m, cwd)
    return found


def codex_home(path):
    """The Codex home a transcript is in: <home>/sessions/<year>/<month>/<day>/rollout-….jsonl."""
    for _ in range(5):
        path = os.path.dirname(path)
    return path


def read_codex(path, offset, session):
    """read_transcript for Codex (0.179): what its transcript added, with the goal and the name kept beside it, and
    `usage`: {limits, effort, context} as it reported them last."""
    found = {"plans": [], "edits": [], "dirs": []}
    lines, scan = added_lines(path, offset)
    if scan is None:
        return found
    found["scan"] = scan
    cwd, usage = None, {}
    for e in lines:
        p = e.get("payload")
        if not isinstance(p, dict):
            continue
        if e.get("type") == "session_meta":
            cwd = p.get("cwd") or cwd
        elif e.get("type") == "turn_context":
            cwd = p.get("cwd") or cwd
            found["model"], usage["effort"] = p.get("model") or found.get("model"), p.get("effort")
        elif p.get("type") == "token_count":
            limits, info = p.get("rate_limits"), p.get("info")
            if isinstance(limits, dict):
                for w in (limits.get("primary"), limits.get("secondary")):
                    # Told by its length: which of the two a window is reported as is Codex's own business.
                    name = {300: "five_hour", 10080: "seven_day"}.get(w.get("window_minutes")) if isinstance(w, dict) else None
                    if name:
                        usage.setdefault("limits", {})[name] = {"used_percentage": w.get("used_percent"), "resets_at": w.get("resets_at")}
            if isinstance(info, dict) and info.get("model_context_window"):
                last = (info.get("last_token_usage") or {}).get("total_tokens") or 0
                usage["context"] = min(100, 100 * last / info["model_context_window"])
        elif p.get("type") == "task_complete":
            # A turn refused at the plan's limit; the next that is answered clears it.
            usage["refused"] = isinstance(p.get("error"), dict) and p["error"].get("codex_error_info") == "usage_limit_exceeded"
        elif p.get("type") == "item_completed" and isinstance(p.get("item"), dict):
            item = p["item"]
            if item.get("type") == "UserMessage":
                for block in item.get("content") or []:
                    for m in plans_in(str(block.get("text") or "")) if isinstance(block, dict) else []:
                        note(found, "plans", m, cwd)
            elif item.get("type") == "FileChange" and item.get("status") == "completed":
                for name, change in (item.get("changes") or {}).items():
                    if isinstance(change, dict) and change.get("type") != "delete":
                        name = change.get("move_path") or name
                        note(found, "edits", name, cwd)
                        for m in plans_in(name):
                            note(found, "plans", m, cwd)
            elif item.get("type") == "CommandExecution":
                # The shell and its flag come first, the command last. It ran in a folder of its own.
                command, where = (item.get("command") or [""])[-1], item.get("cwd") or cwd
                if note_dirs(found, command) and where:
                    found["dirs"].append(os.path.normpath(where).replace("\\", "/"))
                for m in plans_in(str(command)):
                    note(found, "plans", m, where)
    if usage:
        found["usage"] = usage
    home = codex_home(path)
    goal, name = codex_goal(home, session), codex_name(home, session)
    if goal:
        found["goal"] = goal
    if name:
        found["title"] = name
    return found


def codex_goal(home, session):
    """The goal set with /goal: Codex keeps it in goals_<n>.sqlite, not in the transcript. Its own format, so any
    surprise there means no goal."""
    try:
        import sqlite3
        names = [n for n in os.listdir(home) if re.fullmatch(r"goals_\d+\.sqlite", n)]
        if not names:
            return None
        newest = max(names, key=lambda n: int(re.search(r"\d+", n).group()))
        db = sqlite3.connect("file:%s?mode=ro" % os.path.join(home, newest).replace("\\", "/").replace("?", "%3f").replace("#", "%23"), uri=True, timeout=2)
        try:
            row = db.execute("select objective, status, updated_at_ms from thread_goals where thread_id = ?", (session,)).fetchone()
        finally:
            db.close()
        return {"text": str(row[0])[:GOAL], "met": row[1] == "complete", "at": row[2]} if row else None
    except Exception:
        return None


def codex_name(home, session):
    """The thread's name: the last line about it in session_index.jsonl."""
    name = None
    try:
        with open(os.path.join(home, "session_index.jsonl"), encoding="utf-8") as f:
            for line in f:
                if session in line:
                    name = json.loads(line).get("thread_name") or name
    except (OSError, ValueError, AttributeError):
        pass
    return str(name)[:PROMPT] if name else None


def keep_codex_usage(job, extra):
    """run/herdr-usage/codex.json, in the form of the status.json the status line script keeps for Claude Code."""
    usage = extra.pop("usage", None) or {}
    folder = os.path.join(os.path.expanduser("~"), ".claude", "run", "herdr-usage")
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, "codex.json")

    def change():
        try:
            with open(target, encoding="utf-8") as f:
                old = json.load(f)
        except (OSError, ValueError):
            old = {}
        old = old if isinstance(old, dict) else {}
        limits, sessions = dict(old.get("rate_limits") or {}), dict(old.get("sessions") or {})
        limits.update(usage.get("limits") or {})
        waiting = [w for w in limits.values() if (w.get("resets_at") or 0) > time.time()]
        if usage.get("refused") and waiting:
            # Which limit it was is not said: the one used most.
            max(waiting, key=lambda w: w.get("used_percentage") or 0).update(used_percentage=100, reached=True)
        was = sessions.get(job["session"]) or {}
        sessions[job["session"]] = {"at": job["at"], "model": extra.get("model") or job.get("model") or was.get("model"),
                                    "effort": usage.get("effort") or was.get("effort"), "name": extra.get("title") or was.get("name"),
                                    "cwd": job["cwd"], "project": job["cwd"], "context": usage.get("context", was.get("context")),
                                    "terminal": job.get("terminal")}
        fresh = sorted(((k, v) for k, v in sessions.items() if job["at"] - (v.get("at") or 0) < USAGE_AGE), key=lambda kv: -kv[1]["at"])
        write_json(target, {"at": job["at"] if usage.get("limits") or usage.get("refused") else old.get("at"), "rate_limits": limits,
                            "sessions": dict(fresh[:USAGE_SESSIONS])})
    locked(target, change)


def inherited_of(path):
    """The /rename name a transcript starts with, before its first prompt: one /clear carried over. Read from its head,
    for a session whose transcript was first read past it."""
    try:
        with open(path, "rb") as f:
            head = f.read(256 << 10)
    except OSError:
        return None
    for line in head.splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, dict) and e.get("type") == "user":
            return None
        if isinstance(e, dict) and e.get("type") == "custom-title" and e.get("customTitle"):
            return str(e["customTitle"])[:PROMPT]
    return None


def repo_root(path):
    """The top of the git repository a file or folder is in (where .git is), or None."""
    d = os.path.normpath(path)
    if not os.path.isdir(d):
        d = os.path.dirname(d)
    for _ in range(64):
        if os.path.exists(os.path.join(d, ".git")):
            return d.replace("\\", "/")
        up = os.path.dirname(d)
        if up == d:
            return None
        d = up
    return None


def new_roots(extra, have):
    """The repositories this turn wrote files in or changed with git that the session has not met: at most NEW_ROOTS."""
    seen, out = {h.lower() for h in have}, []
    for p in (extra.get("edits") or []) + (extra.get("dirs") or []):
        r = repo_root(p)
        if r and r.lower() not in seen:
            seen.add(r.lower())
            out.append(r)
    return out[:NEW_ROOTS]


def head_tree(root, since):
    """What a repository met during a turn is compared with: the tree of its last commit before the turn began (`since`,
    ms), so that a commit made in the turn shows; none: the empty tree."""
    r = git(["log", "-1", "--format=%T", "--before=@%d" % (since // 1000), "HEAD"], root)
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else EMPTY_TREE


def first_tree(root, after, since, edits):
    """head_tree with what was already uncommitted when the turn began: files last written before it that the agent's
    tools did not write. A file git wrote again in the turn (stash and pop) has a new time and still shows."""
    base = head_tree(root, since)
    head = git(["rev-parse", "HEAD^{tree}"], root)
    wrote = {p.lower() for p in edits}
    old = []
    for p in changed_paths(root, head.stdout.strip() if head.returncode == 0 else EMPTY_TREE, after):
        full = root + "/" + p
        try:
            if full.lower() not in wrote and os.lstat(full).st_mtime * 1000 < since:
                old.append(p)
        except OSError:
            pass  # deleted: when is not known
    if not old:
        return base
    fd, tmp = tempfile.mkstemp(prefix="herdr-turn-", suffix=".index")
    os.close(fd)
    os.remove(tmp)
    env = dict(os.environ, GIT_INDEX_FILE=tmp)
    try:
        listed = git(["ls-tree", "-r", "-z", after], root)
        keep = set(old)
        entries = [e for e in listed.stdout.split("\0") if e.partition("\t")[2] in keep]
        if git(["read-tree", base], root, env).returncode != 0:
            return base
        if git(["update-index", "-z", "--index-info"], root, env, "".join(e + "\0" for e in entries)).returncode != 0:
            return base
        tree = git(["write-tree"], root, env)
        return tree.stdout.strip() if tree.returncode == 0 and tree.stdout.strip() else base
    finally:
        for path in (tmp, tmp + ".lock"):
            try:
                os.remove(path)
            except OSError:
                pass


def read_index(folder):
    try:
        with open(os.path.join(folder, REPOS), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def keep_index(folder, session, roots, now, scan, early=None):
    """session-repos.json: session -> {roots, at, scan, early}: its repositories (the agent's folder's first), how far its
    transcript was read, and what that told while no repository was there to keep it. The REPOS_KEPT used last."""
    data = read_index(folder)
    e = data.get(session) if isinstance(data.get(session), dict) else {}
    have = e.get("roots") or []
    e["roots"] = have + [r for r in roots if r not in have]
    e["at"] = now
    if scan is not None:
        e["scan"] = scan
        e.pop("early", None)  # in the repository's record now
    if early:
        e["early"] = early
    data[session] = e
    write_json(os.path.join(folder, REPOS), dict(sorted(data.items(), key=lambda kv: kv[1].get("at", 0) if isinstance(kv[1], dict) else 0)[-REPOS_KEPT:]))


def merged(old, new, keep):
    """old then new, each path once at its last place, the last `keep`."""
    out = []
    for p in (old or []) + new:
        if p in out:
            out.remove(p)
        out.append(p)
    return out[-keep:]


def described(tasks):
    """All tasks of the turn's end, finished ones too, each as {type, what, status}."""
    out = []
    for t in tasks if isinstance(tasks, list) else []:
        if isinstance(t, dict):
            what = t.get("description") or t.get("command") or t.get("agent_type") or ""
            out.append({"type": str(t.get("type") or "task"), "what": str(what)[:120], "status": str(t.get("status") or "")})
    return out[:TASKS]


def changed_paths(root, before, after):
    """The paths that differ between two trees; [] when there are none or git cannot tell."""
    if before == after:
        return []
    r = git(["diff-tree", "-r", "--name-only", "-z", "--no-renames", before, after], root)
    return [p for p in r.stdout.split("\0") if p] if r.returncode == 0 else []


def sessions_file(folder, entry, root):
    """(path, sessions) of the repository's sessions file."""
    name = entry.get("file") or hashlib.sha1(root.lower().encode()).hexdigest()[:16] + ".json"
    target = os.path.join(folder, "sessions", name)
    try:
        with open(target, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    return target, data.get("sessions") if isinstance(data, dict) and isinstance(data.get("sessions"), dict) else {}


def write_sessions(target, entry, root, sessions):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    write_json(target, {"root": root, "sessions": dict(sorted(sessions.items(), key=lambda kv: kv[1].get("at", 0))[-SESSIONS:])})
    entry["file"] = os.path.basename(target)


def begin_session(folder, entry, root, session, tree, now, agent):
    """A session that has just started (/clear, a new claude): kept with no turns yet, so Review shows it at once."""
    target, sessions = sessions_file(folder, entry, root)
    if isinstance(sessions.get(session), dict):
        return
    sessions[session] = {"start": tree, "end": tree, "first": now, "at": now, "terminal": os.environ.get("HC_TERMINAL_ID"),
                         "agent": agent, "turns": [], "paths": []}
    write_sessions(target, entry, root, sessions)


def keep_session(folder, entry, root, session, begun, tree, now, extra=None, agent="claude"):
    """Adds the turn to its session in the repository's sessions file; the SESSIONS used last are kept."""
    target, sessions = sessions_file(folder, entry, root)
    s = sessions.get(session) if isinstance(sessions.get(session), dict) else {"start": begun["before"], "first": begun["at"]}
    paths = changed_paths(root, begun["before"], tree)
    turn = {"from": begun["at"], "at": now, "before": begun["before"], "after": tree, "prompt": begun.get("prompt", ""), "files": len(paths)}
    if begun.get("approx"):
        turn["approx"] = True
    s["turns"] = (s.get("turns") or [])[-(TURNS - 1):] + [turn]
    every = set(s.get("paths") or []) | set(paths)
    # More paths than are kept: Review then shows all the session changed, not only its turns' files.
    s["cut"] = bool(s.get("cut")) or len(every) > PATHS
    s["paths"] = sorted(every)[:PATHS]
    s["end"], s["at"], s["terminal"] = tree, now, os.environ.get("HC_TERMINAL_ID")
    s["agent"] = agent
    # What the transcript and the Stop event told: lists grow, the rest is the latest.
    for key, value in (extra or {}).items():
        if key == "dirs":
            continue
        if key in ("plans", "edits"):
            s[key] = merged(s.get(key), value, PLANS if key == "plans" else EDITS)
        else:
            s[key] = value
    sessions[session] = s
    write_sessions(target, entry, root, sessions)


def prune_sessions(folder, keep):
    """Session files of repositories no longer in turns.json go."""
    try:
        for f in os.listdir(os.path.join(folder, "sessions")):
            if f.endswith(".json") and f not in keep:
                os.remove(os.path.join(folder, "sessions", f))
    except OSError:
        pass


def record(target, root, tree, event, session, now, prompt="", extra=None, first=None, agent="claude"):
    try:
        with open(target, encoding="utf-8") as f:
            turns = json.load(f)
    except (OSError, ValueError):
        turns = {}
    if not isinstance(turns, dict):
        turns = {}
    entry = turns.get(root) if isinstance(turns.get(root), dict) else {}
    started = entry.setdefault("open", {})
    if event == "SessionStart":
        try:
            begin_session(os.path.dirname(target), entry, root, session, tree, now, agent)
        except (OSError, ValueError):
            pass
    elif event == "UserPromptSubmit":
        # A snapshot that finishes after the turn's end was recorded belongs to no turn.
        if (entry.get("last") or {}).get("session") == session and entry["last"].get("at", 0) > now:
            return
        started[session] = {"before": tree, "at": now, "prompt": prompt}
    else:
        # `first`: a repository met during this turn, with no snapshot from its start.
        begun = started.get(session) or first
        if not begun or begun.get("at", 0) > now:
            return
        started.pop(session, None)
        entry["last"] = {"before": begun["before"], "after": tree, "from": begun["at"], "at": now, "session": session,
                         "terminal": os.environ.get("HC_TERMINAL_ID"), "agent": agent}
        try:
            keep_session(os.path.dirname(target), entry, root, session, begun, tree, now, extra, agent)
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    entry["at"] = max(entry.get("at", 0), now)
    turns[root] = entry
    # The repositories used last; a turn that never ended is forgotten after a day.
    for e in turns.values():
        if isinstance(e, dict):
            e["open"] = {s: o for s, o in (e.get("open") or {}).items() if now - o.get("at", 0) < 86400000}
    kept = sorted(turns.items(), key=lambda kv: kv[1].get("at", 0) if isinstance(kv[1], dict) else 0)[-KEEP:]
    write_json(target, dict(kept))
    if event != "UserPromptSubmit":
        prune_sessions(os.path.dirname(target), {e.get("file") for _, e in kept if isinstance(e, dict)})


FINISHED = {"completed", "complete", "done", "failed", "error", "killed", "stopped", "cancelled", "canceled", "exited"}


def running(tasks):
    """The tasks still running, each as {type, what}: at most 20, their text cut to 120 characters."""
    out = []
    for t in tasks if isinstance(tasks, list) else []:
        if not isinstance(t, dict) or str(t.get("status", "")).lower() in FINISHED:
            continue
        what = t.get("description") or t.get("command") or t.get("agent_type") or ""
        out.append({"type": str(t.get("type") or "task"), "what": str(what)[:120]})
    return out[:20]


def keep_background(folder, job):
    """background.json: terminal -> {at, session, tasks}, written at each turn's end; old terminals are dropped."""
    target = os.path.join(folder, "background.json")

    def change():
        try:
            with open(target, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            data = {}
        data[job["terminal"]] = {"at": job["at"], "session": job["session"], "tasks": job["tasks"]}
        data = dict(sorted(data.items(), key=lambda kv: kv[1].get("at", 0))[-KEEP:])
        tmp = target + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(tmp, target)
    locked(target, change)


def snap(job):
    """The detached part: what is left running, the snapshots of the session's repositories, then the records."""
    folder = os.path.join(os.path.expanduser("~"), ".claude", "run", "herdr-recent")
    os.makedirs(folder, exist_ok=True)
    if job.get("terminal") and "tasks" in job:
        keep_background(folder, job)
    index = read_index(folder)
    known = (index.get(job["session"]) or {}).get("roots") or []
    found = snapshot(job["cwd"], folder)
    extra = session_extra(folder, found[0] if found else None, job, index) if job["event"] == "Stop" else None
    if extra is not None and job["agent"] == "codex":
        keep_codex_usage(job, extra)
    trees = dict([found]) if found else {}
    # The session's other repositories: those met before, and at a turn's end those it wrote in or committed in.
    asked = [r for r in known if r not in trees] + (new_roots(extra, known + list(trees)) if extra else [])
    new = set()
    for r in asked:
        got = snapshot(r, folder)
        if got and got[0] not in trees:
            trees[got[0]] = got[1]
            if r not in known:
                new.add(got[0])
    target = os.path.join(folder, "turns.json")
    # The agent changed into this repository during the turn: no prompt opened one here.
    if found and job["event"] == "Stop" and found[0] not in known and not open_turn(target, found[0], job["session"]):
        new.add(found[0])
    # The turn under way in the agent's folder: when it began and its prompt, for the repositories met during it.
    started = open_turn(target, found[0], job["session"]) if found and new and job["event"] == "Stop" else {}
    firsts = {}
    for r in new if job["event"] == "Stop" else ():
        try:
            firsts[r] = first_tree(r, trees[r], started.get("at", job["at"]), (extra or {}).get("edits") or [])
        except subprocess.SubprocessError:
            del trees[r]  # git was too slow there: the other repositories keep their turn
    if not trees:
        # Else the whole transcript would be read again at every turn's end.
        if extra and "scan" in extra:
            early = {k: extra[k] for k in EARLY if extra.get(k)}
            locked(target, lambda: keep_index(folder, job["session"], [], job["at"], extra["scan"], early))
        return

    def change():
        for root, tree in trees.items():
            first = None
            if root in firsts:
                first = {"before": firsts[root], "at": started.get("at", job["at"]), "prompt": started.get("prompt", ""), "approx": True}
            record(target, root, tree, job["event"], job["session"], job["at"], job.get("prompt", ""), extra, first, job["agent"])
        keep_index(folder, job["session"], list(trees), job["at"], (extra or {}).get("scan"))
    locked(target, change)


def open_turn(target, root, session):
    """The turn under way in a repository: {before, at, prompt}, or {}."""
    try:
        with open(target, encoding="utf-8") as f:
            return ((json.load(f).get(root) or {}).get("open") or {}).get(session) or {}
    except (OSError, ValueError, AttributeError):
        return {}


def session_extra(folder, root, job, index):
    """At a turn's end, before the lock: what the transcript added since the session's last read, and the tasks."""
    extra = {}
    if "background" in job:
        extra["background"] = {"at": job["at"], "tasks": job["background"]}
    path = job.get("transcript")
    if not path:
        return extra
    # How far it was read: kept with the session's repositories; up to 1.9.0 in the session's record.
    offset = (index.get(job["session"]) or {}).get("scan")
    if offset is None:
        offset = 0
        try:
            with open(os.path.join(folder, "turns.json"), encoding="utf-8") as f:
                name = (json.load(f).get(root) or {}).get("file") if root else None
            if name:
                with open(os.path.join(folder, "sessions", name), encoding="utf-8") as f:
                    offset = ((json.load(f).get("sessions") or {}).get(job["session"]) or {}).get("scan", 0)
        except (OSError, ValueError, AttributeError):
            offset = 0
    try:
        codex = job["agent"] == "codex"
        extra.update(read_codex(path, offset, job["session"]) if codex else read_transcript(path, offset))
        extra["transcript"] = path.replace("\\", "/")
        if not codex and offset > 0 and "inherited" not in extra:
            taken = inherited_of(path)
            if taken:
                extra["inherited"] = taken
        # What earlier turns told while the session was in no repository.
        early = (index.get(job["session"]) or {}).get("early")
        for key, value in early.items() if isinstance(early, dict) else ():
            if key in EARLY and EARLY[key]:
                extra[key] = merged(value, extra.get(key) or [], EARLY[key])
            else:
                extra.setdefault(key, value)
    except (OSError, ValueError):
        pass
    return extra


def of_codex(event):
    """Whether Codex sent this event: its transcripts are named rollout-…; without one, its turns have an id."""
    path = event.get("transcript_path")
    return os.path.basename(str(path).replace("\\", "/")).startswith("rollout-") if path else "turn_id" in event


def main():
    # A review Review started (reviewer.py) is no agent's work.
    if os.environ.get("HERDR_IDE_KIT_REVIEWER"):
        return
    if len(sys.argv) > 2 and sys.argv[1] == "--snap":
        snap(json.loads(sys.argv[2]))
        return
    try:
        # As UTF-8, what both agents write: sys.stdin would read it in the code page of Windows.
        event = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except ValueError:
        return
    name = event.get("hook_event_name")
    if name not in ("UserPromptSubmit", "Stop", "SessionStart"):
        return
    # A resumed or compacted session is the one already kept.
    if name == "SessionStart" and event.get("source") not in ("startup", "clear", "fork"):
        return
    job = {"event": name, "cwd": event.get("cwd") or os.getcwd(), "session": event.get("session_id") or "?", "at": int(time.time() * 1000),
           "terminal": os.environ.get("HC_TERMINAL_ID"), "agent": "codex" if of_codex(event) else "claude", "model": event.get("model")}
    if name == "UserPromptSubmit":
        job["prompt"] = " ".join(str(event.get("prompt") or "").split())[:PROMPT]
    if name == "Stop" and "background_tasks" in event:
        job["tasks"] = running(event.get("background_tasks"))
        job["background"] = described(event.get("background_tasks"))
    if name == "Stop" and event.get("transcript_path"):
        job["transcript"] = event["transcript_path"]
    # Detached: the agent does not wait for it, and it outlives this process.
    flags = (0x00000200 | 0x08000000) if os.name == "nt" else 0  # CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    subprocess.Popen([sys.executable, "-I", os.path.abspath(__file__), "--snap", json.dumps(job)], stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True, creationflags=flags,
                     start_new_session=os.name != "nt")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
