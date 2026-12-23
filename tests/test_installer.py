"""The installer on scratch folders: install, install again, uninstall. Herdr itself is not needed: its own mods are
stood in for by files that hold the texts the kit's patches look for."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

from common import ROOT, Scratch, remove

LAYOUT = {"children": [{"content": {"mod": "files"}}, {"content": {"mod": "sheet-tabs"}}, {"content": {"mod": "sheet-side"}},
                       {"children": [{"content": {"mod": "sheet-pane"}}]}]}
SETTINGS = {"model": "opus", "statusLine": {"type": "command", "command": "echo mine"},
            "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "echo done"}]}]}}


class Installer(Scratch):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.built = tempfile.mkdtemp(prefix="herdr-kit-test-")
        cls.addClassCleanup(remove, cls.built)
        subprocess.run([sys.executable, os.path.join(ROOT, "src", "build.py"), "--version", "0.0.1", "--out", cls.built],
                       check=True, capture_output=True)
        spec = importlib.util.spec_from_file_location("built_kit", os.path.join(cls.built, "herdr-ide-kit.py"))
        cls.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.module)

    def setUp(self):
        super().setUp()
        # No herdr-app here, also on a machine that has one: it would check mods against the scratch home.
        found = [p for p in self.env["PATH"].split(os.pathsep) if not any(os.path.isfile(os.path.join(p, n)) for n in ("herdr-app", "herdr-app.exe", "herdr-app.cmd"))]
        self.env.update(PATH=os.pathsep.join(found), LOCALAPPDATA=self.path("none"))
        for name, file, patches, _extras, _what, _adds in self.module.COPIES.values():
            self.write("h/mods/%s/mod.json" % name, "{}")
            self.write("h/mods/%s/%s" % (name, file), "\n// ---\n".join(old for old, _new in patches))
        self.write("h/shared.json", json.dumps({"layout": "mine"}))
        self.write("h/layouts/mine.json", json.dumps(LAYOUT))
        self.write("h/keys.json", json.dumps({"global": {"ctrl-shift-g": "somebody.else"}, "terminal": {"ctrl-shift-f": "terminal.search"}}))
        self.write("c/settings.json", json.dumps(SETTINGS))
        self.write("c/CLAUDE.md", "# Mine\n")
        self.write("x/config.toml", "")

    def kit(self, command, *more, agent="both"):
        r = subprocess.run([sys.executable, os.path.join(self.built, "herdr-ide-kit.py"), command, "--agent", agent, "--herdr-home", self.path("h"),
                            "--claude-home", self.path("c"), "--codex-home", self.path("x"), *more],
                           env=self.env, capture_output=True, text=True, encoding="utf-8")
        self.assertNotIn("Traceback", r.stderr)
        self.assertNotIn("FAILED", r.stdout)
        return r.stdout

    def tree(self):
        """Every file with its content; JSON by its value, for the installer writes it with its own spacing."""
        found = {}
        for home in ("h", "c", "x"):
            for folder, _folders, files in os.walk(self.path(home)):
                if "herdr-ide-kit-backup" in folder:
                    continue
                for name in files:
                    path = os.path.join(folder, name)
                    with open(path, "rb") as f:
                        data = f.read()
                    found[os.path.relpath(path, self.dir)] = json.loads(data) if name.endswith(".json") and data else data
        return found

    def mods_shown(self):
        return [c.get("content", {}).get("mod") for c in self.json("h", "layouts", "mine.json")["children"]]

    def test_install_again_uninstall(self):
        before = self.tree()
        self.kit("install", "--dry-run")
        self.assertEqual(self.tree(), before, "a dry run changes nothing")
        self.kit("install")
        installed = self.tree()
        self.assertEqual(self.mods_shown()[:3], ["claude-files", "ide-tabs", "ide-side"])
        self.assertEqual(self.json("h", "keys.json")["global"]["ctrl-shift-g"], "somebody.else", "a taken key is left alone")
        self.assertIn("echo done", json.dumps(self.json("c", "settings.json")), "the person's own hook stays")
        self.kit("install")
        self.assertEqual(self.tree(), installed, "the second run changes nothing")
        self.kit("uninstall")
        self.assertEqual(self.tree(), before, "everything is as it was")

    def test_hooks_only_where_there_is_no_herdr(self):
        """On a machine Herdr reaches: no Herdr home is needed or made, and later commands know without being told."""
        def run(*args):
            r = subprocess.run([sys.executable, os.path.join(self.built, "herdr-ide-kit.py"), *args, "--claude-home", self.path("c")],
                               env=self.env, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual((r.returncode, r.stderr), (0, ""), r.stdout)
            return r.stdout
        before = self.tree()
        run("install", "--hooks-only", "--dry-run")
        self.assertEqual(self.tree(), before)
        run("install", "--hooks-only")
        settings = self.json("c", "settings.json")
        self.assertIn("herdr-recent-file.py", json.dumps(settings["hooks"]))
        self.assertEqual(settings["statusLine"], SETTINGS["statusLine"], "the status line has no reader there")
        self.assertFalse(os.path.exists(self.path(".config")))
        installed = self.tree()
        run("install")
        self.assertEqual(self.tree(), installed, "the second run changes nothing")
        self.assertIn("hooks only", run("status"))
        run("uninstall")
        self.assertEqual(self.tree(), before)

    def test_hooks_only_beside_herdr_is_refused(self):
        r = subprocess.run([sys.executable, os.path.join(self.built, "herdr-ide-kit.py"), "install", "--hooks-only", "--herdr-home", self.path("h")],
                           env=self.env, capture_output=True, text=True, encoding="utf-8")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("without --hooks-only", r.stderr)

    def test_one_agent_only(self):
        for agent, other in (("claude", "x"), ("codex", "c")):
            before = {p: d for p, d in self.tree().items() if p.startswith(other)}
            self.kit("install", agent=agent)
            self.assertEqual({p: d for p, d in self.tree().items() if p.startswith(other)}, before)
            self.kit("uninstall", agent=agent)

    def test_a_herdr_that_changed_keeps_its_own_mod(self):
        self.write("h/mods/sheet-side/spaces.js", "// rewritten\n")
        self.kit("install")
        self.assertEqual(self.mods_shown()[:3], ["claude-files", "ide-tabs", "sheet-side"])
        self.assertFalse(os.path.exists(self.path("h", "mods", "ide-side")))


if __name__ == "__main__":
    unittest.main()
