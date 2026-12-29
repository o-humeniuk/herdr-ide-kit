#!/usr/bin/env python3
"""Herdr IDE kit: an IDE-like file workflow for the Herdr desktop app (herdr-app) used with Claude Code and Codex.

  python herdr-ide-kit.py status              what is installed here
  python herdr-ide-kit.py install --dry-run   what an install would change, changing nothing
  python herdr-ide-kit.py install             install or update
  python herdr-ide-kit.py install --worker    also download the optional worker for faster file search (Windows)
  python herdr-ide-kit.py install --hooks-only  on a machine Herdr reaches over ssh: the agents' hooks, nothing of Herdr
  python herdr-ide-kit.py uninstall           put things back

Everything it replaces is first copied to <herdr home>/herdr-ide-kit-backup/<time>/.
The files it installs are carried at the end of this script, in the lines that start with "#KIT ".
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request

VERSION = "@VERSION@"
TESTED = "herdr-app 0.1.21, Windows 11"
MODS = ["md-view", "claude-files", "file-find", "text-find", "recent-files", "claude-usage", "review", "stack-frame", "send-output", "agents-overview", "history"]
# The dialogs: never a panel of the layout.
DIALOGS = ("file-find", "text-find", "recent-files", "claude-usage", "review", "stack-frame", "send-output", "agents-overview", "history")
# The usage chip sits in the tab row, the sidebar runs less git, and the pane header says less. Those three are Herdr's own
# mods: the kit makes copies of them, with these text patches.
TABS_COPY = "ide-tabs"
TABS_PATCHES = [
    # A click on a file's tab gives the viewer the keyboard, also when the tab was in front. Not the second click of two,
    # which renames the tab. Only a viewer on screen hears the command: sent to none, Herdr shows an error.
    ('          else run("tab.select", { id: c.id });\n',
     '          else {\n            const inTab = panes().filter(p => p.tab === c.id);\n'
     '            const viewer = c.active && inTab.length > 0 && inTab.every(p => p.mod === "md-view" && !p.terminal);\n'
     '            run("tab.select", { id: c.id });\n'
     '            if (viewer && Date.now() - (this.clickedAt ?? 0) > 500) run("md-view.tab");\n            this.clickedAt = Date.now();\n          }\n'),
    ('} from "./sidebar.js";\n',
     '} from "./sidebar.js";\nimport { usageStart, usageWidth, usageChip } from "./chip.js";\n'),
    ('    this.widths = new Map();\n    this.edges = { left: [], right: [] };\n  }\n',
     '    this.widths = new Map();\n    this.edges = { left: [], right: [] };\n    usageStart(cx);\n  }\n'),
    ('    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;\n',
     '    // The usage chip gets what the tabs and the panel buttons leave: it drops its bars, then goes itself,\n'
     '    // before a tab has to be hidden. The tabs as measured last; one not measured yet counts 120 px.\n'
     '    const tabsNeed = shown.reduce((n, tab) => n + (this.widths.get(tab.id) ?? 120), 0) + 24\n'
     '      + (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0);\n'
     '    const usageW = usageWidth(rowWidth - left - right - restore - captionWidth - 28 - Math.max(260, tabsNeed));\n'
     '    const tabRoom = rowWidth - left - right - restore - captionWidth - 28 - usageW;\n'),
    ('        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files",',
     '        .when(usageW > 0, el => el.child(usageChip(usageW, t, stop)))\n'
     '        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files",'),
    # The ✕ of a viewer with unsaved edits: the viewer asks.
    ('cx.stop_propagation(); run("tab.close", { id: c.id }); }',
     'cx.stop_propagation(); if (shared("md-view.unsaved")?.[c.id]) setShared("md-view.close", { tab: c.id, at: Date.now() }); else run("tab.close", { id: c.id }); }'),
]
# Right under the tab, which shows the agent's icon and title: an agent alone in its tab gets its folder and branch only.
# In a split tab each pane keeps its icon and name, and a still dot says which one works.
PANE_PATCHES = [
    ('    const st = p.status;\n',
     '    const st = p.status;\n    const alone = Boolean(p.program?.agent) && !p.name && all.filter(o => o.tab === p.tab).length === 1;\n'),
    ('.when(Boolean(pic), (el) =>', '.when(Boolean(pic) && !alone, (el) =>'),
    ('.child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))',
     '.when(!alone, el => el.child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name)))'),
    ('.when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))',
     '.when(st === "working" && !alone, el => el.child(div().size(7).flex_none().rounded(4).bg(t.working)))'),
]
# The sidebar watches each repository's git folder and yet asks git four times after any change in it, after every command
# and each minute. The copy looks the same and asks when a branch, its commits or the settings moved, else every ten minutes.
SIDE_PATCHES = [
    ('        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);',
     '        && now - (this.checked[key] ?? 0) > (!machine && this.watched(key) ? 600000 : FALLBACK)) due.add(key);'),
    ('if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(', 'if (this.busy[p.pane] && !busy[p.pane] && !this.watched(at[space])) this.sameRepo('),
    ('  // `key` and the other places in its repo',
     '  watched(key) {\n    const repo = this.git[key]?.repo;\n    if (!repo) return false;\n    const [on, dir] = JSON.parse(repo);\n    return !on && this.watching.has(dir);\n  }\n\n  // `key` and the other places in its repo'),
    ('          await current;\n          if (this.watching.get(repo) !== current) return;\n',
     '          const moved = (await current).map((p) => p.replace(/\\\\/g, "/").replace(/^\\/\\/\\?\\//, ""));\n'
     '          if (this.watching.get(repo) !== current) return;\n'
     '          if (moved.length && !moved.some((p) => p.toLowerCase() === repo.toLowerCase() || (/\\/(HEAD|packed-refs|config)$|\\/(refs|reftable)\\//.test(p) && !/\\/logs\\/|\\.lock$/.test(p)))) {\n'
     '            current = watchFolder(repo);\n            this.watching.set(repo, current);\n            continue;\n          }\n'),
]
# The copy: (Herdr's mod, the file patched, the patches, the kit's files put in, what it is, what the copy adds)
COPIES = {
    TABS_COPY: ("sheet-tabs", "main.js", TABS_PATCHES, ("chip.js", "style.js"), "tab row", "the usage chip"),
    "ide-side": ("sheet-side", "spaces.js", SIDE_PATCHES, (), "sidebar", "fewer git runs"),
    "ide-pane": ("sheet-pane", "main.js", PANE_PATCHES, (), "pane header", "less in it: the folder and branch of an agent alone in its tab"),
}
# Claude Code's status line command: it saves the plan limits, the model and the effort for the chip.
STATUSLINE = "herdr-usage-statusline.py"
# (section of keys.json, stroke) -> action. The terminal section wins over global while a terminal has the keyboard.
KEYS = {("global", "shift shift"): "mod.open:file-find", ("global", "ctrl-shift-g"): "mod.open:file-find",
        ("global", "ctrl-shift-s"): "mod.open:text-find", ("global", "ctrl-shift-f"): "mod.open:text-find",
        ("global", "ctrl-shift-r"): "mod.open:recent-files", ("global", "ctrl-shift-d"): "mod.open:review",
        ("global", "ctrl-shift-h"): "mod.open:history",
        # Alt+H is Herdr's for the pane to the left: a mod's own section wins only while that mod has the keyboard.
        ("mod:md-view", "alt-h"): "md-view.history", ("mod:claude-files", "alt-h"): "claude-files.history",
        ("mod:claude-files", "ctrl--"): "claude-files.fold",  # Herdr's: a smaller window
        ("terminal", "ctrl-shift-f"): "mod.open:text-find", ("terminal", "ctrl-f"): "terminal.search"}
KEY_OPENS = {"mod.open:file-find": "the file search", "mod.open:text-find": "the text search", "mod.open:recent-files": "the recent files",
             "mod.open:review": "the Review tab", "mod.open:history": "the History tab", "md-view.history": "the file's history",
             "claude-files.history": "the history of the row picked",
             "claude-files.fold": "the tree with every folder closed", "terminal.search": "the terminal's find bar"}
KEY_WHERE = {"global": "", "terminal": " in a terminal", "mod:md-view": " in the viewer", "mod:claude-files": " in the Files panel"}
# Herdr's own bindings the kit may take over, and puts back on uninstall: its terminal find bar moves to Ctrl+F.
# Taken only together with the key it moves to, so that the find bar always has one.
HERDR_KEYS = {("terminal", "ctrl-shift-f"): ("terminal.search", ("terminal", "ctrl-f"))}
# In the Herdr home: the version installed, shown by the usage dialog. Beside the mods, so their files stay as built.
VERSION_FILE = "herdr-ide-kit.json"
# In place of the Herdr home on a machine without Herdr (install --hooks-only), in the person's home folder.
HOOKS_HOME = ".herdr-ide-kit"
# The optional worker (core/), built on GitHub from its own tag: {"version", "url", "sha256"}, from src/worker.json.
WORKER = json.loads("""@WORKER@""")
WORKER_EXE = "herdr-kit-core.exe"
HOOK = "herdr-recent-file.py"
# The Claude Code tools after which the hook runs: a new file is highlighted, a changed one marked.
MATCHER = "Write|Edit|MultiEdit|NotebookEdit"
# The first Claude Code whose hooks take `args`, which starts a program without a shell.
EXEC_FORM = (2, 1, 139)
# The first worker that runs the hooks.
NATIVE_HOOKS = (0, 3, 0)
# Saves the work tree before and after each turn, for Review's agent sessions.
TURN_HOOK = "herdr-turn.py"
TURN_EVENTS = ("UserPromptSubmit", "Stop", "SessionStart")
# The agents the kit works with: the file their hooks are in (the same form in both) and the file their rules are in.
# Codex takes the matcher's Write and Edit for its own edit tool, apply_patch.
AGENTS = {"claude": {"name": "Claude Code", "hooks": "settings.json", "rules": "CLAUDE.md"},
          "codex": {"name": "Codex", "hooks": "hooks.json", "rules": "AGENTS.md"}}
MD_START, MD_END = "<!-- herdr-ide-kit:start -->", "<!-- herdr-ide-kit:end -->"
MD_HEADING = "## Markdown file paths"
MD_RULE = """%s
%s

