"""The viewer's file history and blame: a file that was renamed, each way to show a version, two versions, blame with an
uncommitted line, the hand-over of a commit to Review, and both opened by key on a file selected in the Files panel.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/past.py [picture.png]"""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-"));w=None;n=0;bad=0
# Whose viewer is asked, once two are open: a tab that lost the keyboard speaks too, and may speak last.
who="new.txt"
def state():
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st.")),reverse=True):
        if not x.endswith(who+".json"):continue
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
    global n;n+=1;w.at_home();open(w.home+"/do.tmp","w",encoding="utf-8").write(json.dumps([n,js]));os.replace(w.home+"/do.tmp",w.home+"/do.txt")
def git(*a):subprocess.run(["git","-c","user.name=Ann","-c","user.email=x@x.invalid",*a],cwd=w.repo,capture_output=True,check=True)
ACTS='''({ history: () => togglePast(this, "history", cx), blame: () => togglePast(this, "blame", cx), down: () => pastKey(this, "down", cx), esc: () => pastKey(this, "escape", cx),
  now: () => { this.versionShow = "now"; showVersion(this, cx); }, text: () => { this.versionShow = "text"; showVersion(this, cx); }, change: () => { this.versionShow = "change"; showVersion(this, cx); },
  two: () => { this.versionTo = this.versions[0]; this.versionShow = "change"; showVersion(this, cx); }, reg: () => { const m = shared("md-view") ?? {}; setShared("md-view", { ...m, tabs: { ...(m.tabs ?? {}), [tabKey(props().file, machine())]: panes().find(p => p.mod === "md-view" && p.focused)?.tab ?? focused()?.tab } }); },
  line1: () => { this.blameAt = 0; }, open: () => pastKey(this, "enter", cx) })'''
DRIVE='''
    // Only on the test's own files: a window can come to show a real space.
    if (String(props()?.file).includes("herdr-kit-scenes-")) cx.timer.every(200, cx => { cx.spawn(async cx => { try {
      const s = { ask: shared('md-view.ask') ?? null, file: props().file.split('/').pop(), kb: this.handle.is_focused(), front: focused()?.tab, showDiff: this.showDiff, log: panes().some(p => p.mod === 'history'), past: this.past, note: this.pastNote, n: this.versions?.map(v => [v.subject, v.path]), at: this.versionAt, text: this.pastCode?.value?.() ?? null, view: this.text,
        diff: this.pastDiff?.unified.filter(r => r.kind !== "@").map(r => r.kind + r.text), blame: this.blame?.of.map(c => [c.author, c.subject]), rows: this.blame?.rows.map(r => r.text), want: shared("review")?.want ?? null };
      const j = JSON.stringify(s); if (j !== this.__j) { this.__j = j; await __w('%s/st.' + Date.now() + '.' + s.file + '.json', j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null");
      if (d && d[0] > (globalThis.__done ?? 0)) { globalThis.__done = d[0]; '''+ACTS+'''[d[1]]?.(); cx.notify(); }
    } catch (e) { } }); });
    if (checking() || props()?.overlay) return;
'''
# The Files panel's own key handler, on a row picked as a click picks it.
FILES='''    if (!checking()) cx.timer.every(200, cx => { if (!String(this.root).includes("herdr-kit-scenes-")) return; cx.spawn(async cx => { try {
      const d = JSON.parse(await readTextFile('%s/files.txt') ?? "null"), item = d && this.items?.find(i => !i.note && i.path === d[1]);
      if (item && d[0] > (globalThis.__filesDone ?? 0)) { globalThis.__filesDone = d[0]; this.pick(item.key, item); if (d[2].startsWith('menu-')) setShared('claude-files', { ...(shared('claude-files') ?? {}), ask: { to: this.panelId, id: `${Date.now()}:t`, key: item.key, op: d[2].slice(5) } }); else if (d[2] !== 'pick') this.keys({ key: d[2].split('-')[1], modifiers: { alt: d[2][0] === 'a', control: d[2][0] === 'c' } }, cx); }
    } catch (e) { } }); });
'''
def files(path,key):
    global n;n+=1;w.at_home();open(w.home+"/files.tmp","w",encoding="utf-8").write(json.dumps([n,path,key]));os.replace(w.home+"/files.tmp",w.home+"/files.txt")
try:
    w=sc.Window(f,None);p=w.home+"/mods/md-view/main.js"
    sc.patch(p,lambda s:sc.awake(s).replace("    if (checking() || props()?.overlay) return;\n",DRIVE%(w.home,w.home),1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    sc.patch(w.home+"/mods/claude-files/main.js",lambda s:s.replace("    cx.timer.every(500,",FILES%w.home+"    cx.timer.every(500,",1))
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
    who=".gitignore";files(".gitignore","alt-h");ok("Files, Alt+H on a file: its history",lambda s:s["past"]=="history" and s["n"]==[["x",".gitignore"]] and s["kb"],10)
    files(".gitignore","alt-b");ok("Alt+B on it, its tab open: its blame",lambda s:s["past"]=="blame" and s["blame"][0][1]=="x",10)
    files(".gitignore","alt-b");time.sleep(2);ok("again: it stays",lambda s:s["past"]=="blame")
    ok("the key is used up",lambda s:s["ask"] is None)
    files(".gitignore","ctrl-d");ok("Ctrl+D on it: the diff",lambda s:s["showDiff"] and s["past"] is None,10)
    # Another tab and back, as a click in the tab row does it: the viewer has the keyboard.
    mine=state()["front"];other=next(t["id"] for x in w.app("ls")["spaces"] if x["id"]==w.space for t in x["tabs"] if t["id"]!=mine)
    w.app("do","tab.select",json.dumps({"id":other}));time.sleep(1.5);w.app("do","tab.select",json.dumps({"id":mine}))
    time.sleep(.3);ok("its tab chosen: the keys work",lambda s:s["file"]==".gitignore" and s["front"]==mine and s["kb"],3)
    w.app("do","md-view.history");ok("the command Alt+H sends in the viewer",lambda s:s["file"]==".gitignore" and s["past"]=="history",5)
    files(".gitignore","menu-diff");ok("menu: Diff with last commit",lambda s:s["showDiff"] and s["past"] is None,10)
    files(".gitignore","menu-blame");ok("menu: Blame",lambda s:s["past"]=="blame",10)
    files("src","pick");time.sleep(.5);w.app("do","claude-files.history");ok("the command Alt+H sends in Files, on a folder: the History tab",lambda s:s["log"],10)
    files(".gitignore","menu-review");ok("menu: Uncommitted in Review",lambda s:s["want"]["mode"]=="local" and s["want"]["path"]==".gitignore",10)
    e=[x for x in w.app("status").get("errors") or [] if not x.startswith("layout ")];print(e);bad+=len(e)
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
sys.exit(bool(bad))
