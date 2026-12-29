"""The search dialogs: the selected row beside a hovered one, Find usages leaving the person's options as they were, and
what an empty result says.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/search.py [picture.png]
With a picture's name it also draws one more row of each list as if under the mouse, for the pictures only."""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-"));w=None;n=0;bad=0;pic=os.path.splitext(sys.argv[1])[0] if len(sys.argv)>1 else None
def state():
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st.")),reverse=True):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
    return {}
def ok(label,cond,limit=8):
    global bad;t=time.time()
    while time.time()-t<limit:
        try:
            if cond(state()):print("ok  ",label);return
        except (KeyError,TypeError,IndexError):pass
        time.sleep(.1)
    bad+=1;print("FAIL",label,json.dumps(state())[:700])
def tell(to,what,arg=None):
    global n;n+=1;w.at_home();open(w.home+"/do.tmp","w",encoding="utf-8").write(json.dumps([n,to,what,arg]));os.replace(w.home+"/do.tmp",w.home+"/do.txt")
def shot(name):
    if pic:time.sleep(1);w.app("shot",pic+"-"+name+".png")
def dialog(name):w.app("do","mod.open",json.dumps({"name":name}))
# Every open dialog writes its state and takes the test's orders, only on a search in the test's own folder.
DRIVE='''    if (!checking()) cx.timer.every(100, cx => { if (!String(this.where?.cwd).includes("herdr-kit-scenes-")) return; cx.spawn(async cx => { try {
      const t = theme(), s = { mode: MODE, id: (this.__id ??= Date.now()), query: this.query, cased: this.cased, word: this.word, regex: this.regex, n: this.rows().length, at: this.at, done: !this.searching && !this.state && (MODE !== "text" || Boolean(this.searched)), bad: Boolean(this.bad),
        picking: this.picking, folders: this.choices.length, says: this.narrowed?.() ?? null, saved: shared("file-find.last") ?? null, selected: t.selected, hover: t.hover, page: t.background };
      const j = JSON.stringify(s); if (j !== this.__j) { this.__j = j; await __w('%s/st.' + Date.now() + '.json', j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null");
      if (d && d[1] === MODE && d[0] > (globalThis.__searchDone ?? 0)) { globalThis.__searchDone = d[0];
        ({ type: () => { this.input.set_value(d[3]); if (this.query !== d[3]) { this.query = d[3]; this.search(cx); } }, own: () => { for (const k of ["cased", "word", "regex"]) if (this[k] !== d[3].includes(k)) this.toggle(k, cx); },
          toggle: () => this.toggle(d[3], cx), down: () => this.move(1), pick: () => this.pick(cx), close: () => this.close() })[d[2]]?.(); cx.notify(); }
    } catch (e) { } }); });
'''
# In the viewer: Find usages, as Alt+F7 calls it with the caret on a name.
VIEWER='''    if (!checking() && String(props()?.file).includes("herdr-kit-scenes-")) cx.timer.every(100, cx => { cx.spawn(async () => { try {
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null");
      if (d && d[1] === "viewer" && d[0] > (globalThis.__usagesDone ?? 0)) { globalThis.__usagesDone = d[0]; findUsages(props().file, d[3], 0, "", null); }
    } catch (e) { } }); });
    if (checking() || props()?.overlay) return;
'''
# A row of the Files panel picked as a click picks it, and its menu's "Find in files here".
FILES='''    if (!checking()) cx.timer.every(200, cx => { if (!String(this.root).includes("herdr-kit-scenes-")) return; cx.spawn(async cx => { try {
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null"), item = d && d[1] === "files" && this.items?.find(i => !i.note && i.path === d[3]);
      if (item && d[0] > (globalThis.__filesDone ?? 0)) { globalThis.__filesDone = d[0]; this.pick(item.key, item); if (d[2] !== "pick") setShared('claude-files', { ...(shared('claude-files') ?? {}), ask: { to: this.panelId, id: `${Date.now()}:t`, key: item.key, op: d[2] } }); cx.notify(); }
    } catch (e) { } }); });
'''
def apart(a,b):return sum((int(a[i:i+2],16)-int(b[i:i+2],16))**2 for i in (1,3,5))**.5
OFF={"cased":False,"word":False,"regex":False}
def saved(s,**on):return {k:s["saved"][k] for k in OFF}=={**OFF,**on}
def shows(s,**on):return {k:s[k] for k in OFF}=={**OFF,**on}
try:
    w=sc.Window(f,None);write='from "herdr";\nimport { writeTextFile as __w } from "herdr";'
    for m in ("file-find","text-find","recent-files"):
        sc.patch(w.home+"/mods/"+m+"/main.js",lambda s:s.replace("    this.input.focus();\n    cx.timer.after(600",DRIVE%(w.home,w.home)+"    this.input.focus();\n    cx.timer.after(600",1).replace('from "herdr";',write,1))
        # The third row as if under the mouse.
        if pic:sc.patch(w.home+"/mods/"+m+"/main.js",lambda s:s.replace(".when(i === this.at, el => el.bg(t.selected))",".when(i === this.at, el => el.bg(t.selected)).when(i === 2, el => el.bg(t.hover))"))
    sc.patch(w.home+"/mods/md-view/main.js",lambda s:sc.awake(s).replace("    if (checking() || props()?.overlay) return;\n",VIEWER%w.home,1))
    sc.patch(w.home+"/mods/claude-files/main.js",lambda s:s.replace("    cx.timer.every(500,",FILES%w.home+"    cx.timer.every(500,",1))
    if pic:
        sc.patch(w.home+"/mods/claude-files/main.js",lambda s:s.replace("rounded(7).cursor_pointer()","rounded(7).cursor_pointer().when(item.path === 'code/B.java', el => el.bg(t.hover))"))
        sc.patch(w.home+"/mods/history/main.js",lambda s:s.replace(".when(picked, el => el.bg(t.selected))",".when(picked, el => el.bg(t.selected)).when(i === 2, el => el.bg(t.hover))",1))
        sc.patch(w.home+"/mods/review/main.js",lambda s:s.replace(".when(sel, el => el.bg(t.selected))",".when(sel, el => el.bg(t.selected)).when(r.name === 'C.java', el => el.bg(t.hover))",1).replace("this.store.files === true","true"))
    w.write("code/A.java","class A {\n  String getName() { return name; }\n  String getNames() { return names; }\n  // getname\n}\n")
    for x in "BCDE":w.write("code/%s.java"%x,"class %s {\n  int size() { return 0; }\n}\n"%x)
    def git(*a):subprocess.run(["git","-c","user.name=Ann","-c","user.email=x@x.invalid",*a],cwd=w.repo,capture_output=True,check=True)
    git("add","-A");git("commit","-qm","code")
    for i in range(4):w.write("code/B.java","// %d\n"%i,"a");git("commit","-qam","change %d"%i)
    for x in "BCD":w.write("code/%s.java"%x,"// edited\n","a")
    w.open();time.sleep(3)
    dialog("text-find");tell("text","type","getName");tell_own=lambda *on:(tell("text","own",list(on)),time.sleep(.6))
    ok("Find in files opens",lambda s:s["mode"]=="text")
    tell_own();tell("text","type","getName");ok("no option: three lines",lambda s:s["query"]=="getName" and s["done"] and shows(s) and s["n"]==3 and saved(s))
    ok("the selected row is not the hovered one",lambda s:apart(s["selected"],s["hover"])>=15 and apart(s["selected"],s["page"])>apart(s["hover"],s["page"]),1)
    shot("text")
    if pic:tell("text","pick");ok("the folders",lambda s:s["picking"] and s["folders"]);shot("folders");tell("text","pick")
    tell("text","close");time.sleep(.5);w.app("do","tab.new",json.dumps({"mod":"md-view","name":"A.java","space":w.space,"props":{"file":w.repo+"/code/A.java"}}));time.sleep(3)
    was=state()["id"];tell("viewer","usages","getName");ok("Find usages: Words and Match case, one line",lambda s:s["id"]!=was and s["query"]=="getName" and s["done"] and shows(s,cased=True,word=True) and s["n"]==1)
    ok("they are not saved as the person's own",lambda s:saved(s) and s["saved"]["query"]=="getName",2)
    tell("text","type","getNam");ok("nothing found: it names the options and their keys",lambda s:s["query"]=="getNam" and s["done"] and s["n"]==0 and s["says"]=="Match case (Alt+C) and Words (Alt+W) are on: turn them off to find more");shot("nothing")
    tell("text","close");time.sleep(.5);was=state()["id"];dialog("text-find");ok("the next search has the person's options",lambda s:s["id"]!=was and shows(s))
    tell("text","close");time.sleep(.5);was=state()["id"];tell("files","find-text","code");ok("Find in files here too",lambda s:s["id"]!=was and shows(s))
    tell("text","type","getNam");ok("and finds all three",lambda s:s["query"]=="getNam" and s["done"] and s["n"]==3)
    tell_own("word");tell("text","type","getNam");ok("their own Words is saved",lambda s:s["done"] and s["n"]==0 and saved(s,word=True) and s["says"]=="Words (Alt+W) is on: turn it off to find more")
    tell("text","close");time.sleep(.5);was=state()["id"];tell("files","find-text","code");ok("and there in Find in files here",lambda s:s["id"]!=was and shows(s,word=True))
    tell("text","close");time.sleep(.5);was=state()["id"];tell("viewer","usages","getName");ok("Find usages again",lambda s:s["id"]!=was and s["done"] and shows(s,cased=True,word=True) and saved(s,word=True))
    tell("text","toggle","word");ok("Words switched off there: that one is saved, Match case is not",lambda s:s["done"] and shows(s,cased=True) and saved(s))
    tell("text","own",["regex"]);time.sleep(.3);tell("text","type","get(");ok("a broken expression is no empty result",lambda s:s["bad"] and s["n"]==0 and not s["says"]);shot("regex")
    tell("text","own",[]);time.sleep(.3);tell("text","type","zzzz");ok("nothing, and no option on: nothing to name",lambda s:s["query"]=="zzzz" and s["done"] and s["n"]==0 and s["says"]=="" and shows(s))
    tell("text","close");time.sleep(.5);dialog("file-find");tell("file","type","java");ok("Find file",lambda s:s["mode"]=="file" and s["n"]>=5);tell("file","down");ok("the next row",lambda s:s["at"]==1);shot("file");tell("file","close")
    if pic:
        time.sleep(.5);tell("files","toggle","code");time.sleep(1.5);tell("files","pick","code/A.java");time.sleep(1);shot("files")
        w.app("do","tab.new",json.dumps({"mod":"history","name":"History","space":w.space,"props":{"space":w.space}}));time.sleep(3);shot("history")
        w.app("do","tab.new",json.dumps({"mod":"review","name":"Review","space":w.space,"props":{"space":w.space}}));time.sleep(5);shot("review")
    e=[x for x in w.app("status").get("errors") or [] if not x.startswith("layout ")];print(e);bad+=len(e)
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
sys.exit(bool(bad))
