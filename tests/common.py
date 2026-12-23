"""What the tests share: a scratch folder that goes away, git with a made-up author, and the hooks run as an agent runs them."""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.dont_write_bytecode = True  # pull.py refuses a hooks/ folder with a __pycache__ in it


def remove(folder):
    def writable(func, path, _error):  # git's objects are read-only on Windows
        os.chmod(path, stat.S_IWRITE)
        func(path)
    shutil.rmtree(folder, onerror=writable)


class Scratch(unittest.TestCase):
    def setUp(self):
        self.dir = os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-test-"))
        self.addCleanup(remove, self.dir)
        # A home of its own: nothing here may read or write the person's.
        self.env = dict(os.environ, HOME=self.dir, USERPROFILE=self.dir)
        for name in ("CLAUDE_CONFIG_DIR", "CODEX_HOME", "HERDR_APP_HOME", "HC_TERMINAL_ID"):
            self.env.pop(name, None)

    def path(self, *parts):
        return os.path.join(self.dir, *parts)

    def write(self, path, text):
        path = self.path(path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        return path

    def json(self, *parts):
        with open(self.path(*parts), encoding="utf-8") as f:
            return json.load(f)

    def git(self, *args, cwd=None, env=None):
        r = subprocess.run(["git", "-c", "user.name=x", "-c", "user.email=x@x.invalid", *args], cwd=cwd or self.dir,
                           capture_output=True, text=True, encoding="utf-8", env=env or self.env)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.strip()

    def hook(self, name, event):
        r = subprocess.run([sys.executable, "-I", os.path.join(ROOT, "hooks", name)], input=json.dumps(event).encode(),
                           env=self.env, capture_output=True)
        self.assertEqual((r.returncode, r.stderr), (0, b""))
        return r.stdout
