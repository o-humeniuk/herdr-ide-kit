#!/usr/bin/env python3
"""Counts what the kit does in a Herdr window: Git runs and redraws, for docs/design/performance.md.

  python src/scenes.py [--mods DIR] [--keep]

Opens a second Herdr window with a copy of the Herdr home (CLAUDE.md, "Testing without disturbing the user") on a space
made for the test, on a repository made for it, and closes both. --mods lays the mods of a folder (this repository's
mods/) over the copied ones; without it the installed mods are counted. Takes about a minute.
Git runs of Herdr itself are in the counts too: its sidebar asks for ahead and behind of each space (symbolic-ref,
rev-list). The copied mods count their renders, and take the window for the active one: a window behind another one rests.
"""
import argparse
import collections
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

NO_WINDOW = 0x08000000 if os.name == "nt" else 0
LEFT_OUT = shutil.ignore_patterns("herdr-ide-kit-backup", "*.sock", "*.lock", "*.endpoint", "telemetry", "*.old", "update-notes-media")
# Counts by name in the VM all mods share; the Files panel writes them down.
COUNT = "const K = (globalThis.__kitRenders ??= {}); K['%s'] = (K['%s'] ?? 0) + 1;\n"
WRITE = ("    if (!checking()) { let was = null; cx.timer.every(1000, cx => { const now = JSON.stringify(globalThis.__kitRenders ?? {});"
         " if (now !== was) cx.spawn(async () => { try { await __write('%s', now, was); was = now; } catch {} }); }); }\n")


def patch(path, change):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    new = change(text)
    if new == text:
        raise SystemExit("%s is not as this script knows it" % path)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(new)


def awake(text):
    return text.replace("window()?.active === false", "false").replace("window()?.active !== false", "true")


def named(argv):
    """The Git command of a run. What only Herdr's own sidebar asks carries its name."""
    skip, words = False, []
    for word in argv[1:]:
        if skip or word == "-c":
            skip = not skip
        elif words or not word.startswith("-"):
            words.append(word)
    own = "--path-format=absolute" in words or words[:2] == ["symbolic-ref", "-q"] or "--left-right" in words
    return "Herdr's sidebar" if own else words[0] if words else argv[-1]


