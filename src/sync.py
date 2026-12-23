#!/usr/bin/env python3
"""Keeps the copies of shared files in the kit's mods in step.

  python src/sync.py [--mods DIR] [--check]

--mods is the folder that holds the mods: the repository's mods/ by default, or Herdr's own mods folder, where they
are developed (src/pull.py passes that one).

A mod cannot import from another mod, so shared code lives in one mod and is copied to the others:
  md-view/open.js      -> every other mod of the kit
  md-view/style.js     -> every other mod of the kit (the look: colours, fonts, cards, pills)
  md-view/repo.js      -> the mods that ask git (one answer for all of them)
  review/diff.js       -> md-view (the viewer's Diff button draws the same diff)
  review/notes.js      -> md-view (the viewer adds review notes), agents-overview (counts them)
  md-view/frames.js, md-view/goto.js -> stack-frame (a stack frame from a terminal's selection)
  file-find/main.js    -> text-find, recent-files (the same dialog; each one's mode.js says which it is)
  file-find/types.js   -> text-find, recent-files
text-find and recent-files are made here when missing. --check changes nothing and fails when a copy differs.
"""
import argparse
import json
import os
import shutil
import sys

COPIES = [
    ("file-find/core.js", ["md-view", "text-find", "recent-files", "claude-files"]),
    ("md-view/style.js", ["claude-files", "file-find", "text-find", "recent-files", "claude-usage", "review", "agents-overview", "history", "send-output", "stack-frame"]),
    ("md-view/open.js", ["claude-files", "file-find", "text-find", "recent-files", "review", "stack-frame", "send-output", "agents-overview", "history"]),
    ("md-view/repo.js", ["claude-files", "file-find", "text-find", "recent-files", "review", "stack-frame", "agents-overview", "history"]),
    ("md-view/frames.js", ["stack-frame"]),
    ("md-view/goto.js", ["stack-frame"]),
    ("review/diff.js", ["md-view"]),
    ("review/notes.js", ["md-view", "agents-overview"]),
    ("file-find/main.js", ["text-find", "recent-files"]),
    ("file-find/types.js", ["text-find", "recent-files"]),
]
# The mods that are only a mode of the find dialog: their own two files.
TWINS = {
    "text-find": {
        "mode": "text",
        "mod": {"place": "none", "title": "Find in files", "overlay": {"kind": "dialog", "width": 1000, "height": 560},
                "palette": [{"title": "Find in files", "command": "mod.open", "args": {"name": "text-find"},
                             "words": "search grep text content find in files"}]},
    },
    "recent-files": {
        "mode": "recent",
        "mod": {"place": "none", "title": "Recent files", "overlay": {"kind": "dialog", "width": 760, "height": 480},
                "palette": [{"title": "Recent files", "command": "mod.open", "args": {"name": "recent-files"},
                             "words": "recent switch last opened files"}]},
    },
}
MODE_JS = ('// Which of the three dialogs this copy of main.js is: "file" (file-find), "text" (text-find) or "recent" '
           '(recent-files).\nexport const MODE = "%s";\n')


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read().replace("\r\n", "\n")
    except OSError:
        return None


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mods", default=os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "mods")))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    mods = args.mods
    beside = os.path.join(os.path.dirname(os.path.abspath(mods)), "herdr-ide-kit-staging")
    wanted = {}
    for name, twin in TWINS.items():
        wanted["%s/mode.js" % name] = MODE_JS % twin["mode"]
        wanted["%s/mod.json" % name] = json.dumps(twin["mod"], indent=2) + "\n"
    for source, targets in COPIES:
        text = read(os.path.join(mods, source))
        if text is None:
            sys.exit("missing %s" % os.path.join(mods, source))
        for target in targets:
            wanted["%s/%s" % (target, os.path.basename(source))] = text
    stale = [rel for rel, text in wanted.items() if read(os.path.join(mods, rel)) != text]
    if args.check:
        if stale:
            sys.exit("out of step (run src/sync.py): %s" % ", ".join(sorted(stale)))
        print("in step: %d copies" % len(wanted))
        return
    for name in TWINS:
        folder = os.path.join(mods, name)
        if os.path.isdir(folder):
            continue
        # A new mod is built beside mods/ and moved in whole: Herdr docks a mod that shows up without its mod.json.
        staging = os.path.join(beside, name)
        shutil.rmtree(staging, ignore_errors=True)
        for rel, text in wanted.items():
            if rel.startswith(name + "/"):
                write(os.path.join(staging, rel[len(name) + 1:]), text)
        os.replace(staging, folder)
        print("made mod %s" % name)
    for rel in stale:
        if read(os.path.join(mods, rel)) != wanted[rel]:
            write(os.path.join(mods, rel), wanted[rel])
            print("updated %s" % rel)
    shutil.rmtree(beside, ignore_errors=True)
    print("in step: %d copies" % len(wanted))


if __name__ == "__main__":
    main()
