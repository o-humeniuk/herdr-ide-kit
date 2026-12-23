# A faster, lighter kit: design and phases

Status: proposed, 2026-12-23. Issue: #299. Written against kit 1.12.2 (`main` at `5d6e024`), worker 0.2.0 and Herdr 0.1.21.

## Summary

The kit's cost is not in slow code. It is in work that is repeated or not needed: programs started again and again, Git
asked the same question, and views drawn again when nothing changed. So the order is:

1. **Phase 0, measure.** A repeatable benchmark and a count of what an idle and a busy window do.
2. **Phase 1, stop needless work.** Small changes in the mods and hooks, for every platform, with no new parts.
3. **Phase 2, native hooks.** The Rust worker takes over the hooks from Python: about 90 ms becomes about 16 ms.
4. **Phase 3, one watcher.** The worker watches repositories once and tells the mods what changed, so they stop asking.
5. **Phase 4, upstream.** What only Herdr can fix, as requests to it.

Each phase is useful alone and can be the last one. Phases 2 and 3 start only if the numbers after the phase before
still justify them.

## Can the mods be Rust plugins?

No, not in Herdr as it is. A mod is JavaScript, run by the QuickJS engine inside Herdr. The `plugin.rs` in Herdr's source
describes script packages, not native ones, and there is no interface to load a compiled library or WebAssembly.
Building one would mean keeping a fork of Herdr.

It would also gain little for drawing: a mod only describes its view, and Herdr already lays it out and draws it in Rust.

What Rust is good for here is everything around the view: process starts, Git, file watching, parsing. That runs in a
program of its own, and the kit has one already: the optional worker in `core/`. A mod can reach it with `fetch`, and
Herdr also has a `websocket` module. This design therefore grows the worker and keeps the views in JavaScript.

## What it costs today

Measured on one Windows 11 PC with 16 logical processors, medians of 5 to 20 runs, warm file cache, on generated
repositories of 300 and 20,000 files. They compare choices on one machine; they are not promises for another.

### Hooks and the status line

