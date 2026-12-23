"""Review's pull request mode: a branch another clone pushed, fetched and compared with its target, without checking it out;
a push to it, another target, a name that does not exist.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/pullrequest.py [picture.png]"""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-"));w=None;n=0;bad=0
def state():
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st.")),reverse=True):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
    return {}
def ok(label,cond,limit=8):
    global bad;t=time.time()
    while time.time()-t<limit:
        try:
            if cond(state()):print("ok   %-60s %.1f s"%(label,time.time()-t));return
        except (KeyError,TypeError,IndexError):pass
        time.sleep(.1)
    bad+=1;print("FAIL",label,json.dumps(state())[:700])
def tell(js):
    global n;n+=1;open(w.home+"/do.tmp","w",encoding="utf-8").write(json.dumps([n,js]));os.replace(w.home+"/do.tmp",w.home+"/do.txt")
def git(*a,c=None):return subprocess.run(["git","-c","user.name=Ann","-c","user.email=x@x.invalid",*a],cwd=c or w.repo,capture_output=True,check=True,text=True).stdout.strip()
DRIVE='''
    cx.timer.every(200, cx => { cx.spawn(async cx => { try {
      const s = { say: this.scope ? this.sentence() : "", mode: this.scope?.mode, err: this.error, loading: this.loading, files: this.files.map(f => [f.path, f.status, f.add, f.del]), key: this.key(), branches: this.branches?.map(b => b.name), view: this.stream() ? "stream" : "one" };
      const j = JSON.stringify(s); if (j !== this.__j) { this.__j = j; await __w('%s/st.' + Date.now() + '.json', j, null).catch(() => {}); }
      const d = JSON.parse(await readTextFile('%s/do.txt') ?? "null");
      if (d && d[0] > (globalThis.__done ?? 0)) { globalThis.__done = d[0]; if (d[1] === "list") { this.openMenu = () => {}; await this.openBranches(cx); } else this.setBase("pr", d[1], cx); cx.notify(); }
    } catch (e) { } }); });
'''
try:
    w=sc.Window(f,None);p=w.home+"/mods/review/main.js"
    a="    this.handle.focus();\n    // The space this tab belongs to"
    def patch(s):
        assert a in s
        s=sc.awake(s).replace(a,DRIVE%(w.home,w.home)+a,1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1)
        return s if "readTextFile" in s.split('from "herdr"')[0] else s.replace('writeTextFile as __w }','writeTextFile as __w, readTextFile }',1)
    sc.patch(p,patch)
    main=git("branch","--show-current");up=f+"/up.git";git("clone","-q","--bare",w.repo,up);git("remote","add","origin",up);git("fetch","-q");git("remote","set-head","origin",main)
    other=f+"/other";git("clone","-q",up,other,c=f);git("checkout","-qb","feat/x",c=other)
    def commit(name,text,c=other):open(c+"/"+name,"a",newline="\n").write(text);git("add","-A",c=c);git("commit","-qm",name,c=c)
    commit("x.txt","1\n2\n");git("push","-q","origin","feat/x",c=other)
    # The target goes on after the branch left it: that is not the pull request's change.
    git("checkout","-q",main,c=other);commit("later.txt","n\n");git("push","-q","origin",main,c=other)
    w.open();time.sleep(3);w.app("do","tab.new",json.dumps({"mod":"review","name":"Review","space":w.space,"props":{"space":w.space}}))
    ok("Review opened",lambda s:s["mode"]);tell("feat/x")
    ok("fetched and listed, its own change only",lambda s:s["files"]==[["x.txt","A",2,0]] and s["say"].startswith("feat/x into %s: 1 commit"%main))
    ok("notes are kept for that branch",lambda s:s["key"].endswith("feat/x"))
    if len(sys.argv)>1:time.sleep(1);w.app("shot",sys.argv[1])
    git("checkout","-q","feat/x",c=other);commit("x.txt","3\n");git("push","-q","origin","feat/x",c=other);tell("feat/x")
    ok("fetched again after a push",lambda s:s["files"]==[["x.txt","A",3,0]])
    git("push","-q","origin","feat/x:refs/heads/release",c=other);commit("y.txt","y\n");git("push","-q","origin","feat/x",c=other);tell("release...origin/feat/x")
    ok("another target",lambda s:s["files"]==[["y.txt","A",1,0]] and "into release" in s["say"])
    tell("list");ok("the menu's branches",lambda s:"origin/feat/x" in s["branches"] and "origin/release" in s["branches"] and "origin/HEAD" not in s["branches"])
    tell("nothing/here");ok("no such branch",lambda s:s["err"] and "nothing/here" in s["err"])
    tell("--upload-pack=x");ok("an option is no branch",lambda s:s["err"] and s["err"].startswith("Not a branch name"))
    print("ok  " if git("branch","--show-current")==main and git("status","--porcelain")=="" else "FAIL","the work tree was not touched")
    e=w.app("status").get("errors");print(e);bad+=len(e or [])
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
sys.exit(bool(bad))
