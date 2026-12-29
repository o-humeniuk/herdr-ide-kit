"""The viewer's file history and blame: a file that was renamed, each way to show a version, two versions, blame with an
uncommitted line, and the hand-over of a commit to Review.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/past.py [picture.png]"""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-"));w=None;n=0;bad=0
def state():
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st.")),reverse=True):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
    return {}
def ok(label,cond,limit=6):
    global bad;t=time.time()
    while time.time()-t<limit:
        try:
            if cond(state()):print("ok  ",label);return
        except (KeyError,TypeError,IndexError):pass
        time.sleep(.1)
    bad+=1;print("FAIL",label,json.dumps(state())[:700])
def tell(js):
    global n;n+=1;open(w.home+"/do.tmp","w",encoding="utf-8").write(json.dumps([n,js]));os.replace(w.home+"/do.tmp",w.home+"/do.txt")
def git(*a):subprocess.run(["git","-c","user.name=Ann","-c","user.email=x@x.invalid",*a],cwd=w.repo,capture_output=True,check=True)
ACTS='''({ history: () => togglePast(this, "history", cx), blame: () => togglePast(this, "blame", cx), down: () => pastKey(this, "down", cx), esc: () => pastKey(this, "escape", cx),
  now: () => { this.versionShow = "now"; showVersion(this, cx); }, text: () => { this.versionShow = "text"; showVersion(this, cx); }, change: () => { this.versionShow = "change"; showVersion(this, cx); },
  two: () => { this.versionTo = this.versions[0]; this.versionShow = "change"; showVersion(this, cx); }, reg: () => { const m = shared("md-view") ?? {}; setShared("md-view", { ...m, tabs: { ...(m.tabs ?? {}), [tabKey(props().file, machine())]: panes().find(p => p.mod === "md-view" && p.focused)?.tab ?? focused()?.tab } }); },
  line1: () => { this.blameAt = 0; }, open: () => pastKey(this, "enter", cx) })'''
DRIVE='''
    cx.timer.every(200, cx => { cx.spawn(async cx => { try {
      const s = { past: this.past, note: this.pastNote, n: this.versions?.map(v => [v.subject, v.path]), at: this.versionAt, text: this.pastCode?.value?.() ?? null, view: this.text,
        diff: this.pastDiff?.unified.filter(r => r.kind !== "@").map(r => r.kind + r.text), blame: this.blame?.of.map(c => [c.author, c.subject]), rows: this.blame?.rows.map(r => r.text), want: shared("review")?.want ?? null };
      const j = JSON.stringify(s); if (j !== this.__j) { this.__j = j; await __w('%s/st.' + Date.now() + '.json', j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null");
      if (d && d[0] > (globalThis.__done ?? 0)) { globalThis.__done = d[0]; '''+ACTS+'''[d[1]]?.(); cx.notify(); }
    } catch (e) { } }); });
    if (checking() || props()?.overlay) return;
'''
try:
    w=sc.Window(f,None);p=w.home+"/mods/md-view/main.js"
    sc.patch(p,lambda s:sc.awake(s).replace("    if (checking() || props()?.overlay) return;\n",DRIVE%(w.home,w.home),1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    w.write("src/old.txt","one\ntwo\nthree\nfour\nfive\nsix\n");git("add","-A");git("commit","-qm","made")
    git("mv","src/old.txt","src/new.txt");git("commit","-qm","renamed")
    w.write("src/new.txt","one\nTWO\nthree\nfour\nfive\nsix\n");git("commit","-qam","second line")
    w.write("src/new.txt","one\nTWO\nthree\nfour\nfive\nSIX\n")
    w.open();time.sleep(3);w.app("do","tab.new",json.dumps({"mod":"md-view","name":"new.txt","space":w.space,"props":{"file":w.repo+"/src/new.txt"}}))
    ok("opened",lambda s:s["view"].startswith("one"))
    tell("history");ok("three versions, across the rename",lambda s:s["n"]==[["second line","src/new.txt"],["renamed","src/new.txt"],["made","src/old.txt"]])
    ok("the newest shows what it changed",lambda s:s["diff"]==[" one","-two","+TWO"," three"," four"," five"])
    if len(sys.argv)>1:time.sleep(1);w.app("shot",os.path.splitext(sys.argv[1])[0]+"-history.png")
    tell("now");ok("against the file now",lambda s:s["diff"]==[" three"," four"," five","-six","+SIX"])
    tell("text");ok("whole version",lambda s:s["text"]=="one\nTWO\nthree\nfour\nfive\nsix\n")
    tell("change");tell_at=time.time();time.sleep(.6);tell("down");ok("the rename changed no text",lambda s:s["at"]==1 and s["note"].startswith("Renamed"))
    tell("down");ok("the oldest: all of it added",lambda s:s["at"]==2 and s["diff"][:2]==["+one","+two"] and len(s["diff"])==6)
    tell("two");ok("two versions, old to new, across the rename",lambda s:s["diff"][:3]==[" one","-two","+TWO"])
    tell("esc");ok("back to the file",lambda s:s["past"] is None)
    tell("blame");ok("each line's commit",lambda s:[b[1] for b in s["blame"]]==["made","second line","made","made","made","Changed since the last commit"] and s["blame"][0][0]=="Ann" and s["rows"][5]=="SIX")
    if len(sys.argv)>1:tell("line1");time.sleep(1.5);w.app("shot",os.path.splitext(sys.argv[1])[0]+"-blame.png")
    tell("reg");time.sleep(2);w.write("src/new.txt","one\nTWO\nthree\nfour\nfive\nSIX\nseven\n");ok("follows an edit",lambda s:len(s["blame"])==7,8)
    tell("esc");time.sleep(.5);tell("history");time.sleep(.5);tell("now");ok("history again, against the file now",lambda s:len(s["n"])==3 and s["diff"][-1:]==["+seven"])
    w.write("src/new.txt","one\nTWO\nthree\nfour\nfive\nSIX\neight\n");ok("a save shows in it",lambda s:s["diff"][-1:]==["+eight"],8)
    git("commit","-qam","third");ok("a commit adds a version",lambda s:[v[0] for v in s["n"]]==["third","second line","renamed","made"],12)
    tell("esc");time.sleep(.5);tell("blame");ok("blame again",lambda s:len(s["blame"])==7)
    tell("line1");time.sleep(.5);tell("open");ok("the commit goes to Review, by its path then",lambda s:s["want"]["mode"]=="commit" and s["want"]["path"]=="src/old.txt")
    e=[x for x in w.app("status").get("errors") or [] if not x.startswith("layout ")];print(e);bad+=len(e)
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
sys.exit(bool(bad))
