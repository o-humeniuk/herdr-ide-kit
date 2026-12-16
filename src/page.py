#!/usr/bin/env python3
"""Writes a share page into page/: index.html, the screenshots, and the installer as herdr-ide-kit.py.txt.

  python src/page.py

Run after build.py. The page is one self-contained folder for a place that serves static files and lets a reader
download from it, such as a Claude artifact. Its prompt names the page it is published at, read from artifact.json
({"slug": ..., "url": ...}, not in the repository); until that exists the prompt says so in place of the link.
"""
import json
import os
import shutil

import prompt


def main():
    root = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
    with open(os.path.join(root, "dist", "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    with open(os.path.join(root, "src", "page.template.html"), encoding="utf-8") as f:
        page = f.read()
    page = (page.replace("@PROMPT_JSON@", json.dumps(prompt.fill(root, "artifact")).replace("<", "\\u003c"))
            .replace("@REPO@", prompt.REPO).replace("@REPO_NAME@", prompt.REPO.split("://")[1])
            .replace("@VERSION@", manifest["version"]).replace("@SHA256@", manifest["sha256"])
            .replace("@KB@", str(round(manifest["bytes"] / 1024))))
    out = os.path.join(root, "page")
    os.makedirs(os.path.join(out, "img"), exist_ok=True)
    with open(os.path.join(out, "index.html"), "w", encoding="utf-8", newline="\n") as f:
        f.write(page)
    for name in sorted(os.listdir(os.path.join(root, "docs", "img"))):
        shutil.copyfile(os.path.join(root, "docs", "img", name), os.path.join(out, "img", name))
    shutil.copyfile(os.path.join(root, "dist", "herdr-ide-kit.py"), os.path.join(out, "herdr-ide-kit.py.txt"))
    print("page written: %s (%d bytes)" % (os.path.join(out, "index.html"), len(page)))


if __name__ == "__main__":
    main()
