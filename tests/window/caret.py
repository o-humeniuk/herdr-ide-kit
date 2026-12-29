"""The viewer's keyboard, with real keys: the caret after opening a file, Find, Go to line and a note; a diff, a version, the preview and
a log scrolled by key; blame at the caret's line; a cancelled and a failed note; and Reload after a refused save.

Needs Herdr on this machine: it opens a second window with a home of its own and posts the keys to that window alone. Windows only.
Run by hand: python tests/window/caret.py"""
import ctypes, json, os, subprocess, sys, tempfile, time
from ctypes import wintypes
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src"))
import scenes as sc

if os.name != "nt":
    sys.exit("only on Windows")
user, kernel = ctypes.WinDLL("user32"), ctypes.WinDLL("kernel32")
VK = {"enter": 0x0D, "escape": 0x1B, "pageup": 0x21, "pagedown": 0x22, "end": 0x23, "home": 0x24, "up": 0x26, "down": 0x28, "f4": 0x73, "f5": 0x74}
HELD = {"shift": 0x10, "ctrl": 0x11, "alt": 0x12}
folder, w, told, bad = os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-")), None, 0, 0
DRIVE = """
    // Only on the test's own files: a window can come to show a real space.
    if (String(props()?.file).includes("herdr-kit-scenes-")) cx.timer.every(100, cx => { cx.spawn(async cx => { try {
      const name = props().file.split("/").pop(), y = s => s ? Math.round(s.offset().y) : null;
      const j = JSON.stringify({ line: this.code ? this.caretLine() : null, text: this.code?.value().slice(0, 40), finding: this.finding, goingTo: this.goingTo, diff: Boolean(this.diff) && this.showDiff,
        past: this.past, blame: this.blame ? this.blameAt : null, seen: [y(this.pastScroll), this.pastScroll?.viewport_size().height], version: Boolean(this.pastDiff), noting: this.noting, note: this.noteInput.value(), said: this.said,
        diffY: y(this.diffScroll), bodyY: y(this.bodyScroll), bodyEnd: Math.round(this.bodyScroll.content_size().height - this.bodyScroll.viewport_size().height), logY: y(this.logScroll), follow: this.log?.follow, lines: this.log?.lines.length,
        editing: this.editing, conflict: this.conflict, draft: this.draft?.text.slice(0, 40) ?? null });
      if (j !== this.__j) { this.__j = j; await __w("%s/st." + name + "." + Date.now() + ".json", j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile("%s/do.txt") ?? "null");
      if (d && d[0] > (this.__done ?? 0) && d[1] === name) {
        this.__done = d[0];
        ({ select: () => this.code.set_selected_range({ start: this.lineRange(d[3]).start, end: this.lineRange(d[4]).end }),
          caret: () => { const at = this.lineRange(d[3]).start; this.code.set_selected_range({ start: at, end: at }); },
          note: () => this.noteInput.set_value(d[3]), type: () => { this.code.set_selected_range({ start: 0, end: 0 }); this.code.replace(d[3]); },
          reload: () => typeof reloadKeeping === "function" ? reloadKeeping(this, cx) : stopEdit(this, cx), restore: () => restoreDraft(this, cx) })[d[2]]();
        cx.notify();
      }
    } catch { } }); });
"""


