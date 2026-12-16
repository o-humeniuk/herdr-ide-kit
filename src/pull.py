#!/usr/bin/env python3
"""Copies the kit's mods and scripts from this machine's live folders into the repository.

  python src/pull.py [--herdr-home DIR] [--claude-home DIR]

The mods are developed in place, in Herdr's mods folder, because Herdr reloads a mod when its file is saved. This
brings that state into mods/ and hooks/, after src/sync.py has put the copies of shared files in step there.
"""
import argparse
import os
import subprocess
import sys

from build import GENERATED, MODS, SCRIPTS, TEXT


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read().replace("\r\n", "\n")


def mirror(source, target, names):
    """Makes target hold exactly these files of source. Returns what changed."""
    changed = []
    os.makedirs(target, exist_ok=True)
    for name in names:
        text = read(os.path.join(source, name))
        path = os.path.join(target, name)
        if not os.path.exists(path) or read(path) != text:
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
            changed.append(name)
    for name in sorted(set(os.listdir(target)) - set(names)):
        os.remove(os.path.join(target, name))
        changed.append(name + " (removed)")
    return changed


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.normpath(os.path.join(here, ".."))
    parser = argparse.ArgumentParser()
    parser.add_argument("--herdr-home", default=os.path.join(os.path.expanduser("~"), ".config", "herdr-app"))
    parser.add_argument("--claude-home", default=os.path.join(os.path.expanduser("~"), ".claude"))
    args = parser.parse_args()

    live = os.path.join(args.herdr_home, "mods")
    synced = subprocess.run([sys.executable, os.path.join(here, "sync.py"), "--mods", live])
    if synced.returncode != 0:
        sys.exit(synced.returncode)
    changed = []
    for mod in MODS:
        names = [n for n in sorted(os.listdir(os.path.join(live, mod))) if n not in GENERATED and n.endswith(TEXT) and ".bak" not in n]
        changed += ["mods/%s/%s" % (mod, n) for n in mirror(os.path.join(live, mod), os.path.join(root, "mods", mod), names)]
    changed += ["hooks/" + n for n in mirror(os.path.join(args.claude_home, "hooks"), os.path.join(root, "hooks"), SCRIPTS)]
    print("\n".join("pulled " + c for c in changed) if changed else "nothing new")


if __name__ == "__main__":
    main()
