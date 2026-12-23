"""Run after cargo build --release, from any directory. Uses only a temporary repo."""
import json
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

binary = Path(__file__).resolve().parent / "target" / "release" / ("herdr-kit-core.exe" if os.name == "nt" else "herdr-kit-core")
worker = subprocess.Popen([str(binary), "serve"], stdout=subprocess.PIPE, text=True)
try:
    endpoint = json.loads(worker.stdout.readline())
    with tempfile.TemporaryDirectory() as folder:
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=folder)

        def request(op, token=endpoint["token"], **args):
            body = json.dumps(dict(dict(op=op, dir=folder), **args)).encode()
            req = urllib.request.Request("http://127.0.0.1:%d/v1" % endpoint["port"], data=body,
                                         headers={"X-Herdr-Kit": token})
            with urllib.request.urlopen(req, timeout=10) as response:
                return json.load(response)

        git("init", "-q")
        source = Path(folder) / "FileTransferObject.js"
        source.write_text("hello\n", encoding="utf-8")
        git("add", "--", source.name)
        try:
            request("index", token="wrong")
            raise AssertionError("unauthenticated request succeeded")
        except urllib.error.HTTPError as e:
            assert e.code == 403
        index = request("index")
        assert index["paths"] == source.name + "\0"
        assert request("candidates", id=index["id"], words=["fto"]) == [0]
        assert request("candidates", id=0, words=["fto"]) is None
        assert request("grep", query="HELLO", cached=True, ignoreCase=True).startswith(source.name + "\0" + "1\0" + "1\0")
        assert request("grep", query="missing") == ""
        assert request("grep", query="h.llo", regex=True, word=True)
        assert not request("grep", query="ell", word=True)
        assert not request("grep", query="h.llo")
        assert request("list") == {"git": True, "entries": [[source.name, False]]}
        before = request("status")
        new = Path(folder) / "新 [1].txt"
        new.write_text("match\n" * 40, encoding="utf-8")
        for _ in range(20):
            if request("status") != before:
                break
            time.sleep(.05)
        else:
            raise AssertionError("status was not invalidated")
        assert new.name in request("status")
        assert len(request("grep", query="match", paths=[new.name]).splitlines()) == 20
        git("add", "--", new.name)
        for _ in range(20):
            if new.name in request("index")["paths"]:
                break
            time.sleep(.05)
        else:
            raise AssertionError("index was not invalidated")
        for n in range(32):
            (Path(folder) / ("hit-%02d.txt" % n)).write_text("common\n" * 25, encoding="utf-8")
        assert len(request("grep", query="common").splitlines()) == 600
        time.sleep(.3)
        request("status")
        request("index")
        log = Path(folder) / "app.log"
        log.write_bytes("".join("line %d\n" % n for n in range(1000)).encode())
        end = request("tail", dir=str(log), lines=3)
        assert end["text"] == "line 997\nline 998\nline 999\n" and end["size"] == log.stat().st_size, end
        with open(log, "ab") as f:
            f.write("más".encode()[:2])  # a character cut in two waits for its other half
        more = request("tail", dir=str(log), **{"from": end["size"]})
        assert more["text"] == "m" and more["size"] == end["size"] + 1, more
        log.write_bytes(b"new\n")
        assert request("tail", dir=str(log), **{"from": end["size"]})["shorter"]
        assert request("tail", dir=str(log) + ".gone", lines=3) is None
        for op in ("status", "list", "index"):
            samples = []
            for i in range(11):
                start = time.perf_counter()
                assert request(op) is not None
                samples.append(1000 * (time.perf_counter() - start))
            print(op, "median ms", round(statistics.median(samples), 2))
        try:
            request("stop", token="wrong")
            raise AssertionError("unauthenticated stop succeeded")
        except urllib.error.HTTPError as e:
            assert e.code == 403
        assert worker.poll() is None
        assert request("stop") is True
        assert worker.wait(timeout=5) == 0
finally:
    if worker.poll() is None:
        worker.terminate()
    worker.wait(timeout=5)

# `start` hands back the endpoint and returns while the worker runs on: a caller reading its output to the end must not
# wait for the worker (#295).
launcher = subprocess.Popen([str(binary), "start"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
output = []
reader = threading.Thread(target=lambda: output.append(launcher.communicate()[0]), daemon=True)
reader.start()
reader.join(timeout=5)
assert not reader.is_alive(), "start kept its output open while the worker runs"
shared = json.loads(output[0])
stop = urllib.request.Request("http://127.0.0.1:%d/v1" % shared["port"], data=json.dumps(dict(op="stop", dir="/")).encode(),
                              headers={"X-Herdr-Kit": shared["token"]})
with urllib.request.urlopen(stop, timeout=10) as response:
    assert json.load(response) is True
