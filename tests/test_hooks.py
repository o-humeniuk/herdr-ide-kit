"""The edit hook and the status line: what they save, and that hooks running at once lose nothing."""
import json
import os
import subprocess
import sys
import unittest

from common import ROOT, Scratch

EDIT, LINE = "herdr-recent-file.py", "herdr-usage-statusline.py"


class EditHook(Scratch):
    def edit(self, path, tool="Edit"):
        return {"tool_name": tool, "tool_input": {"file_path": path}, "cwd": self.dir, "tool_response": {}}

    def recent(self):
        return self.json(".claude", "run", "herdr-recent", "recent.json")

    def test_new_then_changed(self):
        self.hook(EDIT, self.edit("a.txt", "Write"))
        first = self.recent()
        self.hook(EDIT, self.edit("a.txt"))
        again = self.recent()
        self.hook(EDIT, self.edit("b.txt"))
        self.assertEqual([f["kind"] for f in first], ["new"])
        self.assertEqual([f["kind"] for f in again], ["new"], "a new file stays new when it is changed")
        self.assertGreaterEqual(again[0]["at"], first[0]["at"])
        self.assertEqual([f["kind"] for f in self.recent()], ["new", "edit"])

    def test_twelve_at_once(self):
        runs = [subprocess.Popen([sys.executable, "-I", os.path.join(ROOT, "hooks", EDIT)], stdin=subprocess.PIPE, env=self.env)
                for _ in range(12)]
        for i, run in enumerate(runs):
            run.stdin.write(json.dumps(self.edit("p%d.txt" % i)).encode())
            run.stdin.close()
        self.assertEqual([run.wait() for run in runs], [0] * 12)
        self.assertEqual(len(self.recent()), 12)
        left = [f for f in os.listdir(self.path(".claude", "run", "herdr-recent")) if f.endswith((".tmp", ".lock"))]
        self.assertEqual(left, [])


class StatusLine(Scratch):
    def say(self, percent, context=5, session="s"):
        self.hook(LINE, {"session_id": session, "model": {"id": "m"}, "context_window": {"used_percentage": context},
                         "rate_limits": {"five_hour": {"used_percentage": percent, "resets_at": 2e9}}})
        return os.stat(self.path(".claude", "run", "herdr-usage", "status.json")).st_mtime_ns

    def test_writes_only_what_changed(self):
        first = self.say(3)
        self.assertEqual(self.say(3), first, "the same numbers are not written again")
        limit = self.say(4)
        self.assertNotEqual(limit, first)
        context = self.say(4, 6)
        self.assertNotEqual(context, limit)
        self.say(4, 6, "z")
        self.assertEqual(len(self.json(".claude", "run", "herdr-usage", "status.json")["sessions"]), 2)

    def test_an_old_record_is_refreshed(self):
        self.say(4)
        data = self.json(".claude", "run", "herdr-usage", "status.json")
        data["sessions"]["s"]["at"] -= 31000
        path = self.write(".claude/run/herdr-usage/status.json", json.dumps(data))
        before = os.stat(path).st_mtime_ns
        self.assertNotEqual(self.say(4), before)


if __name__ == "__main__":
    unittest.main()
