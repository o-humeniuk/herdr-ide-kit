"""The turn hook's snapshot: the tree it saves is the one git makes of the work tree from nothing."""
import importlib.util
import os
import unittest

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


if __name__ == "__main__":
    unittest.main()
