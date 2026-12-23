"""The sidebar's branch and ahead/behind after git commands, and that `git add` costs it no run of git.

Needs Herdr on this machine: it opens a second window with a home of its own. Run by hand: python tests/window/sidebar.py"""
import sys,os,time,json,tempfile,subprocess;sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"));import scenes as sc
f=tempfile.mkdtemp(prefix="herdr-kit-scenes-");w=None
git=lambda *a,c=None:subprocess.run(["git","-c","user.name=x","-c","user.email=x@x.invalid",*a],cwd=c or w.repo,capture_output=True,check=True)
def info():
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("g.")),reverse=True):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
def wait(label,cond,limit=5):
    t=time.time()
    while time.time()-t<limit:
        i=info()
        if i and cond(i):print("ok   %-40s %.1f s"%(label,time.time()-t));return
        time.sleep(.05)
    print("FAIL",label,info())
def side():return w.counts()[0]["Herdr's sidebar"]
try:
    w=sc.Window(f,None)
    sc.patch(w.home+"/mods/ide-side/spaces.js",lambda s:s.replace("      this.git[key] = info;","      this.git[key] = info; if (/scenes-/.test(key)) __w('%s/g.' + Date.now() + '.json', JSON.stringify(info), null).catch(() => {});"%w.home,1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    up=f.replace("\\","/")+"/up.git";git("clone","-q","--bare",w.repo,up);git("remote","add","origin",up);git("fetch","-q");b=subprocess.run(["git","branch","--show-current"],cwd=w.repo,capture_output=True,text=True).stdout.strip();git("branch","-q","-u","origin/"+b)
    w.open();wait("branch shown",lambda i:i["branch"]==b and i["ahead"]==0,8);time.sleep(3)
    n=side();w.write("src/f1.txt","x");git("add","-A");time.sleep(3);print("git add:",side()-n,"runs of the sidebar")
    git("commit","-qm","y");wait("commit: 1 ahead",lambda i:i["ahead"]==1)
    git("push","-q");wait("push: 0 ahead",lambda i:i["ahead"]==0)
    git("checkout","-qb","other");wait("branch",lambda i:i["branch"]=="other")
    git("checkout","-q",b);wait("back",lambda i:i["branch"]==b);git("reset","-q","--hard","HEAD~1");wait("reset: 1 behind",lambda i:i["behind"]==1)
    git("pack-refs","--all");git("pull","-q");wait("pull after pack-refs",lambda i:i["behind"]==0);print(w.app("status").get("errors"))
finally:
    if w:w.close()
    time.sleep(1);sc.remove(f)
