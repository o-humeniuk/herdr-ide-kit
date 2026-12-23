#!/usr/bin/env python3
"""Times the kit's hooks, Git and the worker, for docs/design/performance.md.

  python src/bench.py [--json FILE] [--worker EXE] [--quick]
  python src/bench.py --trace FILE        count the Git runs of a GIT_TRACE2_EVENT file, by command

Everything runs in a temporary folder with a home of its own: the real home and real repositories are not touched.
One thing at a time: timings taken side by side would disturb each other.
"""
import argparse
import collections
import http.client
import json
import os
import random
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
HOOKS = os.path.join(HERE, "..", "hooks")
WORKER = os.path.join(HERE, "..", "core", "target", "release", "herdr-kit-core.exe" if os.name == "nt" else "herdr-kit-core")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0
GIT = ["git", "--no-optional-locks", "-c", "core.fsmonitor=false"]
STATUS = GIT + ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]


def trace(path):
    """The Git commands of a trace, most run first. Git's own children are left out: a mod did not ask for them."""
    runs = collections.Counter()
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if e.get("event") == "cmd_name" and "/" not in str(e.get("sid")):
                runs[e.get("name")] += 1
    for name, n in runs.most_common():
        print("%6d  git %s" % (n, name))
    print("%6d  in all" % sum(runs.values()))


