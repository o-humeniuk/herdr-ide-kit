"""The viewer on a file of another machine: an edit saved there (letters of every size, the mode and a link kept), a file that
changed meanwhile, one of the largest size, a declaration, a stack frame, blame and a review note.

Needs Herdr on this machine and a machine it knows that ssh reaches by the same name. It works in a new folder in that
machine's /tmp. Run by hand: python tests/window/remote.py <machine>"""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
ON=sys.argv[1]
def there(script):
    r=subprocess.run(["ssh","-o","BatchMode=yes",ON,"sh -s"],input=script.encode(),capture_output=True,timeout=30)
    assert r.returncode==0,r.stderr.decode();return r.stdout.decode()
D=there("mktemp -d /tmp/herdr-kit-test.XXXXXX").strip();assert D.startswith("/tmp/herdr-kit-test.")
f=os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-"));w=None;n=0;bad=0
def state():
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st.")),reverse=True):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
    return {}
def ok(label,cond,limit=10):
    global bad;t=time.time()
    while time.time()-t<limit:
        try:
            if cond(state()):print("ok   %-60s %.1f s"%(label,time.time()-t));return
        except (KeyError,TypeError,IndexError):pass
        time.sleep(.1)
    bad+=1;print("FAIL",label,ascii(json.dumps(state()))[-500:])
def tell(op,arg=None):
    global n;n+=1;open(w.home+"/do.tmp","w",encoding="utf-8").write(json.dumps([n,op,arg]));os.replace(w.home+"/do.tmp",w.home+"/do.txt")
DRIVE='''
    cx.timer.every(200, cx => { cx.spawn(async cx => { try {
      if (!props()?.file?.endsWith("Main.java") && !props()?.file?.endsWith("link.txt")) return;
      const s = { file: props().file, ed: this.editing, dirty: this.dirty, conflict: this.conflict, said: this.said, n: this.text?.length, text: this.text?.slice(0, 200), blame: this.blame?.of.length, tabs: Object.keys(shared("md-view")?.tabs ?? {}) };
      if (s.said) (globalThis.__said ??= []).push(s.said); s.all = [...new Set(globalThis.__said ?? [])];
      const j = JSON.stringify(s); if (j !== this.__j) { this.__j = j; await __w('%s/st.' + Date.now() + '.json', j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null");
      if (d && d[0] > (globalThis.__done ?? 0)) { globalThis.__done = d[0]; const a = d[2];
        ({ edit: () => startEdit(this, cx), type: () => { this.code.set_selected_range({ start: 0, end: this.code.value().length }); this.code.replace(typeof a === "number" ? "0123456789abcdeé\\n".repeat(a) : a); }, save: () => save(this, cx), anyway: () => save(this, cx, true), stop: () => stopEdit(this, cx),
          decl: () => { const at = this.text.indexOf(a); this.code.set_selected_range({ start: at + 1, end: at + 1 }); this.declaration(cx); }, blame: () => togglePast(this, "blame", cx),
          note: () => { this.noting = { from: 1, to: 1 }; this.noteInput.set_value("check"); this.saveNote(cx); } })[d[1]]?.(); cx.notify(); }
    } catch (e) { this.said = String(e); } }); });
    if (checking() || props()?.overlay) return;
'''
TEXT="ключ é 漢字 😀 $HOME `x` \\n %s 'q' \"d\"\n\ttab\n"
QUOTES="'\"\\"*12000+"\n"
try:
    there(f"""cd {D}; mkdir -p src/a/b; printf 'one\\n' > real.txt; chmod 640 real.txt; ln -s real.txt link.txt
printf 'package a;\\nimport a.b.Other;\\nclass Main {{ Other o; }}\\n// at a.b.Other.go(Other.java:4)\\n' > src/a/Main.java; printf 'package a.b;\\n\\npublic class Other {{\\n  void go() {{}}\\n}}\\n' > src/a/b/Other.java
git init -q; git add -A; git -c user.name=Ann -c user.email=x@x.invalid commit -qm made""")
    w=sc.Window(f,None);sc.patch(w.home+"/mods/md-view/main.js",lambda s:sc.awake(s).replace("    if (checking() || props()?.overlay) return;\n",DRIVE%(w.home,w.home),1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    def view(name):return w.app("do","tab.new",json.dumps({"mod":"md-view","name":os.path.basename(name),"space":w.space,"props":{"file":D+"/"+name,"on":ON}}))["tab"]
    w.open();time.sleep(3);t=view("link.txt");ok("a file there opened",lambda s:s["text"]=="one\n")
    tell("edit");ok("editing",lambda s:s["ed"]);tell("type",TEXT);ok("typed",lambda s:s["dirty"]);tell("save");ok("saved",lambda s:not s["dirty"])
    got=there(f"cat {D}/real.txt; echo ===; stat -c %a {D}/real.txt; readlink {D}/link.txt; ls /tmp | grep -c herdr-kit-edit || true").split("===\n")
    print("ok  " if got==[TEXT,"640\nreal.txt\n0\n"] else "FAIL","the same text, mode and link, nothing left behind");bad+=got!=[TEXT,"640\nreal.txt\n0\n"]
    there(f"echo agent > {D}/real.txt");tell("type","mine\n");time.sleep(.5);tell("save");ok("changed there: not overwritten",lambda s:s["conflict"]);bad+=there(f"cat {D}/real.txt")!="agent\n"
    tell("anyway");ok("saved anyway",lambda s:not s["dirty"] and not s["conflict"]);bad+=there(f"cat {D}/real.txt")!="mine\n"
    tell("type",QUOTES);time.sleep(.5);tell("save");ok("many quotes",lambda s:not s["dirty"] and s["text"]==QUOTES[:200],15);bad+=there(f"cat {D}/real.txt")!=QUOTES
    tell("type",24000);time.sleep(1);b=time.time();tell("save");ok("24,000 lines saved",lambda s:not s["dirty"] and s["n"]>380000,20);bad+=there(f"wc -l < {D}/real.txt").strip()!="24000"
    there(f"chmod 400 {D}/real.txt");tell("type","no\n");time.sleep(.5);tell("save");ok("a read-only file says so",lambda s:any("read-only" in x for x in s["all"]))
    tell("stop");time.sleep(.5);w.app("do","tab.close",json.dumps({"id":t,"confirmed":True}))
    view("src/a/Main.java");ok("a class there",lambda s:s["file"].endswith("Main.java") and s["n"])
    tell("blame");ok("blame",lambda s:s["blame"]==4);tell("blame");time.sleep(.5)
    tell("note");ok("a review note",lambda s:any(x.startswith("Note added") for x in s["all"]))
    key=f"{ON}|{D}/src/a/b/Other.java".lower()
    tell("decl","Other o");ok("the declaration of an imported class",lambda s:any("Other.java:3" in x for x in s["all"]))
    ok("opened there",lambda s:any(ON in k and k.endswith("other.java") for k in s["tabs"]))
    e=w.app("status").get("errors");print(e);bad+=len(e or [])
finally:
    if w:w.close()
    there(f"rm -rf {D}");time.sleep(1);sc.remove(f)
sys.exit(bool(bad))
