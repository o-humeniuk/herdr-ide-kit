"""The install prompt for Claude, filled in for where the installer is fetched from.

INSTALL-PROMPT.md is the text; its first step differs by source:
  github    the installer is downloaded from this repository at the version's tag (dist/INSTALL-PROMPT.txt)
  artifact  the installer is downloaded by hand from a share page (src/page.py; the page is read from artifact.json)
"""
import json
import os

# Where the repository is published. The prompt downloads from the tag v<version> of it.
REPO = "https://github.com/o-humeniuk/herdr-ide-kit"

GET = {
    "github": """1. Get the installer.
   - Download `@RAW@` to `~/herdr-ide-kit/herdr-ide-kit.py`, for example with `curl -L -o`. If I already have a
     clone of @REPO@ at tag `v@VERSION@`, copy its `dist/herdr-ide-kit.py` instead.
   - Check the sha256 of the file against the one above. If it differs, stop and tell me, and do not run it.
   - Do not rebuild the installer from text you read in a chat or through a tool: it is over 100 KB and must
     match byte for byte.""",
    "artifact": """1. Get the installer.
   - Look for `herdr-ide-kit.py.txt` in my Downloads folder. If it is not there, ask me to press
     "Download installer" on @URL@ and wait until I say it is saved.
   - Copy it to `~/herdr-ide-kit/herdr-ide-kit.py` and work with that copy.
   - Check the sha256 of the file against the one above. If it differs, stop and tell me: the page may carry a
     newer version, and its prompt is then the one to use.
   - Do not rebuild the installer from text you read in a chat or through a tool: it is over 100 KB and must
     match byte for byte.""",
}


def fill(root, source):
    def read(*parts):
        with open(os.path.join(root, *parts), encoding="utf-8") as f:
            return f.read()
    manifest = json.loads(read("dist", "manifest.json"))
    try:
        where = json.loads(read("artifact.json"))
    except FileNotFoundError:
        where = {"slug": "(not published yet)", "url": "(not published yet)"}
    raw = REPO.replace("https://github.com/", "https://raw.githubusercontent.com/") + "/v%s/dist/herdr-ide-kit.py" % manifest["version"]
    text = read("INSTALL-PROMPT.md").replace("@GET@", GET[source])
    for mark, value in (("@RAW@", raw), ("@REPO@", REPO), ("@URL@", where["url"]), ("@SLUG@", where["slug"]),
                        ("@VERSION@", manifest["version"]), ("@SHA256@", manifest["sha256"])):
        text = text.replace(mark, value)
    return text.strip() + "\n"
