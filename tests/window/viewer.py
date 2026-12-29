"""The viewer: a log that grows by a line and by 6 MB at once, a file changed while the window is not the active one, and the
outline of a long Markdown file.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/viewer.py [picture.png]"""
import glob, json, os, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src"))
import scenes as sc

folder, w, told, bad = os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-")), None, 0, 0
DRIVE = """
    cx.timer.every(200, cx => { cx.spawn(async cx => { try {
      const name = props().file.split("/").pop(), L = this.log;
      const j = JSON.stringify({ text: this.text?.slice(0, 40), heads: this.heads?.length, lines: L?.lines.length, last: L?.lines.at(-1)?.text, errors: L?.lines.filter(l => l.kind === "error").length });
      if (j !== this.__j) { this.__j = j; await __w("%s/st." + name + "." + Date.now() + ".json", j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile("%s/do.txt") ?? "null");
      if (d && d[0] > (this.__done ?? 0) && d[1] === name) {
        this.__done = d[0];
        if (d[2] === "front") { const m = shared("md-view") ?? {}; setShared("md-view", { ...m, tabs: { ...(m.tabs ?? {}), [tabKey(props().file, machine())]: focused()?.tab } }); }
        if (d[2] === "outline") this.outline = true;
        if (d[2] === "off" || d[2] === "on") globalThis.__off = d[2] === "off";
        cx.notify();
      }
    } catch {} }); });
"""


def state(name):
    for path in sorted(glob.glob(glob.escape(w.home) + "/st." + name + ".*.json"), reverse=True):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            pass
    return {}


def ok(label, name, test, limit=8):
    global bad
    start = time.time()
    while time.time() - start < limit:
        try:
            if test(state(name)):
                print("ok   %-52s %.1f s" % (label, time.time() - start), flush=True)
                return
        except (KeyError, TypeError):
            pass
        time.sleep(.1)
    bad += 1
    print("FAIL", label, state(name), flush=True)


def tell(name, what):
    global told
    told += 1
    with open(w.home + "/do.tmp", "w", encoding="utf-8") as f:
        json.dump([told, name, what], f)
    os.replace(w.home + "/do.tmp", w.home + "/do.txt")
    time.sleep(.8)


def show(name):
    w.app("do", "tab.new", json.dumps({"mod": "md-view", "name": name, "space": w.space, "props": {"file": w.repo + "/" + name}}))
    time.sleep(2)
    tell(name, "front")


try:
    w = sc.Window(folder, None)
    sc.patch(w.home + "/mods/md-view/main.js", lambda s: s.replace("window()?.active === false", "(globalThis.__off === true)").replace("window()?.active !== false", "(globalThis.__off !== true)")
             .replace("    if (checking() || props()?.overlay) return;\n", "    if (checking() || props()?.overlay) return;\n" + DRIVE % (w.home, w.home), 1)
             .replace('from "herdr";', 'from "herdr";\nimport { writeTextFile as __w } from "herdr";', 1))
    sc.patch(w.home + "/mods/md-view/log.js", lambda s: s.replace("window()?.active !== false", "true"))
    w.write("app.log", "".join("line %d\n" % i for i in range(10)))
    w.write("a.txt", "before\n")
    w.write("long.md", "".join("## Part %d\n\nText of it.\n\n" % i for i in range(1200)))
    w.open()
    time.sleep(3)
    show("app.log")
    ok("log opened", "app.log", lambda s: s["lines"] == 10)
    w.write("app.log", "ERROR one more\nhalf", "a")
    ok("a line more; half a line waits", "app.log", lambda s: s["lines"] == 11 and s["last"] == "ERROR one more" and s["errors"] == 1)
    w.write("app.log", " done\n", "a")
    ok("the half is completed", "app.log", lambda s: s["last"] == "half done")
    w.write("app.log", "".join("%06d %s\n" % (i, "x" * 40) for i in range(30000)), "a")
    ok("1.4 MB more: every line", "app.log", lambda s: s["lines"] == 30012)
    w.write("app.log", "".join("%06d %s\n" % (i, "y" * 53) for i in range(100000)), "a")
    ok("6 MB more: the end is shown", "app.log", lambda s: s["last"].startswith("099999 y"), 12)
    w.write("app.log", "after it\n", "a")
    ok("and it is followed on", "app.log", lambda s: s["last"] == "after it")
    show("a.txt")
    ok("file opened", "a.txt", lambda s: s["text"] == "before\n")
    tell("a.txt", "off")
    w.write("a.txt", "after\n")
    time.sleep(3)
    ok("window not active: not read", "a.txt", lambda s: s["text"] == "before\n")
    tell("a.txt", "on")
    ok("active again: read", "a.txt", lambda s: s["text"] == "after\n")
    show("long.md")
    tell("long.md", "outline")
    ok("1,200 headings", "long.md", lambda s: s["heads"] == 1200)
    if len(sys.argv) > 1:
        w.app("shot", sys.argv[1])
    errors = [e for e in w.app("status").get("errors") or [] if not e.startswith("layout ")]
    print("errors:", errors)
    bad += len(errors)
finally:
    if w:
        w.close()
    time.sleep(1)
    sc.remove(folder)
sys.exit(bool(bad))
