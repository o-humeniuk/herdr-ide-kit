"""The marks in Files and the list in Review right after an edit, a commit, a checkout, a delete and a new .gitignore.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/marks.py"""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=tempfile.mkdtemp(prefix="herdr-kit-scenes-");w=None
OUT="cx.spawn(async () => { await __w('%s/%s.' + Date.now() + '.json', JSON.stringify(%s)).catch(() => {}); });"
def last(n):
    L=sorted(x for x in os.listdir(w.home) if x.startswith(n+".") and x.endswith(".json"))
    try:return json.load(open(w.home+"/"+L[-1],encoding="utf-8"))
    except (IndexError,ValueError,OSError):return None
def wait(label,n,ok,limit):
    t=time.time()
    while time.time()-t<limit:
        v=last(n)
        if v is not None and ok(v):print("ok   %-46s %.1f s"%(label,time.time()-t));return
        time.sleep(.05)
    print("FAIL",label,str(last(n))[:300])
git=lambda *a:subprocess.run(["git","-c","user.name=x","-c","user.email=x@x.invalid",*a],cwd=w.repo,capture_output=True,check=True)
try:
    w=sc.Window(f,None);h=w.home+"/mods/"
    sc.patch(h+"claude-files/main.js",lambda s:s.replace("        this.marks = marks; this.error = null;","        this.marks = marks; this.error = null; "+OUT%(w.home,"marks","[this.repo?.branch, Object.entries(marks).map(([k, v]) => k.split('/repo/')[1] + ' ' + JSON.stringify(v))]"),1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    sc.patch(h+"review/main.js",lambda s:s.replace("        this.group();\n        // The diff on show","        "+OUT%(w.home,"review","files.map(f => [f.path, f.add, f.del])")+"\n        this.group();\n        // The diff on show",1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    sc.patch(h+"review/main.js",lambda s:s.replace("            this.streamDiffs.set(file.path, { ...got, tag });","            this.streamDiffs.set(file.path, { ...got, tag }); "+OUT%(w.home,"scroll","[file.path, got.view?.unified.filter(r => r.kind === '+').map(r => r.text)]"),1))
    w.open();time.sleep(4);names=lambda v:[x.split(" ")[0] for x in v[1]]
    w.write("src/f1.txt","more\n","a");wait("tracked file edited","marks",lambda v:names(v)==["src/f1.txt"],3)
    w.app("do","tab.new",json.dumps({"mod":"review","name":"Review","space":w.space,"props":{"space":w.space}}))
    wait("Review lists it","review",lambda v:v==[["src/f1.txt",1,0]],10)
    wait("one scroll reads it","scroll",lambda v:v==["src/f1.txt",["more"]],6)
    open(w.repo+"/src/f1.txt","w",newline="").write("line\n"*20+"mire\n");wait("one scroll: the same line again (counts are the same)","scroll",lambda v:v==["src/f1.txt",["mire"]],20)
    w.write("src/f1.txt","more\n","a");wait("Review: edited again (status is the same)","review",lambda v:v==[["src/f1.txt",2,0]],18)
    git("commit","-qam","y");wait("commit clears the marks","marks",lambda v:names(v)==[],3);wait("Review empty after it","review",lambda v:v==[],18)
    git("checkout","-qb","other");wait("branch name follows","marks",lambda v:v[0]=="other",3)
    os.remove(w.repo+"/src/f2.txt");wait("deleted file","marks",lambda v:names(v)==["src/f2.txt"],3)
    git("checkout","-q","--","src/f2.txt");wait("restored","marks",lambda v:names(v)==[],3)
    w.write(".gitignore","");wait(".gitignore emptied: target/ shows","marks",lambda v:any(n.startswith("target/") for n in names(v)),4)
    w.write("target/new.txt","x");wait("a file there counts now","marks",lambda v:"target/new.txt" in names(v),4)
    print(w.app("status").get("errors"))
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
