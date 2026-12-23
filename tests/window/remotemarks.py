"""The marks in Files of a space on another machine: the kit's hooks are installed there without Herdr (--hooks-only, into a
home folder of the test's own), run as Claude Code runs them, and the Files panel here marks what they noted.

Needs Herdr on this machine and a machine it knows that ssh reaches by the same name. It works in a new folder in that
machine's /tmp. Run by hand: python tests/window/remotemarks.py <machine> [picture.png]"""
import sys,os,time,json,tempfile,subprocess
ROOT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..");sys.path.insert(0,os.path.join(ROOT,"src"));import scenes as sc
ON=sys.argv[1]
def there(script,data=None):
    r=subprocess.run(["ssh","-o","BatchMode=yes",ON,script],input=data or b"",capture_output=True,timeout=40)
    assert r.returncode==0,(r.stdout+r.stderr).decode();return r.stdout.decode()
D=there("mktemp -d /tmp/herdr-kit-test.XXXXXX").strip();assert D.startswith("/tmp/herdr-kit-test.")
f=os.path.realpath(tempfile.mkdtemp(prefix="herdr-kit-scenes-"));w=None;bad=0
def state():
    for x in sorted((x for x in os.listdir(w.home) if x.startswith("st.")),reverse=True):
        try:return json.load(open(w.home+"/"+x,encoding="utf-8"))
        except (ValueError,OSError):pass
    return {}
def ok(label,cond,limit=12):
    global bad;t=time.time()
    while time.time()-t<limit:
        try:
            if cond(state()):print("ok   %-60s %.1f s"%(label,time.time()-t));return
        except (KeyError,TypeError,IndexError):pass
        time.sleep(.1)
    bad+=1;print("FAIL",label,json.dumps(state())[:600])
def wrote(name,tool):
    """A file written there by an agent: the file, then the command its settings.json names, with the event on its input."""
    event=json.dumps({"hook_event_name":"PostToolUse","tool_name":tool,"tool_input":{"file_path":f"{D}/repo/{name}"},"cwd":f"{D}/repo","tool_response":{}})
    there(f"mkdir -p $(dirname {D}/repo/{name}); echo x >> {D}/repo/{name}; HOME={D}/home sh -c '{HOOK}'",event.encode())
try:
    subprocess.run([sys.executable,os.path.join(ROOT,"src","build.py"),"--version","0.0.1","--out",f],check=True,capture_output=True)
    there(f"mkdir -p {D}/home/.claude {D}/repo/src {D}/repo/deep/er; cat > {D}/kit.py; cd {D}/repo; echo a > src/a.txt; git init -q; git add -A; git -c user.name=Ann -c user.email=x@x.invalid commit -qm made",open(f+"/herdr-ide-kit.py","rb").read())
    said=there(f"HOME={D}/home python3 {D}/kit.py install --hooks-only --agent claude");print("ok  " if "Installed." in said else "FAIL","installed there, without Herdr")
    entry=[h for e in json.loads(there(f"cat {D}/home/.claude/settings.json"))["hooks"]["PostToolUse"] for h in e["hooks"]][0];HOOK=" ".join([entry["command"],*entry.get("args",[])])
    wrote("src/a.txt","Edit")
    w=sc.Window(f,None);live=w.home+"/mods/claude-files/"
    sc.patch(live+"repo.js",lambda s:s.replace("export async function homeOf(on) {\n","export async function homeOf(on) {\n  if (on) return '%s/home';\n"%D,1))
    sc.patch(live+"main.js",lambda s:s.replace("this.recentThere(cx);","this.recentThere(cx); { const j = JSON.stringify({ on: this.on, root: this.root, recent: [...this.recent].map(([k, v]) => [k.split('/repo/')[1], v.edit]), open: [...this.folders], reveal: this.revealKey }); if (j !== this.__j) { this.__j = j; cx.spawn(async () => { await __w('%s/st.' + Date.now() + '.json', j, null).catch(() => {}); }); } }"%w.home,1).replace('from "herdr";','from "herdr";\nimport { writeTextFile as __w } from "herdr";',1))
    w.open(D+"/repo",ON)
    ok("the space there is shown",lambda s:s["on"]==ON,20)
    ok("a file changed before is marked",lambda s:["src/a.txt",True] in s["recent"])
    wrote("deep/er/new.txt","Write");ok("a new file is marked",lambda s:["deep/er/new.txt",False] in s["recent"])
    ok("and brought into view, its folders open",lambda s:s["reveal"].endswith("deep/er/new.txt") and "deep/er" in s["open"])
    if len(sys.argv)>2:time.sleep(1.5);w.app("shot",sys.argv[2])
    there(f"HOME={D}/home python3 {D}/kit.py uninstall");left=there(f"find {D}/home/.claude -type f | grep -v /run/ || true").strip();print("ok  " if not left else "FAIL","uninstalled there",left);bad+=bool(left)
    e=w.app("status").get("errors");print(e);bad+=len(e or [])
finally:
    if w:w.close()
    there(f"rm -rf {D}");time.sleep(1);sc.remove(f)
sys.exit(bool(bad))