def state(name):
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st." + name + ".")), reverse=True):
        try:
            with open(w.home + "/" + x, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            pass
    return {}


def ok(label, name, test, limit=5):
    global bad
    start = time.time()
    while time.time() - start < limit:
        try:
            if test(state(name)):
                print("ok  ", label, flush=True)
                return
        except (KeyError, TypeError, AttributeError):
            pass
        time.sleep(.05)
    bad += 1
    print("FAIL", label, json.dumps(state(name)), flush=True)


def tell(name, what, *rest):
    global told
    told += 1
    w.at_home()
    with open(w.home + "/do.tmp", "w", encoding="utf-8") as f:
        json.dump([told, name, what, *rest], f)
    os.replace(w.home + "/do.tmp", w.home + "/do.txt")
    time.sleep(.5)


def own_window():
    """The test window: the one of the process this test started, never another Herdr's."""
    found, kind = [], ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def each(hwnd, _):
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        if pid.value == w.process.pid and user.IsWindowVisible(wintypes.HWND(hwnd)):
            found.append(hwnd)
        return True
    user.EnumWindows(kind(each), 0)
    return wintypes.HWND(found[0]) if found else sys.exit("the test window was not found")


def key(chord):
    """Posts a key to the test window. The modifiers are set in that window's own key state, not on the keyboard."""
    w.at_home()
    hwnd, (*held, name) = own_window(), chord.split("-")
    vk, alt = VK.get(name) or ord(name.upper()), "alt" in held
    far = 1 << 24 if name in ("pageup", "pagedown", "end", "home", "up", "down") else 0
    bits = 1 | user.MapVirtualKeyW(vk, 0) << 16 | far | (1 << 29 if alt else 0)
    me, its, keys = kernel.GetCurrentThreadId(), user.GetWindowThreadProcessId(hwnd, None), (ctypes.c_ubyte * 256)()
    if held:
        user.AttachThreadInput(me, its, True)
        for h in held:
            keys[HELD[h]] = 0x80
        user.SetKeyboardState(keys)
    try:
        user.PostMessageW(hwnd, 0x104 if alt else 0x100, vk, bits)
        time.sleep(.15)
        user.PostMessageW(hwnd, 0x105 if alt else 0x101, vk, bits | 3 << 30)
        time.sleep(.1)
    finally:
        if held:
            user.SetKeyboardState((ctypes.c_ubyte * 256)())
            user.AttachThreadInput(me, its, False)
    time.sleep(.2)


def show(name, folder=None):
    w.app("do", "tab.new", json.dumps({"mod": "md-view", "name": name, "space": w.space, "props": {"file": (folder or w.repo) + "/" + name}}))
    time.sleep(2.5)


def git(*args):
    subprocess.run(["git", "-c", "user.name=Ann", "-c", "user.email=x@x.invalid", *args], cwd=w.repo, capture_output=True, check=True)


def moves(label, name="code.txt"):
    was = state(name).get("line")
    key("down")
    ok(label + ": the arrow keys move the caret", name, lambda s: s["line"] > was)


try:
    w = sc.Window(folder, None)
    sc.patch(w.home + "/mods/md-view/main.js", lambda s: sc.awake(s)
             .replace("    if (checking() || props()?.overlay) return;\n", DRIVE % (w.home, w.home) + "    if (checking() || props()?.overlay) return;\n", 1)
             .replace('from "herdr";', 'from "herdr";\nimport { writeTextFile as __w } from "herdr";', 1))
    w.write("code.txt", "".join("line %d\n" % i for i in range(1, 301)))
    git("add", "-A")
    git("commit", "-qm", "made")
    w.write("code.txt", "".join("line %d%s\n" % (i, "" if i % 2 else " more") for i in range(1, 301)))
    w.write("long.md", "".join("Text %d of it.\n\n" % i for i in range(400)) + "## End\n\nLast.\n")
    w.write("app.log", "".join("line %d\n" % i for i in range(500)))
    w.write("sent.txt", "one\n")
    notes, outside = w.home + "/herdr-ide-kit-notes.json", folder.replace("\\", "/")
    with open(outside + "/loose.txt", "w") as f:
        f.write("one\ntwo\n")
    w.open()
    time.sleep(3)

    show("code.txt")
    ok("opened", "code.txt", lambda s: s["line"] == 1)
    moves("opened")
    key("pagedown")
    ok("Page Down moves it", "code.txt", lambda s: s["line"] > 10)
    key("ctrl-f")
    ok("Ctrl+F there opens Find", "code.txt", lambda s: s["finding"])
    key("escape")
    ok("Esc closes it", "code.txt", lambda s: not s["finding"])
    moves("Find closed")
    key("ctrl-g")
    ok("Ctrl+G", "code.txt", lambda s: s["goingTo"])
    key("escape")
    ok("Esc closes it", "code.txt", lambda s: not s["goingTo"])
    moves("Go to line cancelled")
    key("f5")
    time.sleep(1)
    moves("F5")

    key("ctrl-d")
    ok("Ctrl+D: the diff", "code.txt", lambda s: s["diff"])
    key("pagedown")
    ok("Page Down scrolls it", "code.txt", lambda s: s["diffY"] > 100)
    key("end")
    ok("End", "code.txt", lambda s: s["diffY"] > 3000)
    key("home")
    ok("Home", "code.txt", lambda s: s["diffY"] == 0)
    key("ctrl-d")
    ok("Ctrl+D: the file again", "code.txt", lambda s: not s["diff"])
    moves("the diff closed")

    tell("code.txt", "caret", 150)
    key("alt-b")
    ok("Alt+B: blame at the caret's line, in sight", "code.txt", lambda s: s["blame"] == 149 and s["seen"][0] < 149 * 20 < s["seen"][0] + s["seen"][1])
    key("down")
    ok("the arrow keys move in it", "code.txt", lambda s: s["blame"] == 150)
    key("pagedown")
    ok("Page Down", "code.txt", lambda s: s["blame"] > 160)
    key("home")
    ok("Home", "code.txt", lambda s: s["blame"] == 0 and s["seen"][0] == 0)
    key("alt-h")
    ok("Alt+H: the history", "code.txt", lambda s: s["past"] == "history" and s["version"])
    key("pagedown")
    ok("Page Down scrolls the version", "code.txt", lambda s: s["seen"][0] > 100)
    key("escape")
    ok("Esc: the file, its caret where it was", "code.txt", lambda s: s["past"] is None and s["line"] == 150)
    moves("the history closed")

    tell("code.txt", "select", 3, 4)
    key("alt-n")
    ok("Alt+N: a note on lines 3-4", "code.txt", lambda s: s["noting"] == {"from": 3, "to": 4})
    tell("code.txt", "note", "mine")
    key("alt-n")
    ok("Alt+N again keeps its text", "code.txt", lambda s: s["noting"] and s["note"] == "mine")
    key("escape")
    ok("Esc closes it", "code.txt", lambda s: not s["noting"])
    key("alt-n")
    ok("Alt+N on the same lines: the text again", "code.txt", lambda s: s["noting"] and s["note"] == "mine")
    if os.path.exists(notes):
        os.remove(notes)
    os.mkdir(notes)  # a notes file that cannot be written
    key("enter")
    time.sleep(1)
    ok("a save that failed leaves the note open", "code.txt", lambda s: s["noting"] and s["note"] == "mine")
    os.rmdir(notes)
    key("enter")
    ok("the next one saves it", "code.txt", lambda s: not s["noting"] and os.path.isfile(notes) and '"mine"' in open(notes, encoding="utf-8").read())
    moves("the note saved")
    tell("code.txt", "select", 3, 4)
    key("alt-n")
    ok("a new note there starts empty", "code.txt", lambda s: s["noting"] and s["note"] == "")
    key("escape")

    key("f4")
    ok("F4: editing", "code.txt", lambda s: s["editing"])
    tell("code.txt", "type", "typed\n")
    w.write("code.txt", "from the agent\n")
    key("ctrl-s")
    ok("the save is refused", "code.txt", lambda s: s["conflict"])
    tell("code.txt", "reload")
    ok("Reload: the file as it is, the edits offered", "code.txt", lambda s: not s["editing"] and s["text"] == "from the agent\n" and s["draft"].startswith("typed\n"))
    key("f4")
    ok("F4 there", "code.txt", lambda s: s["editing"])
    key("escape")
    ok("and Esc: still offered", "code.txt", lambda s: not s["editing"] and s["draft"].startswith("typed\n"))
    tell("code.txt", "restore")
    ok("Restore: the edits", "code.txt", lambda s: s["editing"] and s["text"].startswith("typed\n"))

    show("loose.txt", outside)
    tell("loose.txt", "select", 1, 1)
    key("alt-n")
    ok("no repository: said before a note is typed", "loose.txt", lambda s: not s["noting"] and "repository" in s["said"])

    show("long.md")
    key("pagedown")
    ok("the preview: Page Down", "long.md", lambda s: 200 < s["bodyY"] < 2000)
    key("end")
    ok("End", "long.md", lambda s: s["bodyY"] >= s["bodyEnd"] - 1 > 2000)
    key("pageup")
    ok("Page Up", "long.md", lambda s: s["bodyEnd"] - 2000 < s["bodyY"] < s["bodyEnd"] - 200)
    key("home")
    ok("Home", "long.md", lambda s: s["bodyY"] == 0)

    show("app.log")
    ok("a log at its end", "app.log", lambda s: s["lines"] == 500 and s["follow"] and s["logY"] > 5000)
    key("pageup")
    ok("Page Up, and it stops following", "app.log", lambda s: not s["follow"] and s["logY"] < 500 * 20 - 900)
    key("home")
    ok("Home", "app.log", lambda s: s["logY"] == 0)
    key("end")
    ok("End: it follows again", "app.log", lambda s: s["follow"] and s["logY"] > 5000)
    # Last: the keyboard goes to the space's terminal with it.
    show("sent.txt")
    key("ctrl-enter")
    ok("Ctrl+Enter in the text sends the file", "sent.txt", lambda s: s["said"].startswith("Sent "))
    errors = [e for e in w.app("status").get("errors") or [] if not e.startswith("layout ")]
    print("errors:", errors)
    bad += len(errors)
finally:
    if w:
        w.close()
    time.sleep(1)
    sc.remove(folder)
sys.exit(bool(bad))