class Bench:
    def __init__(self, folder, quick):
        self.folder, self.quick, self.results = folder, quick, {}
        home = os.path.join(folder, "home")
        os.makedirs(home)
        with open(os.path.join(home, "gitconfig"), "w") as f:
            f.write("[user]\n name = bench\n email = bench@example.invalid\n[core]\n autocrlf = false\n")
        self.env = dict(os.environ, HOME=home, USERPROFILE=home, GIT_CONFIG_GLOBAL=os.path.join(home, "gitconfig"))
        for name in ("CLAUDE_CONFIG_DIR", "HERDR_IDE_KIT_REVIEWER", "GIT_TRACE2_EVENT"):
            self.env.pop(name, None)

    def keep(self, name, samples):
        self.results[name] = round(statistics.median(samples), 1)
        print("%-52s %8.1f ms   (%.1f to %.1f)" % (name, self.results[name], min(samples), max(samples)), flush=True)

    def run(self, name, command, times=15, given=None, cwd=None):
        samples = []
        for _ in range(5 if self.quick else times):
            start = time.perf_counter()
            done = subprocess.run(command, input=given, cwd=cwd, env=self.env, capture_output=True, creationflags=NO_WINDOW)
            samples.append(1000 * (time.perf_counter() - start))
            if done.returncode != 0 and "grep" not in command:  # git grep that finds nothing ends with 1
                print("%-52s fails here (exit %d)" % (name, done.returncode), flush=True)
                return
        self.keep(name, samples)

    def repository(self, name, count):
        root, rnd = os.path.join(self.folder, name), random.Random(1)
        for i in range(count):
            path = os.path.join(root, "m%02d" % (i % 40), "p%02d" % (i // 40 % 25), "F%05d.java" % i)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as f:
                f.write("class F%d {\n%s}\n" % (i, "".join("  int f%d = %d;\n" % (j, rnd.randrange(10 ** 6)) for j in range(20))))
        for args in (["init", "-q"], ["add", "-A"], ["commit", "-qm", "x"]):
            subprocess.run(["git"] + args, cwd=root, env=self.env, check=True, capture_output=True)
        return root

    def hooks(self, root, worker):
        python = [sys.executable, "-I"]
        edit = json.dumps({"hook_event_name": "PostToolUse", "tool_name": "Edit", "tool_input": {"file_path": root + "/a.java"}, "cwd": root}).encode()
        line = json.dumps({"session_id": "s", "model": {"id": "m"}, "cwd": root, "rate_limits": {"five_hour": {"used_percentage": 3, "resets_at": 2e9}}}).encode()
        script = lambda name: os.path.normpath(os.path.join(HOOKS, name)).replace("\\", "/")
        self.run("python start", python + ["-c", "pass"])
        self.run("edit hook, python", python + [script("herdr-recent-file.py")], given=edit)
        self.run("status line, python", python + [script("herdr-usage-statusline.py")], given=line)
        bash = shutil.which("bash", path=os.pathsep.join([r"C:\Program Files\Git\bin", os.environ["PATH"]]) if os.name == "nt" else None)
        if bash:
            self.run("edit hook, python through the shell", [bash, "-c", '"%s" -I "%s"' % (sys.executable.replace("\\", "/"), script("herdr-recent-file.py"))], given=edit)
        if worker:
            self.run("edit hook, native", [worker, "hook"], given=edit)
            self.run("status line, native", [worker, "statusline"], given=line)
        job = lambda event: json.dumps({"event": event, "cwd": root, "session": "s", "at": int(time.time() * 1000), "terminal": "t", "agent": "claude", "prompt": "x"})
        self.run("snapshot of a turn", python + [script("herdr-turn.py"), "--snap", job("UserPromptSubmit")], 5)
        prompt = json.dumps({"hook_event_name": "UserPromptSubmit", "session_id": "s", "prompt": "x", "cwd": root}).encode()
        self.run("turn hook, python, what the agent waits for", python + [script("herdr-turn.py")], 5, given=prompt)
        time.sleep(2)  # its detached snapshots end before the next timing
        if worker:
            self.run("turn hook, native, what the agent waits for", [worker, "hook"], 5, given=prompt)
            time.sleep(2)

    def git(self, label, root):
        self.run(label + ": rev-parse", GIT + ["rev-parse", "--show-toplevel"], cwd=root)
        self.run(label + ": status", STATUS, 8, cwd=root)
        self.run(label + ": grep, index", GIT + ["grep", "-n", "-F", "--cached", "-e", "f19 = 999"], 5, cwd=root)

    def worker(self, exe, repositories):
        # A copy: a worker that runs from its own folder writes its endpoint there.
        copy = os.path.join(self.folder, os.path.basename(exe))
        shutil.copy2(exe, copy)
        process = subprocess.Popen([copy, "serve"], stdout=subprocess.PIPE, env=self.env, creationflags=NO_WINDOW)
        end = json.loads(process.stdout.readline())

        def ask(**request):
            c = http.client.HTTPConnection("127.0.0.1", end["port"], timeout=30)
            c.request("POST", "/v1", json.dumps(request), {"X-Herdr-Kit": end["token"]})
            answer = c.getresponse().read()
            c.close()
            return answer

        def many(name, times=15, **request):
            samples = []
            for _ in range(times):
                start = time.perf_counter()
                ask(**request)
                samples.append(1000 * (time.perf_counter() - start))
            self.keep("worker, " + name, samples)
        try:
            for label, root in repositories:
                many(label + ": list", op="list", dir=root)
                many(label + ": status, fresh", 8, op="status", dir=root, fresh=True)
                ask(op="status", dir=root)
                many(label + ": status, kept", op="status", dir=root)
        finally:
            ask(op="stop")
            try:
                process.wait(5)
            except subprocess.TimeoutExpired:
                process.kill()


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
    parser.add_argument("--json")
    parser.add_argument("--worker", default=WORKER if os.path.isfile(WORKER) else None)
    parser.add_argument("--quick", action="store_true", help="fewer runs of each")
    parser.add_argument("--trace")
    args = parser.parse_args()
    if args.trace:
        return trace(args.trace)
    folder = tempfile.mkdtemp(prefix="herdr-kit-bench-")
    try:
        bench = Bench(folder, args.quick)
        repositories = [("small", bench.repository("small", 300)), ("large", bench.repository("large", 10000))]
        bench.hooks(repositories[0][1], args.worker)
        for label, root in repositories:
            bench.git(label, root)
        if args.worker:
            bench.worker(args.worker, repositories)
        if args.json:
            with open(args.json, "w", encoding="utf-8") as f:
                json.dump(bench.results, f, indent=2)
    finally:
        remove(folder)


if __name__ == "__main__":
    main()
