"""A click on a tab in the kit's tab row: the viewer in front is told, and no click ends in an error toast.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/tabclick.py"""
import glob, json, os, sys, tempfile, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src"))
import scenes as sc

folder, w, told, bad = os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-")), None, 0, 0
# The handler of each tab is kept, and run when do.txt names its tab: a click without the pointer.
KEEP = ('.on_mouse_up("left", () => {\n          const from', '.on_mouse_up("left", (this.__up ??= {})[c.id] = () => {\n          const from')
DRIVE = """
    cx.timer.every(200, cx => { cx.spawn(async cx => { try {
      const d = JSON.parse(await __r("%s/do.txt") ?? "null");
      if (d && d[0] > (this.__done ?? 0)) { this.__done = d[0]; this.__up?.[d[1]]?.(); cx.notify(); }
    } catch {} }); });
"""
HEARD = ' __w("%s/cmd." + Date.now() + "." + command + ".txt", command, null).catch(() => {});'


def click(tab):
    """Clicks a tab; the toasts it raised, and the commands the viewers got."""
    global told
    for _ in range(100):  # a toast of the click before stays for some seconds
        if "toast" not in (w.app("status").get("overlays") or []):
            break
        time.sleep(.1)
    for path in glob.glob(glob.escape(w.home) + "/cmd.*.txt"):
        os.remove(path)
    told += 1
    with open(w.home + "/do.tmp", "w", encoding="utf-8") as f:
        json.dump([told, tab], f)
    os.replace(w.home + "/do.tmp", w.home + "/do.txt")
    toasts, end = [], time.time() + 1.5
    while time.time() < end:
        toasts = toasts or [o for o in w.app("status").get("overlays") or [] if o == "toast"]
        time.sleep(.1)
    return toasts, sorted(os.path.basename(p).split(".")[2] for p in glob.glob(glob.escape(w.home) + "/cmd.*.txt"))


def ok(label, test, seen):
    global bad
    bad += not test
    print("%-4s %s%s" % ("ok" if test else "FAIL", label, "" if test else "  " + json.dumps(seen)), flush=True)


def tabs():
    return [t for s in w.app("ls").get("spaces") or [] if s["id"] == w.space for t in s["tabs"]]


try:
    w = sc.Window(folder, None)
    sc.patch(w.home + "/mods/ide-tabs/main.js", lambda s: s.replace(*KEEP, 1)
             .replace("    this.scroll = ScrollHandle.new();\n", "    this.scroll = ScrollHandle.new();\n" + DRIVE % w.home, 1)
             .replace('from "herdr";', 'from "herdr";\nimport { readTextFile as __r } from "herdr";', 1))
    sc.patch(w.home + "/mods/md-view/main.js", lambda s: s.replace("const command = await nextCommand();", "const command = await nextCommand();" + HEARD % w.home, 1)
             .replace('from "herdr";', 'from "herdr";\nimport { writeTextFile as __w } from "herdr";', 1))
    w.write("a.txt", "text\n")
    w.open()
    time.sleep(3)
    terminal = tabs()[0]["id"]
    toasts, heard = click(terminal)
    ok("a terminal's tab, no viewer open: no toast", not toasts, toasts)
    w.app("do", "tab.new", json.dumps({"mod": "md-view", "name": "a.txt", "space": w.space, "props": {"file": w.repo + "/a.txt"}}))
    time.sleep(2.5)
    viewer = [t["id"] for t in tabs() if t["id"] != terminal][0]
    toasts, heard = click(viewer)
    ok("the viewer's tab in front: the viewer is told", "tab" in heard and not toasts, [toasts, heard])
    toasts, heard = click(terminal)
    ok("a terminal's tab, a viewer behind: no toast, viewer not told", not toasts and "tab" not in heard and w.app("status").get("tab") == terminal, [toasts, heard])
    toasts, heard = click(viewer)
    ok("the viewer's tab behind: shown, no toast", not toasts and w.app("status").get("tab") == viewer, [toasts, heard])
    errors = [e for e in w.app("status").get("errors") or [] if not e.startswith("layout ")]
    print("errors:", errors)
    bad += len(errors)
finally:
    if w:
        w.close()
    time.sleep(1)
    sc.remove(folder)
sys.exit(bool(bad))
