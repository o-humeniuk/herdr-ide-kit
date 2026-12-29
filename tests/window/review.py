"""Review: Viewed marks over several comparisons, F7 then V, notes on an old commit and on the files as they are, a typed
note left with Esc, and Ctrl+F, Ctrl+E and Ctrl+F4 in Review and History.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/review.py [picture.png]"""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-"));w=None;n=0;bad=0
def state(mod="review"):
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st-%s."%mod)),reverse=True):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
    return {}
def ok(label,cond,limit=6,mod="review"):
    global bad;t=time.time()
    while time.time()-t<limit:
        try:
            if cond(state(mod)):print("ok  ",label,flush=True);return
        except (KeyError,TypeError,IndexError,AttributeError):pass
        time.sleep(.1)
    bad+=1;print("FAIL",label,json.dumps(state(mod))[:900],flush=True)
def tell(op,arg=None,mod="review"):
    global n;n+=1;w.at_home();p=w.home+"/do-%s."%mod
    open(p+"tmp","w",encoding="utf-8").write(json.dumps([n,op,arg]));os.replace(p+"tmp",p+"txt")
    t=time.time()
    while time.time()-t<5 and state(mod).get("done")!=n:time.sleep(.05)
def key(k,mod="review"):tell("key",k,mod)
def git(*a):return subprocess.run(["git","-c","user.name=Ann","-c","user.email=x@x.invalid",*a],cwd=w.repo,capture_output=True,check=True,text=True).stdout.strip()
def tabs():return [t["id"] for x in w.app("ls").get("spaces",[]) if x["id"]==w.space for t in x["tabs"]]
# The mod's own key handler, called with what a key press gives it; opening another mod is only written down.
DRIVE='''
    cx.timer.every(100, cx => { if (!String(this.root ?? "").includes("herdr-kit-scenes-") || this.__busy) return; this.__busy = true; cx.spawn(async cx => { try {
      const s = { done: this.__done ?? 0, ran: this.__ran ?? null, filter: this.filter.is_focused?.() ?? this.typing, %s };
      const j = JSON.stringify(s); if (j !== this.__j) { this.__j = j; await __w('%s/st-%s.' + Date.now() + '.json', j, null).catch(() => {}); }
      const d = JSON.parse(await __r('%s/do-%s.txt').catch(() => null) ?? "null");
      if (d && d[0] > (this.__done ?? 0)) { this.__done = d[0]; const a = d[2];
        const acts = { key: () => { const p = a.split("-"); this.%s({ key: p.pop(), modifiers: { control: p.includes("ctrl"), shift: p.includes("shift"), alt: p.includes("alt") } }, cx); }, %s };
        acts[d[1]](); cx.notify(); }
    } catch (e) { this.__err = String(e); } finally { this.__busy = false; } }); });
'''
STATE='''err: this.__err ?? null, mode: this.scope?.mode, tip: this.range?.[1] ?? null, busy: this.loading, files: this.files.map(f => [f.path, Boolean(f.viewed)]), cur: this.current?.path ?? null,
        read: this.files.filter(f => this.streamDiffs.get(f.path)?.view && this.streamDiffs.get(f.path).tag === this.streamTag).length, page: this.store.page,
        views: this.files.filter(f => this.streamDiffs.get(f.path)?.view).map(f => f.path), noting: Boolean(this.noting), text: this.noteInput.value(), notes: this.notes, block: notesBlock(this.notes, "b", "x")'''
ACTS='''base: () => this.setBase(a[0], a[1], cx), one: () => { this.store.stream = !a; this.streamVer++; if (a) this.load(this.files[0], cx); }, page: () => this.setPage(a, cx), again: () => this.refresh(cx, true),
          pick: () => { const [p, from, to] = a, got = this.streamDiffs.get(p), i = m => got.view.unified.findIndex(r => r.n === m && r.kind !== "@"); this.current = this.files.find(f => f.path === p); this.view = got.view; this.sel = { a: i(from), b: i(to) }; },
          open: () => this.jumpTo(a, cx), drop: () => this.removeNote(this.notes[1].id, cx),
          session: () => { this.sessions = { t: { start: a[0], end: a[1], first: Date.now(), at: Date.now(), turns: [], paths: ["a.txt", "b.txt", "c.txt"] } }; this.sessionsFor = { root: this.root, at: undefined }; this.listed = null; },
          note: () => { this.startNote(cx); this.noteInput.set_value(a); }, n: () => this.startNote(cx), save: () => this.saveNote(cx), esc: () => { this.typing = true; this.key_({ key: "escape" }, cx); this.typing = false; }'''