When naming a `.md` / `.markdown` file in a reply, write its full absolute path with forward slashes
(`C:/work/project/docs/notes.md`), never backslashes, and put it in backticks so the terminal shows it coloured.
Ctrl+click on such a path in the Herdr app opens it in the `md-view` viewer; backslash paths and bare filenames
are not picked up.
%s
""" % (MD_START, MD_HEADING, MD_END)


class Kit:
    def __init__(self, args):
        self.dry = getattr(args, "dry_run", False)
        self.args = args
        self.home = os.path.abspath(args.herdr_home or os.environ.get("HERDR_APP_HOME")
                                    or os.path.join(os.path.expanduser("~"), ".config", "herdr-app"))
        # A machine without Herdr that Herdr reaches: what was installed and the backups are kept in a folder of the kit's
        # own, and once it is there every later command knows.
        own = os.path.abspath(args.herdr_home or os.path.join(os.path.expanduser("~"), HOOKS_HOME))
        herdr = os.path.isdir(os.path.join(self.home, "layouts"))
        self.hooks_only = getattr(args, "hooks_only", False) or (not herdr and os.path.isfile(os.path.join(own, VERSION_FILE)))
        if self.hooks_only:
            if herdr:
                sys.exit("Herdr is installed here (%s): run install without --hooks-only." % self.home)
            self.home = own
        self.claude = os.path.abspath(args.claude_home or os.environ.get("CLAUDE_CONFIG_DIR")
                                      or os.path.join(os.path.expanduser("~"), ".claude"))
        self.codex = os.path.abspath(args.codex_home or os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex"))
        self.agents = self.chosen()
        self.trust = False
        self.stamp = time.strftime("%Y%m%d-%H%M%S")
        self.pending = []
        self.files = None
        # Per copy: True when it is there and loads, None when it cannot be made here, False when not looked at.
        self.claude_is = None
        self.copy_ready = {name: False for name in COPIES}
        # What installs made in the agent's home that was not there before: uninstall removes it once it is empty again.
        recorded = self.read_json(os.path.join(self.home, VERSION_FILE)) or {}
        self.made = [p for p in recorded.get("made") or [] if isinstance(p, str)]
        # The sha256 of the worker an install put here: one built by hand is not the kit's to update or remove.
        self.worker = recorded.get("worker")
        # The agents whose hooks the worker runs instead of Python, as asked for at this install or an earlier one.
        self.native = [a for a in recorded.get("native") or [] if a in AGENTS]
        if self.args.native_hooks:
            asked = {"off": [], "both": list(AGENTS)}.get(self.args.native_hooks, [self.args.native_hooks])
            self.native = asked
        self.native_ok = None

    def chosen(self):
        """The agents to set up: those named, else those whose home was given, else those found here."""
        args = self.args
        if args.agent:
            return ["claude", "codex"] if args.agent == "both" else [args.agent]
        given = [a for a, home in (("claude", args.claude_home), ("codex", args.codex_home)) if home]
        if given:
            return given
        # Uninstall looks in both: a home without the kit is left alone.
        if args.command == "uninstall":
            return ["claude", "codex"]
        # Not by the folder alone: the hooks keep their records in ~/.claude/run, whichever agent runs them.
        signs = {"claude": ("settings.json", "projects", "CLAUDE.md", ".credentials.json"), "codex": ("config.toml", "sessions", "auth.json")}
        found = [a for a in AGENTS if shutil.which(a) or any(os.path.exists(os.path.join(self.home_of(a), n)) for n in signs[a])]
        return found or ["claude"]

    def home_of(self, agent):
        return self.codex if agent == "codex" else self.claude

    # ---- small tools -------------------------------------------------------------------------------------------

    def say(self, mark, text):
        print("  %-6s %s" % (mark, text))

    def act(self, text):
        """Announces a change. False in a dry run: the caller then changes nothing."""
        self.say("would" if self.dry else "do", text)
        return not self.dry

    def payload(self):
        if self.files is None:
            with open(os.path.abspath(__file__), encoding="utf-8") as f:
                data = "".join(line[5:].rstrip("\r\n") for line in f if line.startswith("#KIT "))
            if not data:
                sys.exit("This copy of the installer carries no files (the #KIT lines at its end are missing).")
            files = json.loads(data)
            # A file that repeats another is carried once: {"same": <the other's path>}.
            self.files = {path: files[text["same"]] if isinstance(text, dict) else text for path, text in files.items()}
        return self.files

    def read_json(self, path, default=None):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return default

    def write_text(self, path, text):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = "%s.kit-tmp" % path
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        os.replace(tmp, path)

    def write_json(self, path, value):
        self.write_text(path, json.dumps(value, indent=2, ensure_ascii=False) + "\n")

    def note_made(self, path):
        """Called before a file in the agent's home is written: remembers it, and its folder, when they are new."""
        for p in (os.path.dirname(path), path):
            if not os.path.exists(p) and p not in self.made:
                self.made.append(p)

    def remove_made(self, path):
        """Removes a file or folder an install made, now that nothing of anyone's is left in it."""
        if path not in self.made:
            return
        if os.path.isdir(path):
            left = [n for n in os.listdir(path) if n != "__pycache__"]
            if not left and self.act("delete the empty folder %s (the install made it)" % path):
                shutil.rmtree(path)
        elif os.path.isfile(path) and self.read_json(path) == {} and self.act("delete the empty %s (the install made it)" % path):
            os.remove(path)

    def was_text(self, path, root, label, same):
        """The text of a backed-up copy of this file that `same` accepts, the newest first, or None: with it uninstall
        puts back the file as its owner wrote it, not only what it means."""
        kept = os.path.join(self.home, "herdr-ide-kit-backup")
        for stamp in sorted(os.listdir(kept) if os.path.isdir(kept) else [], reverse=True):
            try:
                with open(os.path.join(kept, stamp, label, os.path.relpath(path, root)), encoding="utf-8", newline="") as f:
                    text = f.read()
                if same(text):
                    return text
            except (OSError, ValueError):
                continue
        return None

    def restore_text(self, path, root, label):
        """After uninstall changed a file: its text from before the kit, when that says the same."""
        try:
            with open(path, encoding="utf-8") as f:
                now = f.read()
        except OSError:
            return
        if path.endswith(".json"):
            value = json.loads(now)
            was = self.was_text(path, root, label, lambda text: json.loads(text) == value)
        else:
            was = self.was_text(path, root, label, lambda text: text.replace("\r\n", "\n").rstrip("\n") == now.rstrip("\n"))
        if was is not None:
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(was)

    def backup(self, path, root, label):
        """Copies a file or folder aside before it is changed. `root`: the folder its kept path is relative to."""
        if not os.path.exists(path):
            return
        target = os.path.join(self.home, "herdr-ide-kit-backup", self.stamp, label, os.path.relpath(path, root))
        # One run changes settings.json more than once: the copy kept is the one from before the first change.
        if os.path.exists(target):
            return
        os.makedirs(os.path.dirname(target), exist_ok=True)
        if os.path.isdir(path):
            shutil.copytree(path, target, ignore=shutil.ignore_patterns("gpui-kit.d.ts"))
        else:
            shutil.copy2(path, target)

    def cli(self):
        found = shutil.which("herdr-app")
        if not found and os.name == "nt":
            guess = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "herdr-app", "herdr-app.exe")
            found = guess if os.path.isfile(guess) else None
        return found

    def run_cli(self, *args, timeout=60):
        exe = self.cli()
        if not exe:
            return 127, "herdr-app was not found on PATH"
        env = dict(os.environ, HERDR_APP_HOME=self.home)
        try:
            r = subprocess.run([exe, *args], env=env, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", timeout=timeout)
            return r.returncode, (r.stdout or "") + (r.stderr or "")
        except (OSError, subprocess.SubprocessError) as e:
            return 1, str(e)

    # ---- the parts ---------------------------------------------------------------------------------------------

    def mod_files(self, name):
        prefix = "mods/%s/" % name
        return {path[len(prefix):]: text for path, text in self.payload().items() if path.startswith(prefix)}

    def mod_state(self, name):
        """'absent', 'same' or 'differs', against the files this installer carries."""
        folder = os.path.join(self.home, "mods", name)
        if not os.path.isdir(folder):
            return "absent"
        for rel, text in self.mod_files(name).items():
            try:
                with open(os.path.join(folder, rel), encoding="utf-8") as f:
                    if f.read().replace("\r\n", "\n") != text:
                        return "differs"
            except OSError:
                return "differs"
        return "same"

    def install_mods(self):
        print("Mods (%s)" % os.path.join(self.home, "mods"))
        for name in MODS:
            state = self.mod_state(name)
            if state == "same":
                self.say("ok", "%s is up to date" % name)
                continue
            if not self.act("%s mod %s" % ("replace" if state == "differs" else "add", name)):
                continue
            folder = os.path.join(self.home, "mods", name)
            # Built beside mods/ and moved in whole: Herdr docks a mod that shows up without its mod.json.
            staging = os.path.join(self.home, "herdr-ide-kit-staging", name)
            shutil.rmtree(staging, ignore_errors=True)
            for rel, text in self.mod_files(name).items():
                self.write_text(os.path.join(staging, rel), text)
            if state == "differs":
                self.backup(folder, self.home, "herdr")
                shutil.rmtree(folder)
            os.makedirs(os.path.dirname(folder), exist_ok=True)
            os.replace(staging, folder)
        shutil.rmtree(os.path.join(self.home, "herdr-ide-kit-staging"), ignore_errors=True)

    def copy_build(self, copy):
        """The files of the kit's copy of one of Herdr's mods, made from this Herdr's own: {name: text or bytes}. A string: why not."""
        name, patched, patches, extras, what, _adds = COPIES[copy]
        source = os.path.join(self.home, "mods", name)
        if not os.path.isfile(os.path.join(source, patched)):
            return "this Herdr has no '%s' mod" % name
        files = {}
        for file in sorted(os.listdir(source)):
            path = os.path.join(source, file)
            if not os.path.isfile(path) or file in ("gpui-kit.d.ts", "jsconfig.json"):
                continue
            with open(path, "rb") as f:
                files[file] = f.read()
            if file.endswith(".js"):
                text = files[file].decode("utf-8").replace("\r\n", "\n")
                for find, put in patches if file == patched else ():
                    if text.count(find) != 1:
                        return "this Herdr's %s is not the one the kit knows (tested with %s)" % (what, TESTED)
                    text = text.replace(find, put)
                # The copy's own pictures and its own popup.
                files[file] = text.replace("mods/%s/" % name, "mods/%s/" % copy).replace('mod: "%s"' % name, 'mod: "%s"' % copy)
        for extra in extras:
            files[extra] = self.payload()["mods/claude-usage/%s" % extra]
        return files

    def copy_state(self, copy, files):
        folder = os.path.join(self.home, "mods", copy)
        if not os.path.isdir(folder):
            return "absent"
        for name, want in files.items():
            try:
                with open(os.path.join(folder, name), "rb") as f:
                    have = f.read()
            except OSError:
                return "differs"
            if (have.replace(b"\r\n", b"\n") if isinstance(want, str) else have) != (want.encode("utf-8") if isinstance(want, str) else want):
                return "differs"
        return "same"

    def install_copy(self, copy):
        name, _patched, _patches, _extras, what, adds = COPIES[copy]
        folder = os.path.join(self.home, "mods", copy)
        print("Copy of Herdr's %s (%s)" % (what, folder))
        without = "Herdr's own %s stays, without %s%s" % (what, adds, ". The limits still open from the command palette (Agent usage)" if copy == TABS_COPY else "")
        files = self.copy_build(copy)
        if isinstance(files, str):
            # Without the copy the layout keeps, or goes back to, Herdr's own mod.
            self.copy_ready[copy] = None
            self.say("note", "%s: %s." % (files, without))
            return
        state = self.copy_state(copy, files)
        if state == "same":
            self.copy_ready[copy] = True
            self.say("ok", "%s is up to date with this Herdr's %s" % (copy, what))
            return
        if not self.act("%s mod %s: a copy of Herdr's %s (%s) with %s" % ("remake" if state == "differs" else "add", copy, what, name, adds)):
            self.copy_ready[copy] = True
            return
        staging = os.path.join(self.home, "herdr-ide-kit-staging", copy)
        shutil.rmtree(staging, ignore_errors=True)
        os.makedirs(staging)
        for file, value in files.items():
            if isinstance(value, str):
                self.write_text(os.path.join(staging, file), value)
            else:
                with open(os.path.join(staging, file), "wb") as f:
                    f.write(value)
        # A tab row that does not load would take the window's buttons with it: a copy is checked before it is used.
        if self.cli():
            code, out = self.run_cli("check", staging)
            if code != 0 or "check passed" not in out:
                shutil.rmtree(os.path.join(self.home, "herdr-ide-kit-staging"), ignore_errors=True)
                self.copy_ready[copy] = None
                self.say("note", "the copy of the %s does not load here: %s (%s)"
                         % (what, without, " / ".join(line.strip() for line in out.splitlines() if line.strip() and "WARN" not in line)[:300]))
                return
        if state == "differs":
            self.backup(folder, self.home, "herdr")
            shutil.rmtree(folder)
        os.replace(staging, folder)
        shutil.rmtree(os.path.join(self.home, "herdr-ide-kit-staging"), ignore_errors=True)
        self.copy_ready[copy] = True

    def layout_name(self):
        return (self.read_json(os.path.join(self.home, "shared.json"), {}) or {}).get("layout") or "main"

    def shipped(self, name):
        manifest = self.read_json(os.path.join(self.home, "installed.json"), {}) or {}
        return ("layout:%s" % name) in manifest or (not manifest and name in ("main", "terminals", "win98"))

    def patch_layout(self, tree, install):
        """Swaps the Files panel's mod and the Markdown link handler in or out. Returns what it changed."""
        changed = []
        was, now = ("files", "claude-files") if install else ("claude-files", "files")
        # Herdr's own mod gives way to the kit's copy only when that copy was made and loads.
        swap = {}
        for copy, (name, _file, _patches, _extras, what, _adds) in COPIES.items():
            if install and self.copy_ready[copy]:
                swap[name] = (copy, what)
            elif not install or self.copy_ready[copy] is None:
                swap[copy] = (name, what)

        def walk(node):
            if isinstance(node, dict):
                content = node.get("content")
                if isinstance(content, dict) and content.get("mod") == was:
                    content["mod"] = now
                    changed.append("Files panel: %s -> %s" % (was, now))
                if isinstance(content, dict) and isinstance(content.get("mod"), str) and content["mod"] in swap:
                    now_mod, what = swap[content["mod"]]
                    changed.append("%s: %s -> %s" % (what, content["mod"], now_mod))
                    content["mod"] = now_mod
                kids = node.get("children")
                if isinstance(kids, list):
                    # A dialog is never a panel; Herdr adds one if it met the mod half-copied.
                    keep = [k for k in kids if not (isinstance(k, dict) and (k.get("content") or {}).get("mod") in DIALOGS)]
                    if len(keep) != len(kids):
                        node["children"] = keep
                        changed.append("removed a docked dialog panel")
                for value in node.values():
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)

        walk(tree)
        handlers = tree.get("link_handlers") if isinstance(tree.get("link_handlers"), list) else []
        if install and "md-view" not in handlers:
            tree["link_handlers"] = handlers + ["md-view"]
            changed.append("link handler md-view added")
        if not install and "md-view" in handlers:
            tree["link_handlers"] = [h for h in handlers if h != "md-view"]
            if not tree["link_handlers"]:
                del tree["link_handlers"]
            changed.append("link handler md-view removed")
        return changed

    def install_layout(self):
        print("Layout (%s)" % os.path.join(self.home, "layouts"))
        name = self.layout_name()
        if self.shipped(name):
            # Herdr's own layouts are read-only and take no link handlers: a personal copy is needed.
            copy = "my-%s" % name
            exists = os.path.isfile(os.path.join(self.home, "layouts", "%s.json" % copy))
            if not self.act("the shown layout '%s' is Herdr's own: %s the personal copy '%s' (needs Herdr running)"
                            % (name, "switch to" if exists else "make and show", copy)):
                self.say("would", "then point the Files panel at claude-files and add the md-view link handler")
                return
            if exists:
                code, out = self.run_cli("do", "layout.switch", json.dumps({"name": copy}))
            else:
                code, out = self.run_cli("do", "layout.clone", json.dumps({"name": name, "as": copy}))
            for _ in range(20):
                if code != 0 or self.layout_name() == copy:
                    break
                time.sleep(0.25)
            if code != 0 or self.layout_name() != copy:
                self.pending.append("Layout: could not switch Herdr to a personal layout (%s). Start Herdr and run "
                                    "install again." % (out.strip().splitlines() or ["no answer"])[-1])
                self.say("FAILED", self.pending[-1])
                return
            name = copy
        path = os.path.join(self.home, "layouts", "%s.json" % name)
        tree = self.read_json(path)
        if tree is None:
            self.pending.append("Layout: %s does not exist." % path)
            self.say("FAILED", self.pending[-1])
            return
        before = json.dumps(tree, sort_keys=True)
        changed = self.patch_layout(tree, True)
        if json.dumps(tree, sort_keys=True) == before:
            self.say("ok", "layout '%s' already uses the kit" % name)
        elif self.act("layout '%s': %s" % (name, "; ".join(sorted(set(changed))))):
            self.backup(path, self.home, "herdr")
            self.write_json(path, tree)
        if "claude-files" not in json.dumps(tree):
            self.say("note", "layout '%s' has no Files panel: new-file highlighting has nowhere to show" % name)
        if self.copy_ready[TABS_COPY] and '"%s"' % TABS_COPY not in json.dumps(tree):
            self.say("note", "layout '%s' does not use Herdr's sheet tab row: the usage chip has nowhere to show; "
                             "the limits open from the command palette (Agent usage)" % name)

    def install_keys(self):
        print("Keys (%s)" % os.path.join(self.home, "keys.json"))
        path = os.path.join(self.home, "keys.json")
        keys = self.read_json(path)
        if keys is None:
            self.pending.append("Keys: %s does not exist; open Herdr once and run install again." % path)
            self.say("FAILED", self.pending[-1])
            return
        bound = lambda key: (keys.get(key[0]) or {}).get(key[1])
        free = lambda key: bound(key) in (None, KEYS[key])
        todo = []
        for key, action in KEYS.items():
            name = key[1] + KEY_WHERE[key[0]]
            herdr = HERDR_KEYS.get(key)
            if bound(key) == action:
                self.say("ok", "%s opens %s" % (name, KEY_OPENS[action]))
            elif herdr and bound(key) == herdr[0] and free(herdr[1]):
                todo.append(key)
            elif bound(key) is not None:
                self.say("skip", "%s is already bound to %s: left as it is" % (name, bound(key)))
            else:
                todo.append(key)
        if todo and self.act("bind %s (Herdr then stops adding its new default keys to this file)"
                             % ", ".join("%s%s to %s" % (k[1], KEY_WHERE[k[0]], KEY_OPENS[KEYS[k]]) for k in todo)):
            self.backup(path, self.home, "herdr")
            for key in todo:
                keys.setdefault(key[0], {})[key[1]] = KEYS[key]
            self.write_json(path, keys)

    def hook_handler(self, agent, name):
        """How the agent starts a script of the kit. Claude Code starts it without a shell where it knows how (that shell
        costs more than the hook's own work), and does not wait for the edit hook. Codex keeps the command line it trusts."""
        script = os.path.join(self.home_of(agent), "hooks", name).replace("\\", "/")
        python, out = "python" if os.name == "nt" else "python3", {"type": "command"}
        native = self.runs_native(agent)
        if agent == "claude" and self.claude_version() >= EXEC_FORM:
            out.update(command=self.worker_path() if native else python, args=["hook" if native else "-I", script])
            if name == HOOK:
                out["async"] = True
        else:
            out["command"] = '"%s" hook "%s"' % (self.worker_path(), script) if native else '%s -I "%s"' % (python, script)
        return out

    def way(self, agent):
        return "with the worker" if self.runs_native(agent) else "with Python, without a shell" if agent == "claude" and self.claude_version() >= EXEC_FORM else "with Python"

    def worker_path(self):
        return os.path.join(self.home, WORKER_EXE).replace("\\", "/")

    def runs_native(self, agent):
        """Whether the worker runs this agent's hooks: asked for, and it is here and starts (a virus scanner may not let
        it). Else Python does, which is always installed too."""
        if agent not in self.native:
            return False
        if self.native_ok is None:
            try:
                r = subprocess.run([self.worker_path(), "version"], capture_output=True, text=True, timeout=20)
                self.native_ok = r.returncode == 0 and tuple(int(n) for n in r.stdout.strip().split(".")) >= NATIVE_HOOKS
            except (OSError, ValueError, subprocess.SubprocessError):
                self.native_ok = False
            if not self.native_ok:
                self.say("note", "the worker is not here or does not start: Python runs the hooks")
        return self.native_ok

    def claude_version(self):
        """The version of the claude on PATH as numbers; (0,) when there is none or it does not say."""
        if self.claude_is is None:
            found = None
            exe = shutil.which("claude")
            if exe:
                try:
                    r = subprocess.run([exe, "--version"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20)
                    found = re.match(r"\s*(\d+)\.(\d+)\.(\d+)", r.stdout or "")
                except (OSError, subprocess.SubprocessError):
                    pass
            self.claude_is = tuple(int(n) for n in found.groups()) if found else (0,)
        return self.claude_is

    def renew(self, agent, hooks, events, name):
        """Brings the kit's entries of these events to today's way of starting them; what else the person set stays.
        Codex trusts a hook by its text: its entries change only between Python and the worker. True when one changed."""
        changed, want = False, self.hook_handler(agent, name)
        other = lambda h: (WORKER_EXE in h["command"]) != (WORKER_EXE in want["command"]) if agent == "codex" else True
        for event in events:
            for entry in hooks.get(event) or []:
                for h in entry.get("hooks") or [] if self.runs(entry, name) else []:
                    if isinstance(h, dict) and self.starts(h, name) and other(h) and any(h.get(k) != want.get(k) for k in ("command", "args", "async")):
                        for k in ("args", "async"):
                            if k not in want:
                                h.pop(k, None)
                        h.update(want)
                        changed = True
        return changed

    def install_script(self, agent, name, what):
        home = self.home_of(agent)
        script = os.path.join(home, "hooks", name)
        text = self.payload()["hooks/%s" % name]
        try:
            with open(script, encoding="utf-8") as f:
                same = f.read().replace("\r\n", "\n") == text
        except OSError:
            same = False
        if same:
            self.say("ok", "%s script is up to date" % what)
        elif self.act("write %s" % script):
            self.backup(script, home, agent)
            self.note_made(script)
            self.write_text(script, text)

    @staticmethod
    def runs(entry, name):
        """Whether a hook entry runs this script of the kit."""
        return isinstance(entry, dict) and any(Kit.starts(h, name) for h in entry.get("hooks") or [] if isinstance(h, dict))

    @staticmethod
    def starts(handler, name):
        return name in " ".join([str(handler.get("command") or "")] + [str(a) for a in handler.get("args") or []])

    def adopt(self, hooks):
        """Codex can take Claude Code's hooks over, the kit's among them: one entry of each script stays. One that runs
        the script here stays as it is, since Codex trusts a hook by its text; one that runs another copy is replaced."""
        here = os.path.join(self.codex, "hooks").replace("\\", "/").lower()
        changed = []
        for event, entries in list(hooks.items()):
            if not isinstance(entries, list):
                continue
            keep, seen = [], set()
            for e in entries:
                name = next((n for n in (HOOK, TURN_HOOK) if self.runs(e, n)), None)
                command = " ".join(h.get("command") or "" for h in e.get("hooks") or [] if isinstance(h, dict)) if name else ""
                if name and (name in seen or here not in re.sub(r"[\\/]+", "/", command).lower()):
                    changed.append("%s: %s" % (event, name))
                    continue
                if name:
                    seen.add(name)
                keep.append(e)
            hooks[event] = keep
        return changed

    def install_hook(self, agent):
        home, file = self.home_of(agent), AGENTS[agent]["hooks"]
        print("%s hook (%s)" % (AGENTS[agent]["name"], home))
        self.install_script(agent, HOOK, "hook")
        path = os.path.join(home, file)
        settings = self.read_json(path, {}) or {}
        hooks = settings.setdefault("hooks", {})
        if agent == "codex":
            twice = self.adopt(hooks)
            if twice and self.act("take out the kit's hooks that are there twice or run another copy (%s) in %s" % ("; ".join(twice), path)):
                self.backup(path, home, agent)
                self.write_json(path, settings)
        entries = hooks.setdefault("PostToolUse", [])
        mine = [e for e in entries if self.runs(e, HOOK)]
        if self.renew(agent, hooks, ("PostToolUse",), HOOK) and self.act("start the edit hook %s in %s" % (self.way(agent), path)):
            self.backup(path, home, agent)
            self.write_json(path, settings)
        if mine and all(e.get("matcher") == MATCHER for e in mine):
            self.say("ok", "%s already runs the hook after Write and Edit" % file)
        elif mine:
            # An earlier version of the kit ran it after Write only.
            if self.act("run the hook after edits too (matcher %s) in %s" % (MATCHER, path)):
                self.backup(path, home, agent)
                for e in mine:
                    e["matcher"] = MATCHER
                self.write_json(path, settings)
        elif self.act("add a PostToolUse hook for Write and Edit to %s" % path):
            self.backup(path, home, agent)
            entries.append({"matcher": MATCHER, "hooks": [dict(self.hook_handler(agent, HOOK), timeout=10)]})
            self.note_made(path)
            self.write_json(path, settings)

    def install_turn_hook(self, agent):
        home, file = self.home_of(agent), AGENTS[agent]["hooks"]
        self.install_script(agent, TURN_HOOK, "turn hook")
        path = os.path.join(home, file)
        settings = self.read_json(path, {}) or {}
        hooks = settings.setdefault("hooks", {})
        if self.renew(agent, hooks, TURN_EVENTS, TURN_HOOK) and self.act("start the turn hook %s in %s" % (self.way(agent), path)):
            self.backup(path, home, agent)
            self.write_json(path, settings)
        missing = [e for e in TURN_EVENTS if not any(self.runs(x, TURN_HOOK) for x in hooks.get(e) or [])]
        if not missing:
            self.say("ok", "%s keeps the agent's sessions for Review" % file)
        elif self.act("add %s hooks that keep the agent's sessions for Review to %s" % (" and ".join(missing), path)):
            self.backup(path, home, agent)
            for event in missing:
                hooks.setdefault(event, []).append({"hooks": [dict(self.hook_handler(agent, TURN_HOOK), timeout=30)]})
            self.note_made(path)
            self.write_json(path, settings)
        if agent == "codex":
            # An import from Claude Code brings the status line script along: Codex has no use for it.
            script = os.path.join(home, "hooks", STATUSLINE)
            if os.path.isfile(script) and self.act("delete %s (Codex runs no status line command)" % script):
                self.backup(script, home, agent)
                os.remove(script)
            waiting = self.untrusted()
            if waiting:
                self.trust = True
                self.say("note", "Codex skips a new hook until you trust it (%s): type /hooks in Codex" % ", ".join(waiting))

    def untrusted(self):
        """The events of the kit's hooks that Codex's config.toml has no trust recorded for. The trust is the person's
        to give, in Codex: the installer only reads it."""
        path = os.path.join(self.codex, "hooks.json")
        try:
            with open(os.path.join(self.codex, "config.toml"), encoding="utf-8") as f:
                config = f.read()
        except OSError:
            config = ""
        known = {re.sub(r"[\\/]+", "/", k).lower() for _, k in re.findall(r"^\[hooks\.state\.(['\"])(.+?)\1\]\s*$", config, re.M)}
        out = []
        for event, entries in ((self.read_json(path) or {}).get("hooks") or {}).items():
            for i, e in enumerate(entries if isinstance(entries, list) else []):
                if self.runs(e, HOOK) or self.runs(e, TURN_HOOK):
                    key = "%s:%s:%d:0" % (path, re.sub(r"(?<=[a-z])(?=[A-Z])", "_", event).lower(), i)
                    if re.sub(r"[\\/]+", "/", key).lower() not in known:
                        out.append(event)
        return out

    def statusline_command(self, then=None):
        script = os.path.join(self.claude, "hooks", STATUSLINE).replace("\\", "/")
        start = '"%s" statusline' % self.worker_path() if self.runs_native("claude") else "%s -I" % ("python" if os.name == "nt" else "python3")
        return '%s "%s"%s' % (start, script, ' --then "%s"' % then.replace("\\", "/") if then else "")

    def install_statusline(self):
        print("Claude Code status line (%s)" % self.claude)
        self.install_script("claude", STATUSLINE, "status line")
        path = os.path.join(self.claude, "settings.json")
        settings = self.read_json(path, {}) or {}
        line = settings.get("statusLine")
        if isinstance(line, dict) and STATUSLINE in (line.get("command") or ""):
            then = os.path.join(self.claude, "hooks", "herdr-usage-statusline.then.txt")
            want = self.statusline_command(then if "--then" in line["command"] else None)
            if (WORKER_EXE in line["command"]) == (WORKER_EXE in want):
                self.say("ok", "settings.json already hands the limits to the kit")
            elif self.act("run the status line %s in %s" % ("with the worker" if WORKER_EXE in want else "with Python", path)):
                self.backup(path, self.claude, "claude")
                line["command"] = want
                self.write_json(path, settings)
        elif isinstance(line, dict) and line.get("command"):
            # Someone's own status line: it keeps showing, the kit's script runs it after taking its copy of the input.
            then = os.path.join(self.claude, "hooks", "herdr-usage-statusline.then.txt")
            if self.act("keep the status line command of %s and run it through the kit's script, which saves the limits first" % path):
                self.backup(path, self.claude, "claude")
                self.write_text(then, line["command"] + "\n")
                self.write_json(os.path.join(self.claude, "hooks", "herdr-usage-statusline.before.json"), line)
                settings["statusLine"] = dict(line, type="command", command=self.statusline_command(then))
                self.write_json(path, settings)
        elif self.act("set statusLine in %s to the kit's script (it prints nothing: Claude Code shows no extra line)" % path):
            self.backup(path, self.claude, "claude")
            settings["statusLine"] = {"type": "command", "command": self.statusline_command()}
            self.note_made(path)
            self.write_json(path, settings)

    def install_rule(self, agent):
        home, file = self.home_of(agent), AGENTS[agent]["rules"]
        path = os.path.join(home, file)
        print("%s rule (%s)" % (file, path))
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read()
        except OSError:
            text = ""
        if MD_START in text or MD_HEADING in text:
            self.say("ok", "the Markdown path rule is already there")
        elif self.act("append the Markdown path rule (full path, forward slashes, backticks)"):
            self.backup(path, home, agent)
            self.write_text(path, (text.rstrip("\n") + "\n\n" if text.strip() else "") + MD_RULE)

    def worker_sha(self):
        """The sha256 of the worker in Herdr's folder, or None."""
        try:
            with open(os.path.join(self.home, WORKER_EXE), "rb") as f:
                return hashlib.sha256(f.read()).hexdigest()
        except OSError:
            return None

    def stop_worker(self):
        """Asks the running worker to end. One from before 0.2.0 does not know how: it ends after five idle minutes."""
        try:
            with open(os.path.join(self.home, "herdr-kit-core.endpoint"), encoding="utf-8") as f:
                end = json.load(f)
            request = urllib.request.Request("http://127.0.0.1:%d/v1" % end["port"], data=b'{"op":"stop"}', headers={"X-Herdr-Kit": end["token"]})
            # Never through the machine's proxy.
            urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=3).read()
        except (OSError, ValueError, KeyError, TypeError):
            pass

    def remove_worker(self):
        """Takes the worker's file away, also while it runs: Windows lets a running program be renamed, not deleted.
        Renamed first, so Herdr cannot start it again in between. False when the old one still runs."""
        path, old = os.path.join(self.home, WORKER_EXE), os.path.join(self.home, WORKER_EXE + ".old")
        if os.path.exists(path):
            self.drop(old, 1)
            if os.path.exists(old):
                old = "%s.%s" % (old, self.stamp)
            os.replace(path, old)
        self.stop_worker()
        return self.drop(old, 30)

    def drop(self, path, tries):
        for _ in range(tries):
            try:
                os.remove(path)
            except FileNotFoundError:
                return True
            except OSError:
                time.sleep(0.1)
        return not os.path.exists(path)

    def drop_old_workers(self):
        """The files of workers that still ran when they were replaced."""
        for name in os.listdir(self.home) if os.path.isdir(self.home) else []:
            if name.startswith(WORKER_EXE + ".old") and not self.dry:
                self.drop(os.path.join(self.home, name), 1)

    def install_worker(self):
        sha = self.worker_sha()
        # Without the flag only a worker an install put here is kept up to date.
        if not self.args.worker and self.args.native_hooks in (None, "off") and not (self.worker and sha == self.worker):
            return
        print("Worker (%s)" % os.path.join(self.home, WORKER_EXE))
        if os.name != "nt":
            self.say("note", "the worker is for Windows only: the mods use their own commands here")
            return
        self.drop_old_workers()
        if sha == WORKER["sha256"]:
            self.say("ok", "worker %s is up to date" % WORKER["version"])
            self.worker = sha
            return
        if not self.act("download worker %s from %s, check its sha256 and %s" % (
                WORKER["version"], WORKER["url"], "replace the one there" if sha else "add it")):
            return
        try:
            with urllib.request.urlopen(WORKER["url"], timeout=60) as response:
                data = response.read()
        except (OSError, ValueError) as e:
            self.pending.append("The worker was not downloaded (%s). The mods work without it; run install --worker again to retry." % e)
            self.say("FAILED", self.pending[-1])
            return
        if hashlib.sha256(data).hexdigest() != WORKER["sha256"]:
            self.pending.append("The downloaded worker does not have the expected sha256: it was not installed.")
            self.say("FAILED", self.pending[-1])
            return
        path = os.path.join(self.home, WORKER_EXE)
        tmp = path + ".kit-tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        if sha:
            self.backup(path, self.home, "herdr")
            if not self.remove_worker():
                self.say("note", "the worker from before still runs: Herdr uses the new one after the old ends (five idle minutes, or when you sign out)")
        os.replace(tmp, path)
        self.worker = WORKER["sha256"]

    def uninstall_worker(self):
        sha = self.worker_sha()
        if sha and sha != self.worker:
            self.say("note", "%s was not put there by this installer: left as it is" % WORKER_EXE)
            return
        if sha and self.act("stop and remove the worker"):
            if self.remove_worker():
                for name in ("herdr-kit-core.endpoint", "herdr-kit-core.lock"):
                    self.drop(os.path.join(self.home, name), 5)
            else:
                self.say("note", "the worker still runs: delete %s.old in %s after it ends (five idle minutes)" % (WORKER_EXE, self.home))
        self.drop_old_workers()

    def verify(self):
        print("Checks")
        if self.dry:
            self.say("would", "run 'herdr-app check' on each mod and read 'herdr-app status'")
            return
        if not self.cli():
            self.say("note", "herdr-app is not on PATH: mods were not checked")
            return
        for name in MODS + [copy for copy in COPIES if self.copy_ready[copy]]:
            code, out = self.run_cli("check", os.path.join(self.home, "mods", name))
            passed = code == 0 and "check passed" in out
            self.say("ok" if passed else "FAILED", "herdr-app check %s" % name)
            if not passed:
                self.pending.append("Mod %s does not load: %s" % (name, " / ".join(
                    line.strip() for line in out.splitlines() if line.strip() and "WARN" not in line)[:400]))
        code, out = self.run_cli("status", timeout=20)
        try:
            errors = json.loads(out).get("errors") if code == 0 else None
        except ValueError:
            errors = None
        if errors is None:
            self.say("note", "Herdr is not running: its window was not checked")
        elif errors:
            self.pending.append("Herdr reports errors: %s" % json.dumps(errors)[:600])
            self.say("FAILED", self.pending[-1])
        else:
            self.say("ok", "Herdr's window reports no errors")

    # ---- commands ----------------------------------------------------------------------------------------------

    def need_home(self):
        if not os.path.isdir(os.path.join(self.home, "layouts")):
            sys.exit("Herdr's folder was not found at %s. Install the Herdr desktop app, open it once, and run this "
                     "again (or pass --herdr-home)." % self.home)

    def install_version(self):
        path = os.path.join(self.home, VERSION_FILE)
        was = self.read_json(path) or {}
        if was.get("version") == VERSION and (was.get("made") or []) == self.made and was.get("worker") == self.worker and (was.get("native") or []) == self.native:
            self.say("ok", "version %s recorded" % VERSION)
        elif self.act("record version %s in %s" % (VERSION, path)):
            value = {"version": VERSION, "installed": time.strftime("%Y-%m-%d")}
            if self.made:
                value["made"] = self.made
            if self.worker:
                value["worker"] = self.worker
            if self.native:
                value["native"] = self.native
            self.write_json(path, value)

    def install_hooks_only(self):
        print("Herdr IDE kit %s, hooks only%s\n" % (VERSION, "   (dry run: nothing is changed)" if self.dry else ""))
        for agent in self.agents:
            self.install_hook(agent)
            self.install_turn_hook(agent)
            if not self.args.no_rules:
                self.install_rule(agent)
        self.install_version()
        if self.dry:
            print("\nDry run finished. Run it again without --dry-run to install.")
            return 0
        print("\nInstalled. Start a new %s session here. In Herdr, spaces on this machine then mark the files its agents write," % " or ".join(AGENTS[a]["name"] for a in self.agents))
        print("list them in Recent files, and show its sessions in Review.")
        if self.trust:
            print("In Codex type /hooks and trust the kit's hooks: until then Codex skips the new ones.")
        for line in self.pending:
            print("  - " + line)
        return 2 if self.pending else 0

    def install(self):
        if self.hooks_only:
            return self.install_hooks_only()
        self.need_home()
        print("Herdr IDE kit %s -> %s%s\n" % (VERSION, self.home, "   (dry run: nothing is changed)" if self.dry else ""))
        self.install_mods()
        for copy in COPIES:
            if not (self.args.no_usage if copy == TABS_COPY else self.args.no_working_icon):
                self.install_copy(copy)
        self.install_layout()
        if not self.args.no_keys:
            self.install_keys()
        # Before the hooks, which may run in it.
        self.install_worker()
        for agent in self.agents:
            if not self.args.no_hook:
                self.install_hook(agent)
                self.install_turn_hook(agent)
            if agent == "claude" and not self.args.no_usage:
                self.install_statusline()
            if not self.args.no_rules:
                self.install_rule(agent)
        self.install_version()
        self.verify()
        print()
        if self.dry:
            print("Dry run finished. Run it again without --dry-run to install.")
            return 0
        if self.pending:
            print("Installed with %d thing(s) left to do:" % len(self.pending))
            for line in self.pending:
                print("  - " + line)
            return 2
        names = " or ".join(AGENTS[a]["name"] for a in self.agents)
        print("Installed. Start a new %s session so the hooks and the Markdown path rule load." % names)
        if self.trust:
            print("In Codex type /hooks and trust the kit's hooks: until then Codex skips the new ones.")
        print("Try it: Ctrl+click a path like src/App.java:12 in a terminal, press Shift twice (find file), Ctrl+Shift+F (find in")
        print("files, from the row clicked in Files), Ctrl+F in a terminal (find there), Ctrl+Shift+R (recent files),")
        print("Ctrl+Shift+D (review the branch), Ctrl+Shift+H (history of what is selected); right-click a file in Files;")
        print("click the usage chip left of the Files button (it fills in after the first reply of a session).")
        return 0

    def uninstall(self):
        if not self.hooks_only:
            self.need_home()
        print("Herdr IDE kit %s: removing from %s%s\n" % (VERSION, self.home, "   (dry run)" if self.dry else ""))
        # The layout first, so the Files panel never points at a mod that is gone.
        name = self.layout_name()
        path = os.path.join(self.home, "layouts", "%s.json" % name)
        tree = self.read_json(path)
        if tree is not None and not self.shipped(name):
            changed = self.patch_layout(tree, False)
            if changed and self.act("layout '%s': %s" % (name, "; ".join(sorted(set(changed))))):
                self.backup(path, self.home, "herdr")
                self.write_json(path, tree)
        path = os.path.join(self.home, "keys.json")
        keys = self.read_json(path) or {}
        mine = [k for k, a in KEYS.items() if (keys.get(k[0]) or {}).get(k[1]) == a]
        if mine and self.act("unbind %s" % " and ".join(k[1] for k in mine)):
            self.backup(path, self.home, "herdr")
            for key in mine:
                # Herdr's own binding goes back where the kit took it from.
                if key in HERDR_KEYS: keys[key[0]][key[1]] = HERDR_KEYS[key][0]
                else: del keys[key[0]][key[1]]
                if key[0].startswith("mod:") and not keys[key[0]]: del keys[key[0]]  # the kit made this section
            self.write_json(path, keys)
        for mod in MODS + list(COPIES):
            folder = os.path.join(self.home, "mods", mod)
            if os.path.isdir(folder) and self.act("remove mod %s" % mod):
                self.backup(folder, self.home, "herdr")
                shutil.rmtree(folder)
        path = os.path.join(self.home, VERSION_FILE)
        if os.path.isfile(path) and self.act("delete %s" % path):
            os.remove(path)
        for agent in self.agents:
            self.uninstall_agent(agent)
        # After the hooks that may run in it.
        self.uninstall_worker()
        print("\n%s" % ("Dry run finished." if self.dry else "Removed. Backups are in %s."
                        % os.path.join(self.home, "herdr-ide-kit-backup", self.stamp)))
        return 0

    def uninstall_agent(self, agent):
        home, rules = self.home_of(agent), AGENTS[agent]["rules"]
        path = os.path.join(home, AGENTS[agent]["hooks"])
        settings = self.read_json(path) or {}
        hooks, touched = settings.get("hooks") or {}, False
        mine = lambda x: self.runs(x, HOOK) or self.runs(x, TURN_HOOK)
        if any(mine(x) for entries in hooks.values() if isinstance(entries, list) for x in entries) and self.act("remove the kit's hooks from %s" % path):
            touched = True
            for event in list(hooks):
                if isinstance(hooks[event], list) and any(mine(x) for x in hooks[event]):
                    hooks[event] = [x for x in hooks[event] if not mine(x)]
                    if not hooks[event]:
                        del hooks[event]
            if not hooks:
                settings.pop("hooks", None)
        line, before = settings.get("statusLine"), os.path.join(home, "hooks", "herdr-usage-statusline.before.json")
        if agent == "claude" and isinstance(line, dict) and STATUSLINE in (line.get("command") or ""):
            old = self.read_json(before)
            if self.act("%s in %s" % ("put back the status line that was there" if old else "remove the kit's statusLine", path)):
                touched = True
                if old:
                    settings["statusLine"] = old
                else:
                    del settings["statusLine"]
        if touched:
            self.backup(path, home, agent)
            self.write_json(path, settings)
            self.restore_text(path, home, agent)
        self.remove_made(path)
        for name in (HOOK, TURN_HOOK, STATUSLINE, "herdr-usage-statusline.then.txt", "herdr-usage-statusline.before.json"):
            script = os.path.join(home, "hooks", name)
            if os.path.isfile(script) and self.act("delete %s" % script):
                os.remove(script)
        self.remove_made(os.path.join(home, "hooks"))
        path = os.path.join(home, rules)
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read()
        except OSError:
            text = ""
        if MD_START in text and MD_END in text:
            if self.act("remove the Markdown path rule from %s" % path):
                self.backup(path, home, agent)
                head, rest = text.split(MD_START, 1)
                left = (head.rstrip("\n") + "\n" + rest.split(MD_END, 1)[1].lstrip("\n")).lstrip("\n")
                # Nothing but the rule was in it: the install made the file, so it goes (the backup keeps it).
                if left.strip():
                    self.write_text(path, left)
                else:
                    os.remove(path)
                self.restore_text(path, home, agent)
        elif MD_HEADING in text:
            self.say("note", "%s has a '%s' section this installer did not write: left as it is" % (rules, MD_HEADING))

    def status(self):
        print("Herdr IDE kit %s (tested with %s)" % (VERSION, TESTED))
        if self.hooks_only:
            print("  hooks only : no Herdr here; kept in %s" % self.home)
        else:
            print("  Herdr home : %s%s" % (self.home, "" if os.path.isdir(self.home) else "   (not found)"))
        for agent in self.agents:
            print("  %-11s: %s" % ("Claude home" if agent == "claude" else "Codex home", self.home_of(agent)))
        if self.hooks_only:
            return self.status_agents()
        code, out = self.run_cli("--version", timeout=15)
        print("  herdr-app  : %s" % (out.strip().splitlines()[0] if code == 0 and out.strip() else "not found on PATH"))
        if not os.path.isdir(self.home):
            return 1
        for name in MODS:
            print("  mod %-13s: %s" % (name, {"absent": "not installed", "same": "installed, this version",
                                             "differs": "installed, another version"}[self.mod_state(name)]))
        name = self.layout_name()
        text = json.dumps(self.read_json(os.path.join(self.home, "layouts", "%s.json" % name)) or {})
        print("  layout     : %s (%s)%s%s" % (name, "Herdr's own" if self.shipped(name) else "personal",
                                             ", Files panel uses the kit" if '"claude-files"' in text else "",
                                             ", md-view link handler on" if '"md-view"' in text else ""))
        keys = self.read_json(os.path.join(self.home, "keys.json")) or {}
        print("  keys       : %s" % (", ".join(k[1] + KEY_WHERE[k[0]] for k, a in KEYS.items()
                                               if (keys.get(k[0]) or {}).get(k[1]) == a) or "none bound"))
        for copy, (_name, _file, _patches, _extras, what, _adds) in COPIES.items():
            files = self.copy_build(copy)
            state = "cannot be made here (%s)" % files if isinstance(files, str) else {
                "absent": "not installed", "same": "installed", "differs": "made from another Herdr or kit version: run install again"}[self.copy_state(copy, files)]
            print("  %-11s: copy %s %s%s" % (what, copy, state, ", shown by the layout" if '"%s"' % copy in text else ""))
        if os.name == "nt":
            sha = self.worker_sha()
            print("  worker     : %s" % ("not installed (optional: install --worker)" if not sha else
                                         "installed, version %s" % WORKER["version"] if sha == WORKER["sha256"] else
                                         "installed, another version: run install again" if sha == self.worker else
                                         "installed by hand, another build"))
        return self.status_agents()

    def status_agents(self):
        for agent in self.agents:
            home = self.home_of(agent)
            settings = self.read_json(os.path.join(home, AGENTS[agent]["hooks"])) or {}
            print("  %s" % AGENTS[agent]["name"])
            if agent == "claude" and not self.hooks_only:
                line = settings.get("statusLine")
                print("    status line: %s" % ("hands the limits to the kit" if isinstance(line, dict) and STATUSLINE in (line.get("command") or "")
                                               else "not set up: the chip has no data"))
            hooks = json.dumps(settings.get("hooks") or {})
            print("    hook       : %s" % ("off" if HOOK not in hooks else "on" if MATCHER in hooks else "on, for new files only (older version)"))
            if HOOK in hooks or TURN_HOOK in hooks:
                print("    run by     : %s" % ("the worker" if WORKER_EXE in hooks else "Python"))
            print("    turn hook  : %s" % ("on (Review's sessions%s)" % ("" if agent == "claude" else ", the usage chip's limits") if TURN_HOOK in hooks else "off"))
            waiting = self.untrusted() if agent == "codex" else []
            if waiting:
                print("    trust      : not given yet for %s: type /hooks in Codex" % ", ".join(waiting))
            try:
                with open(os.path.join(home, AGENTS[agent]["rules"]), encoding="utf-8") as f:
                    rule = MD_HEADING in f.read()
            except OSError:
                rule = False
            print("    %-11s: %s" % (AGENTS[agent]["rules"], "rule present" if rule else "no rule"))
        recorded = self.read_json(os.path.join(self.home, VERSION_FILE)) or {}
        print("  recorded   : %s" % ("version %s, installed %s" % (recorded.get("version"), recorded.get("installed"))
                                     if recorded.get("version") else "no version (installed before 1.4.0, or not installed)"))
        return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["install", "uninstall", "status"])
    parser.add_argument("--dry-run", action="store_true", help="show what would change and change nothing")
    parser.add_argument("--hooks-only", action="store_true", help="for a machine without Herdr that Herdr reaches over ssh: only the hooks of the agents there, so that "
                        "Herdr can mark the files they write and Review can show their sessions")
    parser.add_argument("--no-keys", action="store_true", help="leave keys.json alone (the dialogs then open from the command palette only)")
    parser.add_argument("--no-hook", action="store_true", help="leave the agents' hooks alone (no marks on new and changed files, no agent sessions in Review)")
    parser.add_argument("--no-claude-md", "--no-rules", dest="no_rules", action="store_true", help="leave the user's CLAUDE.md and AGENTS.md alone")
    parser.add_argument("--no-usage", action="store_true", help="no usage chip: leave the tab row and Claude Code's statusLine alone")
    parser.add_argument("--no-working-icon", action="store_true", help="leave Herdr's sidebar and pane header alone")
    parser.add_argument("--worker", action="store_true", help="also download the optional worker, a small program that makes the Files panel and file search faster (Windows)")
    parser.add_argument("--native-hooks", nargs="?", const="claude", choices=["claude", "codex", "both", "off"],
                        help="let the worker run the agent's hooks and status line instead of Python, five times as fast (Windows; "
                             "brings the worker; without a value: Claude Code; Codex asks for trust again; off: back to Python)")
    parser.add_argument("--herdr-home", help="Herdr's folder (default: $HERDR_APP_HOME or ~/.config/herdr-app)")
    parser.add_argument("--claude-home", help="Claude Code's folder (default: $CLAUDE_CONFIG_DIR or ~/.claude)")
    parser.add_argument("--codex-home", help="Codex's folder (default: $CODEX_HOME or ~/.codex)")
    parser.add_argument("--agent", choices=["claude", "codex", "both"],
                        help="the agent to set up (default: the one whose folder is given, else those found on this machine)")
    args = parser.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    kit = Kit(args)
    sys.exit({"install": kit.install, "uninstall": kit.uninstall, "status": kit.status}[args.command]())


if __name__ == "__main__":
    main()
