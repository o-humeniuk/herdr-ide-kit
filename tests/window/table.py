"""Markdown tables in the viewer: one that fits is as wide as its text, a wider one wraps its long cells, and one that still
does not fit scrolls sideways with no column narrower than its longest word.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/table.py [picture.png]"""
import glob, json, os, sys, tempfile, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src"))
import scenes as sc

folder, w, bad = os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-")), None, 0
ROW = "| DEMO-11861 | shop-account (`issues/DEMO-11861`) | shop-account :8092 + shop-portal-ui :8090, started for the check of the portal (Admin, create user) | 2026-12-29 | User management, one more session that is committed and not pushed yet |\n"
MD = ("# Tables\n\n| Ticket | Repos (branch) | Local services | Since | Note |\n|---|---|---|---|---|\n" + ROW * 2 + "\nA small one:\n\n| A | B |\n|---|---|\n| 1 | two |\n\n"
      "| Id | Name | What it is for | Owner | State of it |\n|---|---|---|---|---|\n"
      + "".join("| %d | item-%d | The item number %d, which is here to make the row longer than the view is wide | team-%d | waiting for the review |\n" % (i, i, i, i % 7) for i in range(200)))
# What each table got, written down by the viewer: its room, and the widths of its columns.
DRIVE = """
    cx.timer.every(300, cx => { cx.spawn(async cx => { try {
      const room = Math.max(240, this.width - 60);
      const j = JSON.stringify({ room, tables: (this.blocks ?? []).filter(b => b.kind === "table").map(b => ({ cols: b.cols, mins: b.mins, ...fit(b.cols, b.mins, room) })) });
      if (this.width && j !== this.__j) { this.__j = j; await __w("%s/tables." + Date.now() + ".json", j, null).catch(() => {}); }
    } catch {} }); });
"""


def state():
    for path in sorted(glob.glob(glob.escape(w.home) + "/tables.*.json"), reverse=True):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            pass
    return {}


def ok(label, test, limit=8):
    global bad
    start = time.time()
    while time.time() - start < limit:
        try:
            if test(state()):
                print("ok  ", label, flush=True)
                return
        except (KeyError, TypeError, IndexError):
            pass
        time.sleep(.2)
    bad += 1
    print("FAIL", label, state(), flush=True)


def total(table):
    return sum(table["widths"])


try:
    w = sc.Window(folder, None)
    sc.patch(w.home + "/mods/md-view/main.js", lambda s: s.replace("    if (checking() || props()?.overlay) return;\n", "    if (checking() || props()?.overlay) return;\n" + DRIVE % w.home, 1)
             .replace('from "herdr";', 'from "herdr";\nimport { writeTextFile as __w } from "herdr";', 1))
    w.write("tables.md", MD)
    w.open()
    time.sleep(3)
    w.app("do", "tab.new", json.dumps({"mod": "md-view", "name": "tables.md", "space": w.space, "props": {"file": w.repo + "/tables.md"}}))
    ok("three tables", lambda s: len(s["tables"]) == 3)
    wide = state()["room"]
    ok("the small table: as wide as its text", lambda s: s["tables"][1]["widths"] == s["tables"][1]["cols"] and not s["tables"][1]["over"])
    if sum(state()["tables"][0]["cols"]) > wide:
        ok("the wide table: wrapped into the view", lambda s: not s["tables"][0]["over"] and abs(total(s["tables"][0]) - s["room"]) < 1)
    # Half the width: a second viewer beside the first.
    w.app("do", "pane.split", json.dumps({"direction": "right", "mod": "md-view", "props": {"file": w.repo + "/tables.md"}}))
    ok("half the width", lambda s: s["room"] < wide * .7)
    ok("the wide table: scrolls sideways", lambda s: s["tables"][0]["over"] and total(s["tables"][0]) > s["room"])
    ok("no column under its longest word", lambda s: all(got >= least for t in s["tables"] for got, least in zip(t["widths"], t["mins"])))
    ok("the long table: its long column cut to the view", lambda s: not s["tables"][2]["over"] and abs(total(s["tables"][2]) - s["room"]) < 1)
    ok("the small table: as before", lambda s: s["tables"][1]["widths"] == s["tables"][1]["cols"])
    if len(sys.argv) > 1:
        time.sleep(1)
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