| What | Time | Who waits |
|---|---|---|
| Edit hook (`herdr-recent-file.py`), started through Git Bash as Claude Code does | 90 ms | the agent, at every edit |
| The same without the shell | 54 ms | |
| Turn hook (`herdr-turn.py`), the part before the detached copy, without the shell | 86 to 92 ms | the agent, at every prompt and turn end |
| The snapshot after it, 300 / 20,000 files | 220 / 355 ms | nobody |
| Status line, through Git Bash | 86 ms | nobody, but it runs after every assistant message |
| Git Bash alone (`bash -c true`) | 38 ms | |
| Python alone (`python -I -c pass`) | 31 ms | |
| **A Rust program (the worker's .exe), without / with the shell** | **16 / 54 ms** | |

Most of an edit hook is the shell and Python starting. The work itself is a few milliseconds.

### Git and the worker

| What | 300 files | 20,000 files |
|---|---|---|
| `git rev-parse --show-toplevel` | 34 ms | 35 ms |
| `git status`, all untracked files | 57 ms | 61 ms |
| Worker: status, asked fresh | 57 ms | 64 ms |
| Worker: status, from its cache | 0.4 ms | 0.4 ms |
| Worker: list a folder | 0.4 ms | |

- A Git run costs 32 ms before it does anything. Fewer runs matter more than faster ones.
- The worker saves nothing on a fresh status, because it starts Git too. It saves when it may answer from its cache, and
  the Files panel always asks it for a fresh one (`scanStatus` in `mods/claude-files/main.js`).
- The worker itself is light: 4 MB of private memory after both repositories.

### Repeated work, found in the code

| Where | What happens |
|---|---|
| Files panel while a build or an agent writes | When `git status` takes under 500 ms the next refresh may start at once. Replaying that rule with changes arriving all the time gave 67 refreshes and **134 Git runs in 10 s**. On Windows the watch also reports ignored folders (`target/`, `node_modules/`), so a build is enough |
| Working agent's icon | A `loop` on an element with a child inside. Herdr 0.1.21 redraws the **whole view about 30 times a second** for it, in the sidebar and in the tab row, as long as an agent works |
| Usage chip | The status line writes `status.json` after every message with a new time in it. The tab row then reads three files and draws again, also when no number changed |
| Review in front | Every 15 s at least five Git runs (root, branch, HEAD, status, and the line counts or the base), also when nothing changed |
| Files, Review | The repository's root is asked of Git at every refresh, though it hardly ever changes |
| Log tab in front | One `wc` process a second while the log grows |

Counted in a second Herdr window (`src/scenes.py`, 300 files, before Phase 1):

| Scene | Git runs | Redraws of the Files panel |
|---|---|---|
| 10 s idle, Files in front | 0 | 2 |
| 10 s of edits, one every 100 ms | 129 | 132 |
| 10 s of writes in an ignored folder | 132 | 136 |
| 16 s, Files and Review in front (Review's first reading included) | 18 | 5 |

After #307, #311 and #314 (the kit's own Git runs; Herdr's sidebar asks on its own, about four runs a minute for each place):

| Scene | Git runs before | after |
|---|---|---|
| 10 s of edits, one every 100 ms | 129 | 5 |
| 10 s of writes in an ignored folder | 132 | 0 |
| Files and Review in front, nothing changes | 4 to 5 every 15 s | 0, and one safety read every 5 minutes |
| A turn's snapshot (start, and again at the end) | 3 each | 1 when nothing changed, else 2 |

Herdr used 10 to 20 % of one core during two samples of a minute, with agents open. How much of that is the kit is **not
known**: it includes the terminals and Herdr's own views. Phase 0 answers it.

### What is already good

Left alone: text search (it searches Git's index and reads only changed files from disk, 0.15 s against 0.82 s for the
whole work tree here), the file search's incremental scoring, diffs built in parts and only for what is visible,
Git's index copy kept between snapshots, and watching that stops while a tab is behind.

## Goals

| Measure | Today | Target | Phase |
|---|---|---|---|
| The agent waits per edit | 90 ms | 0 (runs in the background) | 1 |
| The agent waits per prompt | about 125 ms (estimate: 86 to 92 plus the shell) | 25 ms or less | 2 |
| CPU work per edit hook | 90 ms | 20 ms or less | 2 |
| Git runs in 10 s of constant changes, Files panel | 134 | 10 or fewer | 1 |
| Git runs in an idle minute, Files and Review in front | about 22 (from the code) | 12 or fewer, then 2 or fewer | 1, 3 |
| Redraws the kit causes in an idle minute | not known | 5 or fewer | 1 |
| The kit's share of Herdr's CPU with one agent working | not known | under 2 % of one core | 1 |
| The worker's private memory with 8 repositories | 4 MB with 2 | 30 MB or less | 3 |

**Not goals:** a rewrite of the views, a fork of Herdr, making the worker required, and speeding up another machine over
SSH beyond what fewer runs bring.

## Rules for every phase

- The kit keeps working without the worker, on Linux and macOS, and on another machine. The worker is only a faster way
  to the same answer.
- The formats in `~/.claude/run/` stay as they are: old and new hooks must be able to work side by side.
- Nothing in the tab row, the sidebar or the pane header may start to jump.
- Fresh enough is part of correct: a change made by an agent shows in Files within 1 s of its last write.
- Each change states its number before and after in its pull request. A change that does not move its number is not merged.

## Phase 0: measure

Without this the later phases are guesses.

Done in #305 (`src/bench.py`, `src/scenes.py`), except Herdr's CPU with and without the kit: in a second window it depends
on what the person does in theirs, so the counts are used instead.

1. `src/bench.py`: the measurements above against scratch folders (generated repositories, a home of its own), printed
   as a table and as JSON. It never touches the real home or a real repository.
2. A count of Git runs: a second Herdr window with its own home, started with `GIT_TRACE2_EVENT` set to a file. Three
   scenes of a minute each: idle, an agent editing, a build writing into an ignored folder.
3. A count of redraws per mod, from a scratch copy of the mods that counts its `render` calls.
4. Herdr's CPU for the same scenes with the kit, without it, and with the kit but a still icon.

**Done when** the two "not known" rows above have numbers, and the bench gives the same medians within 15 % twice.

## Phase 1: stop needless work

No new parts, and all platforms gain. In this order:

| # | Change | How |
|---|---|---|
| 1.1 | A floor under the Files panel's refresh | At least 1 s between two refreshes caused by the watch, doubling to 8 s while changes keep coming, as the added folders do already with `hurry`. One more read 300 ms after it goes quiet, so the last change is never missed |
| 1.2 | No fading icon (done, #303) | Herdr's own still icon and turning circle again, at the maintainer's request. Herdr 0.1.21 draws that circle without redrawing the view, and the kit's copy of the sidebar goes |
| 1.3 | A chip that draws only on change | The status line script leaves the file alone when only the time differs and the last write is under 30 s old. The chip compares what it read with what it shows before `cx.notify()` |
| 1.4 | The edit hook in the background | `"async": true` for Claude Code's `PostToolUse` hook, and `args` in place of a command line, which starts Python without Git Bash |
| 1.5 | Fewer Git runs in Review | `git status --porcelain=v2 --branch` tells branch, HEAD and changes in one run instead of three |
| 1.6 | The root remembered | Files and Review keep a folder's repository root, and ask again when `.git` is gone or the folder changes |
| 1.7 | Worker 0.2.1 | Already merged: publish it, name it in `src/worker.json`, and start it directly instead of through PowerShell (186 ms) |

Risks:

- **1.4, order.** Two background hooks can finish in either order. The file's lock keeps entries whole; the time must be
  the hook's start, not its write.
- **1.4, older versions.** A Claude Code that does not know `args` would start plain `python`. The installer must check
  the version first and keep today's command line below it. The first version with `args` is still to be found out.
- **Codex** keeps its command lines: a changed one makes its user trust the hooks again. Whether it knows `async` and
  `args` is not checked.

**Done when** the Phase 1 targets hold, and a file written by an agent still shows in Files within 1 s.

## Phase 2: native hooks

`herdr-kit-core.exe hook` does what the three Python scripts do. It reads the event from its input and tells by
`hook_event_name` what to do, so it needs no argument to be right.

- **No running worker needed.** The hook does its work and ends. A hook that depends on a service fails when the service
  is asleep, and the worker stops after five idle minutes.
- **Order of moving:** the edit hook, then the status line, then the turn hook. The turn hook is 830 lines and holds the
  transcript reading for two agents. Its first step moves only the start: the program answers the agent at once and runs
  the snapshot in the Python script as today. The snapshot itself moves only if Phase 0's numbers ask for it.
- **The same answers.** Recorded events, without private content, run through both versions, and the files they write are
  compared. This test stays in the repository as long as both versions do.
- **Python stays** as the way for everyone without the worker, and for Linux and macOS.
- **The status line** always runs through a shell in Claude Code, so it goes from 86 to about 54 ms and no further.
- **Installing.** `install --worker` writes the new command lines and `uninstall` puts the old ones back *before* it
  removes the program. `status` says which version runs. A program in use is renamed and replaced, as the installer does
  now.
- **Codex** moves only when its user asks (`--native-hooks`), as it means trusting the hooks again.

HTTP hooks were considered and are not used: they would save the process start too, but need the worker to be running
at a fixed address, and the documentation does not list the events they work for.

Risk: the program is not signed, and a virus scanner may check it at every start. Measure on a PC with a company's
scanner before making it the default for `--worker`.

**Done when** the comparison passes for both agents, and the Phase 2 targets hold.

## Phase 3: one watcher that tells

Today Herdr watches a folder for the mods and the worker watches it again for itself, and each mod then asks Git on
its own. The worker becomes the one place that knows a repository's state.

- **A new request, `changes`:** `{dir, since}`. The worker answers when the repository's state differs from number `since`, or
  after 20 s with "nothing new". The answer has the new number, branch, HEAD and status. Files, Review and the viewer's diff
  use the same one.
- **It filters first.** Changes in ignored folders and in Git's object store do not count. A build in `target/` then
  causes no Git run at all.
- **It waits for quiet.** 200 ms without a change, at most 1 s, then one `git status` for everyone.
- **Long requests get threads of their own.** The worker has six; waiting mods would use them up. At most 16 wait at once,
  and one more gets "ask again later".
- **A plain long request rather than a WebSocket.** It needs no new protocol in the worker, and a mod that is closed or
  reloaded simply drops it.
- **Never trust the watch alone.** A lost event, a watch that failed or a linked worktree means a plain status every 60 s,
  as now.
- **Logs:** a request `tail` (`{path, from}`) replaces `wc` and `tail` every second.
- **Without the worker** the mods keep the Phase 1 way. The choice is made in `core.js`, so a mod has one call for both.

Risks: ignore rules are easy to get wrong, so a path the worker is not sure about counts as a change; and memory grows
with repositories, so the limit of eight stays, dropping the one used longest ago instead of any one.

The worker stays Windows only for now. Linux and macOS would gain less: starting a program is cheaper there.

**Done when** an idle minute has at most 2 Git runs, a build in an ignored folder causes none, and pulling the worker away
in the middle leaves every view working.

## Phase 4: requests to Herdr

| Request | Why |
|---|---|
| `watchFolder` that can leave out folders on Windows and macOS | On Linux it skips ignored folders already |
| Folder listing and file size for mods, outside the home folder | Saves the `ls`, `wc` and PowerShell runs for everyone without the worker |
| The sidebar asks Git about a place only when its `HEAD` or refs changed, and in one run instead of four | It asks after every change inside `.git`, an object or the index included, and each minute: with the kit's own runs gone this is most of what is left |

Nothing in Phases 1 to 3 waits for these.

## Order, versions and stopping

| Phase | Kit version | Needs from the user |
|---|---|---|
| 0 | none (tools only) | nothing |
| 1 | next minor | run the installer again |
| 2 | next minor, with worker 0.3 | `install --worker`; Codex users who want it trust the hooks once |
| 3 | next minor, with worker 0.4 | `install --worker` |

One issue and one pull request per numbered change. After each phase the bench runs again and this document's table is
updated. If Phase 1 already brings the kit under 2 % of a core, Phase 3 is worth it only for large repositories, and may
be dropped.

## Decisions

Taken by the maintainer on 2026-12-23:

1. **The Terminator is removed** (#301), and then the fading icon too (#303): working agents look as Herdr shows them.
2. **Native hooks come with `--worker`** for Claude Code, after a check with a company virus scanner. Codex users ask for
   them with `--native-hooks`.
3. **No worker for Linux and macOS for now.** They keep the way without it.

## Sources

- Hooks and status line: the Claude Code documentation, `code.claude.com/docs/en/hooks` and `/statusline`, read 2026-12-23.
- Herdr: `github.com/herdrdev/herdr-app`, tag `v0.1.21` and commit `3178841` (`materialize.rs` for loops, `files.rs` for
  watching, `sandbox.rs` for the time limits), and the `AGENTS.md` it installs.

## Changed while building (#314)

`md-view/repo.js` keeps a repository's root, branch and status for all views of the kit, and Git runs only after a change
that is not in an ignored folder (`--ignored=matching` names those). It works without the worker, on every system, so the
`changes` op planned for the worker in Phase 3 is not needed: it would answer what the views already know. No feature had
to go for it. What still runs Git by itself: one `status` after a change (at most one a second, then less often), Review's
line counts while it is in front, and the turn hook.

## The worker's hooks (#313)

`herdr-kit-core.exe hook` and `statusline` do the hooks' work; the snapshot of a turn stays in Python, started apart. In
`core/compare.py` 19 events give the same files as Python. The agent waits 13 to 15 ms at a prompt in place of 73. They are
on request (`--native-hooks`), not on by default: nobody has tried them against a company's virus scanner yet. The log viewer
follows a log through the worker's `tail` op, without the process each second that `wc` costs.

## The whole window, with and without the kit

Processor time of a test window and every process it started, on Windows, as a share of one core. Two runs each, with the Files
panel shown in both and the window treated as the active one throughout. The agents' hooks are not in it.

| | Herdr's own layout | With the kit |
|---|---|---|
| Nothing happens, 12 s | 9 to 11 %, 12 processes | 5 to 6 %, 2 processes |
| A file written every 0.1 s, 12 s | 177 to 185 %, 342 to 376 processes | 9 to 10 %, 10 processes |

The kit waits longer between Git runs while files keep changing, so in such a burst its marks can be some seconds behind.
Herdr's own mods rest while their window is not the active one; a first measurement that left this out swung between 6 and
183 %.

## The snapshot of a turn stays in Python

Review's sessions and turns and the agents overview are made from it, so it is not dropped. It costs 38 ms when nothing
changed, nearly all of it Git's, plus some 56 ms for Python to start, and nobody waits for it: it runs after the hook has
answered. In Rust it would save the start and not Git's part.
