"""Unsaved edits in the viewer: closed by key, offered again, restored, asked for by the tab row's X, saved, and a file that changed meanwhile.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/drafts.py"""
import sys,os,time,json,tempfile;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=tempfile.mkdtemp(prefix="herdr-kit-scenes-");w=None
def state():
    L=sorted(x for x in os.listdir(w.home) if x.startswith("st.") and x.endswith(".json"))
    for x in reversed(L):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
    return {}
def ok(label,cond,limit=6):
    t=time.time()
    while time.time()-t<limit:
        if cond(state()):print("ok  ",label);return True
        time.sleep(.1)
    print("FAIL",label,state());return False
def tell(js):
    global n;n+=1;open(w.home+"/do.txt","w",encoding="utf-8").write(json.dumps([n,js]))
n=0
try:
    w=sc.Window(f,None);h=w.home+"/mods/"
    drive='''
    cx.timer.every(200, cx => { cx.spawn(async cx => { try {
      const s = { ed: this.editing, dirty: this.dirty, draft: this.draft?.text ?? null, ask: this.asking, conflict: this.conflict, text: this.code?.value?.() ?? this.text, at: this.madeAt };
      const j = JSON.stringify(s); if (j !== this.__j) { this.__j = j; await __w('%s/st.' + Date.now() + '.json', j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null");
      if (d && d[0] > (globalThis.__done ?? 0)) { globalThis.__done = d[0]; ({ edit: () => startEdit(this, cx), type: () => { this.code.set_selected_range({ start: 0, end: this.code.value().length }); this.code.replace(d[1].slice(5)); }, save: () => save(this, cx), restore: () => restoreDraft(this, cx), reg: () => { const m = shared("md-view") ?? {}; setShared("md-view", { ...m, tabs: { ...(m.tabs ?? {}), [tabKey(props().file, machine())]: d[1].slice(4) } }); this.flagEditing(); }, x: () => setShared("md-view.close", { tab: shared("md-view.unsaved") && Object.keys(shared("md-view.unsaved")).find(k => shared("md-view.unsaved")[k]), at: Date.now() }) })[d[1].split(" ")[0]]?.(); cx.notify(); }
    } catch (e) { } }); });
    if (checking() || props()?.overlay) return;
'''%(w.home,w.home)
    sc.patch(h+"md-view/main.js",lambda s:sc.awake(s).replace("    if (checking() || props()?.overlay) return;\n",drive,1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    w.write("src/a.txt","one\n");p=w.repo+"/src/a.txt"
    def view():return w.app("do","tab.new",json.dumps({"mod":"md-view","name":"a.txt","space":w.space,"props":{"file":p}}))
    w.open();time.sleep(3)
    r=view();ok("opened",lambda s:s.get("text")=="one\n");tell("edit");ok("editing",lambda s:s.get("ed"))
    tell("type two\n");ok("dirty",lambda s:s.get("dirty"));time.sleep(1.2)
    a=state().get("at");w.app("do","tab.close",json.dumps({"id":r.get("tab"),"confirmed":True}));time.sleep(.5);r=view()
    ok("draft offered after the tab was closed",lambda s:s.get("draft")=="two\n" and s.get("at")!=a);tell("restore");ok("restored, still unsaved",lambda s:s.get("ed") and s.get("dirty") and s.get("text")=="two\n")
    tell("reg "+r["tab"]);time.sleep(1);tell("x");ok("the tab row's X asks",lambda s:s.get("ask")=="close")
    tell("save");ok("saved",lambda s:not s.get("dirty") and open(p).read()=="two\n")
    tell("type three\n");ok("dirty again",lambda s:s.get("dirty"));time.sleep(1.2);a=state().get("at");w.app("do","tab.close",json.dumps({"id":r.get("tab"),"confirmed":True}));w.write("src/a.txt","agent\n");time.sleep(.5);r=view()
    ok("draft offered, file changed",lambda s:s.get("draft")=="three\n" and s.get("text")=="agent\n" and s.get("at")!=a);tell("restore");ok("restored",lambda s:s.get("ed"));tell("save");ok("the save asks, nothing overwritten",lambda s:s.get("conflict") and open(p).read()=="agent\n")
    print(w.app("status").get("errors"))
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