def drive(mod,at,state,acts,handler):
    def change(s):
        assert at in s
        s=sc.awake(s).replace(at,DRIVE%(state,w.home,mod,w.home,mod,handler,acts)+at,1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w, readTextFile as __r } from "herdr";',1)
        return s.replace('run("mod.open", { name: "recent-files" })','(this.__ran = "recent-files")')
    sc.patch(w.home+"/mods/%s/main.js"%mod,change)
viewed=lambda s:[p for p,v in s["files"] if v]
def base(mode,arg,label,names):
    tell("base",[mode,arg]);ok(label,lambda s:not s["busy"] and s["mode"]==mode and [p for p,_ in s["files"]]==names,8)
try:
    w=sc.Window(f,None)
    drive("review","    this.handle.focus();\n    // The space this tab belongs to",STATE,ACTS,"key_")
    drive("history","    this.handle.focus();\n    // The space this tab belongs to","at: this.at","","key")
    w.write("a.txt","one\ntwo\nthree\n");w.write("b.txt","b\n");w.write("c.txt","c\n");git("add","-A");git("commit","-qm","made")
    w.write("a.txt","one\nOLD\nthree\n");git("commit","-qam","old");old=git("rev-parse","HEAD")
    w.write("a.txt","zero\nzero\none\nNEW\nthree\n");git("commit","-qam","new")
    w.write("a.txt","zero\nzero\none\nNEW\nthree\nfour\n");w.write("b.txt","b\nB\n");w.write("c.txt","c\nC\n")
    w.open();time.sleep(3);tab=w.app("do","tab.new",json.dumps({"mod":"review","name":"Review","space":w.space,"props":{"space":w.space}}))["tab"]
    ok("Review opened",lambda s:s["mode"],15);tell("page","changes")
    base("local","","uncommitted: three files",["a.txt","b.txt","c.txt"]);ok("all read",lambda s:s["read"]==3)
    # 360
    key("f7");ok("F7: in the first file",lambda s:s["cur"]=="a.txt")
    key("f7");ok("F7 again: in the second, all three in view",lambda s:s["cur"]=="b.txt")
    key("v");ok("V marks that one, and goes on to the third",lambda s:viewed(s)==["b.txt"] and s["cur"]=="c.txt")
    key("v");ok("V again: back to the one left",lambda s:viewed(s)==["b.txt","c.txt"] and s["cur"]=="a.txt")
    key("v");ok("all viewed",lambda s:len(viewed(s))==3)
    if len(sys.argv)>1:time.sleep(1);w.app("shot",sys.argv[1])
    base("commit",old,"an old commit",["a.txt"]);ok("its content is another: not viewed there",lambda s:viewed(s)==[])
    key("v");ok("viewed there too",lambda s:viewed(s)==["a.txt"])
    base("local","","back to uncommitted",["a.txt","b.txt","c.txt"]);ok("the marks are still there",lambda s:len(viewed(s))==3)
    w.write("b.txt","b\nBB\n");tell("again");ok("a changed file is not viewed",lambda s:viewed(s)==["a.txt","c.txt"])
    w.write("b.txt","b\nB\n");tell("again");ok("its content back: viewed again",lambda s:len(viewed(s))==3)
    base("commit",old,"the old commit again",["a.txt"]);ok("viewed as well",lambda s:viewed(s)==["a.txt"]);key("v");ok("V takes a mark back",lambda s:viewed(s)==[]);ok("read",lambda s:s["read"]==1)
    # 361
    tell("pick",["a.txt",2,2]);tell("note","why");tell("save")
    ok("a note on the commit quotes the commit",lambda s:[(x["from"],x["quote"],x.get("tip")) for x in s["notes"]]==[(2,"OLD",old)])
    ok("the agent is told which",lambda s:"- a.txt:2 (in commit %s) — why\n    > OLD\n"%old[:9] in s["block"])
    base("local","","uncommitted again",["a.txt","b.txt","c.txt"]);ok("the note did not move",lambda s:s["notes"][0]["from"]==2 and not s["notes"][0].get("lost"))
    # A session's saved work trees: the last one is the files as they are, an older one is not.
    git("add","-A");now=git("write-tree");git("reset","-q");was=git("rev-parse",old+"^{tree}");start=git("rev-parse",old+"~1^{tree}")
    for end,tip in ((now,None),(was,was)):
        tell("session",[start,end]);base("session","","a session",["a.txt","b.txt","c.txt"] if end==now else ["a.txt"]);ok("its trees",lambda s:s["tip"]==end)
        tell("open","a.txt");ok("read",lambda s:"a.txt" in s["views"]);tell("pick",["a.txt",2,2]);tell("note","tree");tell("save")
        ok("a note there, "+("on the file" if end==now else "on the tree"),lambda s:len(s["notes"])==2 and (s["notes"][1]["quote"],s["notes"][1].get("tip"))==("zero" if end==now else "OLD",tip) and (end==now or "(in saved work tree %s)"%was[:9] in s["block"]))
        tell("drop")
    # 362, on the files as they are
    base("local","","uncommitted for notes",["a.txt","b.txt","c.txt"]);w.write("d.txt","1\n2\n3\n");tell("again");ok("a new file, read",lambda s:["d.txt",False] in s["files"] and s["read"]>0,8);time.sleep(1)
    tell("pick",["d.txt",2,3]);tell("note","typed");tell("esc");ok("Esc closes the bar, nothing saved",lambda s:not s["noting"] and len(s["notes"])==1)
    tell("pick",["d.txt",1,1]);tell("n");ok("other lines: an empty note",lambda s:s["noting"] and s["text"]=="");tell("esc")
    tell("pick",["d.txt",2,3]);tell("n");ok("the same lines: the text is there again",lambda s:s["noting"] and s["text"]=="typed")
    tell("save");ok("saved, on the file: no commit",lambda s:[(x["from"],x["to"],x["quote"],x.get("tip")) for x in s["notes"]][1:]==[(2,3,"2\n3",None)])
    tell("pick",["d.txt",2,3]);tell("n");ok("a saved note leaves no text behind",lambda s:s["noting"] and s["text"]=="");tell("esc")
    w.write("d.txt","0\n1\n2\n3\n");w.write("c.txt","c\nC\nC\n");tell("again");ok("such a note still follows its lines",lambda s:s["notes"][1]["from"]==3 and s["notes"][0]["from"]==2,10)
    tell("one",True);ok("one file at a time",lambda s:s["cur"]=="a.txt");key("v");ok("V takes the mark back, and stays",lambda s:"a.txt" not in viewed(s) and s["cur"]=="a.txt")
    key("v");ok("V marks it, and goes on to the one left",lambda s:"a.txt" in viewed(s) and s["cur"] in ("c.txt","d.txt"));tell("one",False);time.sleep(.5)
    tell("page","overview");key("ctrl-f");ok("Ctrl+F: the path filter, from another page too",lambda s:s["filter"] and s["page"]=="changes")
    key("ctrl-e");ok("Ctrl+E: recent files",lambda s:s["ran"]=="recent-files")
    tell("pick",["d.txt",1,1]);tell("note","half");key("ctrl-f4");time.sleep(.5);print("ok  " if tab in tabs() else "FAIL","Ctrl+F4 keeps a tab with a typed note");bad+=tab not in tabs()
    tell("esc")
    hist=w.app("do","tab.new",json.dumps({"mod":"history","name":"History","space":w.space,"props":{"space":w.space}}))["tab"];ok("History opened",lambda s:s["at"]>=0,10,"history")
    key("ctrl-e","history");ok("Ctrl+E there",lambda s:s["ran"]=="recent-files",4,"history")
    for name,one,mod in (("History",hist,"history"),("Review",tab,"review")):
        w.app("do","tab.select",json.dumps({"id":one}));time.sleep(1);key("ctrl-f4",mod);time.sleep(1);gone=one not in tabs()
        print("ok  " if gone else "FAIL","Ctrl+F4 closes "+name,flush=True);bad+=not gone
    e=[x for x in w.app("status").get("errors") or [] if not x.startswith("layout ")];print(e);bad+=len(e)
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
sys.exit(bool(bad))
