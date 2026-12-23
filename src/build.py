#!/usr/bin/env python3
"""Builds dist/herdr-ide-kit.py: src/kit.py with the files to install appended as "#KIT " lines.

  python src/build.py --version X.Y.Z [--out DIR]

The mods and the scripts are taken from the repository's mods/ and hooks/. src/pull.py brings them there from the
live folders they are developed in. Also writes dist/manifest.json and dist/INSTALL-PROMPT.txt. With --out only the
installer is written, into that folder: a build to try, which leaves dist/ alone.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys

import prompt

MODS = ["md-view", "claude-files", "file-find", "text-find", "recent-files", "claude-usage", "review", "stack-frame", "send-output", "agents-overview", "history"]
SCRIPTS = ["herdr-recent-file.py", "herdr-usage-statusline.py", "herdr-turn.py"]
# Herdr writes these into a mod's folder itself.
GENERATED = {"gpui-kit.d.ts", "jsconfig.json"}
TEXT = (".js", ".json", ".svg", ".md", ".py")
# A kit that carries someone's own paths is not shareable.
PRIVATE = re.compile(r"C:[\\/]+Users[\\/]|/Users/[a-z]|/home/[a-z]", re.I)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True)
    parser.add_argument("--out")
    args = parser.parse_args()
    root = os.path.normpath(os.path.join(here, ".."))

    # The copies of shared files must agree before they are packed.
    check = subprocess.run([sys.executable, os.path.join(here, "sync.py"), "--mods", os.path.join(root, "mods"), "--check"])
    if check.returncode != 0:
        sys.exit(check.returncode)
    files = {}
    for mod in MODS:
        folder = os.path.join(root, "mods", mod)
        for name in sorted(os.listdir(folder)):
            if name in GENERATED or not name.endswith(TEXT) or ".bak" in name:
                continue
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                files["mods/%s/%s" % (mod, name)] = f.read().replace("\r\n", "\n")
    for name in SCRIPTS:
        with open(os.path.join(root, "hooks", name), encoding="utf-8") as f:
            files["hooks/%s" % name] = f.read().replace("\r\n", "\n")

    for path, text in files.items():
        found = PRIVATE.search(text)
        if found:
            sys.exit("%s carries a personal path (%s...): not built." % (path, text[found.start():found.start() + 30]))

    with open(os.path.join(here, "kit.py"), encoding="utf-8") as f:
        script = f.read().replace("@VERSION@", args.version)
    # The worker's .exe is not carried: --worker downloads this build of it and checks the sha256.
    with open(os.path.join(here, "worker.json"), encoding="utf-8") as f:
        worker = json.load(f)
    if not re.fullmatch(r"[0-9a-f]{64}", worker["sha256"]) or "/worker-v%s/" % worker["version"] not in worker["url"]:
        sys.exit("src/worker.json does not name a build of the worker: not built.")
    script = script.replace("@WORKER@", json.dumps(worker))
    # A file that repeats another (the copies of shared code) is carried once.
    first, packed = {}, {}
    for path in sorted(files):
        packed[path] = {"same": first[files[path]]} if files[path] in first else files[path]
        first.setdefault(files[path], path)
    data = json.dumps(packed, ensure_ascii=True, sort_keys=True)
    lines = ["#KIT " + data[i:i + 1000] for i in range(0, len(data), 1000)]
    out = script.rstrip("\n") + "\n\n\n# The files this installer writes, as JSON cut into lines. Do not edit.\n" + "\n".join(lines) + "\n"
    target = os.path.join(args.out or os.path.join(here, "..", "dist"), "herdr-ide-kit.py")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)
    if args.out:
        print("built %s: %d files" % (os.path.normpath(target), len(files)))
        return
    digest = hashlib.sha256(out.encode("utf-8")).hexdigest()
    with open(os.path.join(os.path.dirname(target), "manifest.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump({"version": args.version, "sha256": digest, "bytes": len(out.encode("utf-8")),
                   "files": {p: len(t) for p, t in files.items()}}, f, indent=2)
        f.write("\n")
    print("built %s: %d files, %d bytes, sha256 %s" % (os.path.normpath(target), len(files), len(out.encode("utf-8")), digest))
    with open(os.path.join(os.path.dirname(target), "INSTALL-PROMPT.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(prompt.fill(root, "github"))


if __name__ == "__main__":
    main()
