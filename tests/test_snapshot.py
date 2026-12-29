"""The turn hook's snapshot: the tree it saves is the one git makes of the work tree from nothing."""
import importlib.util
import json
import os
import subprocess
import unittest
from unittest import mock

from common import ROOT, Scratch


def load():
    spec = importlib.util.spec_from_file_location("herdr_turn", os.path.join(ROOT, "hooks", "herdr-turn.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Snapshot(Scratch):
    def setUp(self):
        super().setUp()
        self.turn, self.runs = load(), []
        git = self.turn.git

        def counted(args, *rest, **more):
            self.runs.append(args[0])
            return git(args, *rest, **more)
        self.turn.git = counted
        self.repo = self.path("r é")
        self.write("r é/a", "1")
        self.git("init", "-q", cwd=self.repo)
        self.git("add", ".", cwd=self.repo)
        self.git("commit", "-qm", "x", cwd=self.repo)

    def same(self, cwd=None):
        """Takes a snapshot in cwd and compares it with a tree made with an empty index."""
        cwd = cwd or self.repo
        self.runs.clear()
        root, tree = self.turn.snapshot(cwd, self.path("kept"))
        env = dict(self.env, GIT_INDEX_FILE=self.path("fresh.index"))
        if os.path.exists(env["GIT_INDEX_FILE"]):
            os.remove(env["GIT_INDEX_FILE"])
        self.git("add", "-A", cwd=root, env=env)
        self.assertEqual(tree, self.git("write-tree", cwd=root, env=env))
        return root, tree

    def test_every_kind_of_change(self):
        self.write("r é/sub/b", "2")
        for name in ("a", "sub/b"):  # git looks again at files as new as its index
            os.utime(os.path.join(self.repo, name), (1.7e9, 1.7e9))
        first = self.same()
        self.assertEqual(self.same(), first)
        self.assertNotIn("write-tree", self.runs, "nothing changed: the tree is known")
        self.assertEqual(self.same(os.path.join(self.repo, "sub")), first, "from a folder below the root")
        self.write("r é/a", "3")
        self.same()
        self.write("r é/a", "4")  # the same size, in the same second
        self.same()
        self.write("r é/a", "1")
        self.assertEqual(self.same(), first, "turned back")
        os.remove(os.path.join(self.repo, "sub", "b"))
        self.same()
        self.write("r é/a", "5")
        self.git("commit", "-qam", "y", cwd=self.repo)
        self.same()

    def test_worktree_and_no_repository(self):
        self.git("worktree", "add", "-q", self.path("wt"), cwd=self.repo)
        self.same(self.path("wt"))
        self.assertIsNone(self.turn.snapshot(self.dir, self.path("kept")))

    def test_leaves_the_real_index_alone(self):
        self.write("r é/new", "n")
        before = self.git("status", "--porcelain", cwd=self.repo)
        self.same()
        self.assertEqual(self.git("status", "--porcelain", cwd=self.repo), before)


class Snap(Scratch):
    """snap(), the detached part, run here with a home of its own."""
    def setUp(self):
        super().setUp()
        patched = mock.patch.dict(os.environ, HOME=self.dir, USERPROFILE=self.dir)
        patched.start()
        self.addCleanup(patched.stop)
        self.turn, self.now = load(), 1000
        os.makedirs(self.path("plain"))
        for name in ("one", "two"):
            self.write(name + "/a", "1")
            self.git("init", "-q", cwd=self.path(name))
            self.git("add", ".", cwd=self.path(name))
            self.git("commit", "-qm", "x", cwd=self.path(name))

    def snap(self, event, cwd, agent="claude", transcript="t.jsonl"):
        self.now += 1000
        self.turn.snap({"event": event, "cwd": self.path(cwd), "session": "s", "at": self.now, "terminal": None, "agent": agent,
                        "transcript": self.path(transcript)})

    def say(self, *events, name="t.jsonl"):
        with open(self.path(name), "a", encoding="utf-8") as f:
            f.writelines(json.dumps(e) + "\n" for e in events)

    def edited(self, path):
        return {"type": "assistant", "cwd": self.path("plain"), "message": {"model": "m", "content": [
            {"type": "tool_use", "name": "Write", "input": {"file_path": path}}]}}

    def index(self):
        return self.json(".claude", "run", "herdr-recent", "session-repos.json")["s"]

    def sessions(self, name):
        root = self.path(name).replace("\\", "/")
        entry = self.json(".claude", "run", "herdr-recent", "turns.json")[root]
        return self.json(".claude", "run", "herdr-recent", "sessions", entry["file"])["sessions"]["s"]

    def test_outside_a_repository_the_transcript_is_read_once(self):
        offsets, read = [], self.turn.added_lines
        self.turn.added_lines = lambda path, offset: offsets.append(offset) or read(path, offset)
        self.say({"type": "user", "message": {"content": "hi"}}, {"type": "custom-title", "customTitle": "Name"},
                 {"attachment": {"type": "goal_status", "condition": "Goal"}}, self.edited("p1"))
        self.snap("Stop", "plain")
        size = os.path.getsize(self.path("t.jsonl"))
        self.say(self.edited("p2"))
        self.snap("Stop", "plain")
        self.assertEqual(offsets, [0, size])
        self.assertEqual(self.index()["roots"], [])
        # Now in a repository: what was told before is in its record, and no longer kept apart.
        self.snap("UserPromptSubmit", "one")
        self.assertIn("early", self.index())
        self.say(self.edited("p3"))
        self.snap("Stop", "one")
        s = self.sessions("one")
        self.assertEqual((s["title"], s["goal"]["text"], s["model"]), ("Name", "Goal", "m"))
        self.assertEqual([os.path.basename(p) for p in s["edits"]], ["p1", "p2", "p3"])
        self.assertNotIn("early", self.index())

    def test_codex_usage_outside_a_repository(self):
        for used in (10, 20):
            self.say({"payload": {"type": "token_count", "rate_limits": {"primary": {"window_minutes": 300, "used_percent": used, "resets_at": 2e9}}}},
                     name="rollout-x.jsonl")
            self.snap("Stop", "plain", "codex", "rollout-x.jsonl")
            self.assertEqual(self.json(".claude", "run", "herdr-usage", "codex.json")["rate_limits"]["five_hour"]["used_percentage"], used)

    def test_a_repository_git_is_too_slow_for_rests(self):
        self.snap("UserPromptSubmit", "one")
        self.say(self.edited(self.path("two", "b")))
        self.write("two/b", "2")
        self.snap("Stop", "one")
        self.assertEqual(len(self.index()["roots"]), 2)
        tried, git, slow = [], self.turn.git, self.path("one").replace("\\", "/")

        def stuck(args, cwd, env=None, given=None):
            if args[0] == "add" and cwd == slow:
                tried.append(cwd)
                self.write(os.path.relpath(env["GIT_INDEX_FILE"] + ".lock", self.dir), "")
                raise subprocess.TimeoutExpired("git", 60)
            return git(args, cwd, env, given)
        self.turn.git = stuck
        kept = self.path(".claude", "run", "herdr-recent", "index")
        for event in ("UserPromptSubmit", "Stop"):
            self.snap(event, "one")
        self.assertEqual(len(tried), 1, "tried once, then left alone")
        self.assertEqual([f for f in os.listdir(kept) if f.endswith(".lock")], [])
        self.assertEqual(len(self.sessions("two")["turns"]), 2, "the other repository goes on")
        marker = os.path.join(kept, next(f for f in os.listdir(kept) if f.endswith(".slow")))
        os.utime(marker, (1.7e9, 1.7e9))
        self.turn.git = git
        self.assertIsNotNone(self.turn.snapshot(self.path("one"), os.path.dirname(kept)))
        self.assertFalse(os.path.exists(marker))

    def test_a_lock_file_of_the_project(self):
        self.git("config", "core.autocrlf", "true", cwd=self.path("one"))
        self.snap("UserPromptSubmit", "one")
        with open(self.path("one", "yarn.lock"), "wb") as f:
            f.write(b"a\nb\n")  # git warns about its line ends, by name
        self.say(self.edited(self.path("one", "yarn.lock")))
        self.snap("Stop", "one")
        self.assertEqual(len(self.sessions("one")["turns"]), 1)

    def test_too_slow_beside_another_snapshot_does_not_rest(self):
        self.snap("UserPromptSubmit", "one")
        kept = self.path(".claude", "run", "herdr-recent", "index")
        lock = os.path.join(kept, next(f for f in os.listdir(kept) if "." not in f) + ".lock")
        with open(lock, "w"):
            pass
        git = self.turn.git

        def slow(args, cwd, env=None, given=None):
            if args[0] == "add" and "herdr-turn-" in env["GIT_INDEX_FILE"]:
                raise subprocess.TimeoutExpired("git", 60)
            return git(args, cwd, env, given)
        self.turn.git = slow
        self.assertIsNone(self.turn.snapshot(self.path("one"), os.path.dirname(kept)))
        os.remove(lock)
        self.assertIsNotNone(self.turn.snapshot(self.path("one"), os.path.dirname(kept)))

    def test_into_a_repository_during_a_turn(self):
        self.say({"type": "user", "message": {"content": "hi"}}, {"type": "custom-title", "customTitle": "Name"}, self.edited("p1"))
        self.snap("Stop", "plain")
        self.snap("UserPromptSubmit", "plain")
        self.write("one/b", "2")
        self.say(self.edited(self.path("one", "b")))
        self.snap("Stop", "one")
        s = self.sessions("one")
        self.assertEqual((s["title"], len(s["turns"])), ("Name", 1))
        self.assertNotIn("early", self.index())

    def test_git_too_slow_for_a_new_repository(self):
        self.snap("UserPromptSubmit", "one")
        self.write("one/c", "2")
        self.write("two/b", "2")
        self.say(self.edited(self.path("two", "b")))
        first = self.turn.first_tree

        def slow(root, *rest):
            if root.endswith("two"):
                raise subprocess.TimeoutExpired("git", 60)
            return first(root, *rest)
        self.turn.first_tree = slow
        self.snap("Stop", "one")
        self.assertEqual(len(self.sessions("one")["turns"]), 1)

    def test_a_real_git_that_is_stopped(self):
        for i in range(300):
            self.write("one/n%d" % i, str(i) * 20000)
        kept = self.path("kept")
        self.turn.GIT_TIMEOUT = 0.15 if os.name == "nt" else 0.02  # git starts slower on Windows
        self.assertIsNone(self.turn.snapshot(self.path("one"), kept))
        self.assertEqual([f.rpartition(".")[2] for f in os.listdir(os.path.join(kept, "index")) if "." in f], ["slow"])


if __name__ == "__main__":
    unittest.main()