class Window:
    def __init__(self, folder, mods):
        self.home, self.repo = os.path.join(folder, "home").replace("\\", "/"), os.path.join(folder, "repo").replace("\\", "/")
        self.real = (os.environ.get("HERDR_APP_HOME") or os.path.join(os.path.expanduser("~"), ".config", "herdr-app")).replace("\\", "/")
        self.env = dict(os.environ, HERDR_APP_HOME=self.home, GIT_TRACE2_EVENT=self.home + "/trace.txt")
        self.space = self.process = None
        self.opened = False  # its own space is on screen
        shutil.copytree(self.real, self.home, ignore=LEFT_OUT)
        self.prepare(mods)
        for i in range(300):
            self.write("src/f%d.txt" % i, "line\n" * 20)
        self.write(".gitignore", "target/\n")
        self.write("target/o.txt", "x")
        for args in (["init", "-q"], ["add", "-A"], ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "commit", "-qm", "x"]):
            subprocess.run(["git"] + args, cwd=self.repo, check=True, capture_output=True)

    def write(self, name, text, mode="w"):
        path = os.path.join(self.repo, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, mode) as f:
            f.write(text)

    def prepare(self, mods):
        live = self.home + "/mods/"
        for mod in os.listdir(mods) if mods else []:
            shutil.copytree(os.path.join(mods, mod), live + mod, dirs_exist_ok=True)
        if mods:
            shutil.copy(os.path.join(mods, "claude-usage", "chip.js"), live + "ide-tabs/chip.js")
        for mod in os.listdir(live):
            if mod != "ide-tabs" and os.path.exists(live + mod + "/style.js"):
                patch(live + mod + "/style.js", lambda s: s.replace("function (...args) {\n", "function (...args) {\n" + COUNT % (mod, mod), 1))
        patch(live + "ide-tabs/chip.js", lambda s: re.sub(r"(export function usageChip\([^)]*\) \{\n)", lambda m: m[1] + COUNT % ("tab row", "tab row"), s))
        patch(live + "claude-files/main.js", lambda s: awake(s)
              .replace('from "herdr";', 'from "herdr";\nimport { writeTextFile as __write } from "herdr";', 1)
              .replace("    cx.timer.every(500,", WRITE % (self.home + "/renders.json") + "    cx.timer.every(500,", 1))
        patch(live + "review/main.js", awake)

    def at_home(self):
        """Stops the test when its window shows another space: that is one of the person's, and a test must not act there."""
        shown = self.app("status").get("space")
        if self.opened and shown and shown != self.space:
            raise SystemExit("the test window left its own space: stopped")

    def app(self, *args, real=False):
        if args[0] == "do" and not real:
            self.at_home()
        done = subprocess.run(["herdr-app"] + list(args), env=None if real else self.env, capture_output=True, encoding="utf-8", creationflags=NO_WINDOW)
        try:
            return json.loads(done.stdout)
        except ValueError:
            return {}

    def open(self, folder=None, machine=""):
        made = self.app("do", "space.new", json.dumps({"name": "kit-test", "folder": folder or self.repo, "focus": False, "machine": machine}), real=True)
        self.space = made.get("space")
        if not self.space:
            raise SystemExit("Herdr made no test space: is its window open?")
        path = self.home + "/view.json"
        with open(path, encoding="utf-8") as f:
            view = json.load(f)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(dict(view, active=self.space), f)
        self.process = subprocess.Popen(["herdr-app"], env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for i in range(40):
            time.sleep(.5)
            if self.app("status").get("space") == self.space:
                # On screen also when the person has it closed: a hidden Files panel rests, and nothing is left to test.
                self.app("do", "layout.show", json.dumps({"id": "panel"}))
                self.opened = True
                return
            if i == 10:
                self.app("do", "space.select", json.dumps({"id": self.space}))
        raise SystemExit("the test window did not show the test space")

    def close(self):
        if self.process:
            self.process.terminate()
            self.process.wait(10)
        # The window's own worker holds its .exe, in the folder to delete, for five idle minutes.
        try:
            with open(self.home + "/herdr-kit-core.endpoint", encoding="utf-8") as f:
                end = json.load(f)
            request = urllib.request.Request("http://127.0.0.1:%d/v1" % end["port"], data=b'{"op":"stop","dir":"/"}', headers={"X-Herdr-Kit": end["token"]})
            urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=3).read()
        except (OSError, ValueError, KeyError):
            pass
        # The space is in the person's own window too: it must not stay there.
        for _ in range(5):
            if not self.space:
                return
            self.app("do", "space.close", json.dumps({"id": self.space, "confirmed": True}), real=True)
            time.sleep(.5)
            open_now = self.app("ls", real=True).get("spaces")
            if open_now is not None and all(s.get("id") != self.space for s in open_now):
                self.space = None
        if self.space:
            print("the test space %s is still open: close kit-test in Herdr" % self.space, file=sys.stderr)

    def counts(self):
        runs, renders = collections.Counter(), {}
        try:
            with open(self.home + "/trace.txt", encoding="utf-8", errors="replace") as f:
                for line in f:
                    if '"event":"start"' in line:
                        e = json.loads(line)
                        if "/" not in e["sid"]:  # not Git's own children
                            runs[named(e["argv"])] += 1
            with open(self.home + "/renders.json", encoding="utf-8") as f:
                renders = json.load(f)
        except (OSError, ValueError):
            pass
        return runs, collections.Counter(renders)

    def scene(self, name, seconds, work=None):
        runs, renders = self.counts()
        end, i = time.time() + seconds, 0
        while time.time() < end:
            if work:
                work(i)
                i += 1
            time.sleep(.1)
        time.sleep(3 if work else 1.2)  # what the last change started, and the counts' own second
        now = self.counts()
        runs, renders = now[0] - runs, now[1] - renders
        print("%-26s %3d s   git %4d %-52s renders %4d %s" % (name, seconds, sum(runs.values()), dict(runs), sum(renders.values()), dict(renders)), flush=True)


def remove(folder):
    """Git's object files are read-only, which stops a delete on Windows."""
    def again(call, path, _error):
        try:
            os.chmod(path, 0o700)
            call(path)
        except OSError:
            pass
    shutil.rmtree(folder, onerror=again)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mods", help="a folder of mods to lay over the installed ones")
    parser.add_argument("--keep", action="store_true", help="leave the test's folder for a look")
    args = parser.parse_args()
    folder = tempfile.mkdtemp(prefix="herdr-kit-scenes-")
    window = None
    try:
        window = Window(folder, args.mods)
        window.open()
        time.sleep(5)
        window.scene("idle, Files", 5)
        window.scene("edits every 100 ms", 10, lambda i: window.write("src/f%d.txt" % (i % 5), "x\n", "a"))
        window.scene("writes in an ignored folder", 10, lambda i: window.write("target/o%d.txt" % (i % 50), "x"))
        window.app("do", "tab.new", json.dumps({"mod": "review", "name": "Review", "space": window.space, "props": {"space": window.space}}))
        window.scene("Review opens", 4)
        window.scene("idle, Files and Review", 35)
        print("errors:", window.app("status").get("errors"))
    finally:
        if window:
            window.close()
        if args.keep:
            print(folder)
        else:
            time.sleep(1)
            remove(folder)


if __name__ == "__main__":
    main()
