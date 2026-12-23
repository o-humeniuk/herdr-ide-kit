# Herdr IDE kit: working on the mods

Mods for the Herdr desktop app (`herdr-app`) that give it an IDE-like file workflow beside Claude Code and Codex, and the
installer that puts them on a machine. `README.md` says what each part does for its user; this file is for changing
them.

## Where things are

| Path | What |
|---|---|
| `mods/<name>/` | A mod as installed: `mod.json`, `main.js` (default export, a class extending `View`), helpers |
| `hooks/` | `herdr-recent-file.py` (PostToolUse hook), `herdr-turn.py` (SessionStart, UserPromptSubmit and Stop: the work tree per turn, and Codex's limits), both run by Claude Code and Codex, and `herdr-usage-statusline.py` (Claude Code's status line) |
| `src/kit.py` | The installer's code: install, status, uninstall, layout and settings changes |
| `core/` | The optional Windows worker in Rust. `core/src/hook.rs` does what the hooks in `hooks/` do (`--native-hooks`): change both, and run `core/compare.py`, which checks that they save the same. `src/worker.json` names the published build the installer downloads |
| `src/sync.py`, `pull.py`, `build.py`, `prompt.py`, `page.py` | Build scripts, see "Build and release" |
| `src/bench.py`, `src/scenes.py` | Times the hooks, Git and the worker; counts Git runs and redraws in a test window. Run both before and after a change made for speed |
| `tests/` | `python -m unittest discover -s tests`: hooks, snapshot and installer, without Herdr; GitHub runs them for every pull request (`tests.yml`). `tests/window/` opens a second Herdr window and is run by hand, two at a time at most; let one end by itself, for a killed one leaves its space and folder behind |
| `dist/` | Built: `herdr-ide-kit.py`, `manifest.json`, `INSTALL-PROMPT.txt`. Never edit by hand |

Herdr's own documentation is on the machine, in the Herdr home (`~/.config/herdr-app`, or `$HERDR_APP_HOME`):
`AGENTS.md`, `herdr.d.ts` and `gpui-kit.d.ts`. Read the part you need before using an API; do not guess one.

## The mods are developed live

Herdr reloads a mod when its file is saved, so the working copy is `<herdr home>/mods/<name>/`, not this repository.

1. Edit the mod in the Herdr home.
2. `herdr-app check <mod folder>` loads it and renders once. It must pass.
3. `herdr-app status` must show `"errors": []`.
4. `python src/pull.py` brings the live mods and scripts into `mods/` and `hooks/`.

Never edit `mods/` here and expect it to run: pull overwrites it from the live folders.

## Shared code has one source

A mod cannot import from another mod, so shared files are copied. Edit the source, never a copy; `src/sync.py` (run
by `pull.py`) makes the copies, and `build.py` refuses to build when one differs.

| Source | Copied to |
|---|---|
| `md-view/style.js` | every other mod; the installer puts it into `ide-tabs` too |
| `md-view/open.js` | `claude-files`, `file-find`, `text-find`, `recent-files`, `review`, `stack-frame`, `send-output`, `agents-overview`, `history` |
| `md-view/repo.js` | `claude-files`, `file-find`, `text-find`, `recent-files`, `review`, `stack-frame`, `agents-overview`, `history`: the root, branch and status of a repository, and a machine's home folder. Ask it, not git: it runs git once for all views |
| `review/diff.js`, `review/notes.js` | `md-view` (the viewer's diff and its review notes); `notes.js` also `agents-overview` |
| `md-view/frames.js`, `md-view/goto.js` | `stack-frame` (a stack frame from a terminal's selection) |
| `file-find/main.js`, `file-find/types.js` | `text-find`, `recent-files` (the same dialog; `mode.js` says which) |
| `file-find/core.js` | `md-view`, `text-find`, `recent-files`, `claude-files` (optional local Rust helper) |
| `claude-usage/chip.js` | `ide-tabs`, by the installer, on the user's machine |

`file-find/types.js` repeats the file-type table of `claude-files/main.js`. Keep the two in step by hand.

`ide-tabs`, `ide-side` and `ide-pane` are not in the repository. The installer makes them from the `sheet-tabs`,
`sheet-side` and `sheet-pane` mods of the Herdr it finds, with the text patches in `COPIES` (`src/kit.py`). A patch whose
text is not found exactly once leaves Herdr's own mod in place, and so does a copy that does not load. After changing
`chip.js` or a patch, run the installer here to remake them.

## The look

`md-view/style.js` is the only place for colours, fonts and shapes: `theme()` in place of Herdr's own, `page`, `card`,
`pill` and `num` for the shapes, and `guard(View)` at the end of a mod, which shows a render error in the kit's own card.
Do not write a colour into a mod, except for syntax, diffs, file types and the agents' own colours. Nothing in the tab row,
the sidebar or the pane header may jump or move the text beside it: they are in sight all day.

## Claude Code and Codex

- Both agents run the same hooks and save in `~/.claude/run/` in one form, so a mod reads one format. Codex's transcript is
  read in `herdr-turn.py` (`read_codex`), its tokens in `claude-usage/usage.py`.
- Codex edits with `apply_patch`: the files are in the patch text, and one call can change several.
- Codex skips a new or changed hook until its user trusts it with `/hooks`. Never write that trust for them. A changed
  command line, not a changed script, asks for trust again: keep the command lines stable.
- Codex runs no status line command and does not tell what it leaves running. Where it has no equivalent, hide the feature
  or say so plainly, and add it to the table in `README.md`.
- Text in the interface names the agent that runs (`agentKind`, `agentWord` in `md-view/open.js`), never always Claude.

## What Herdr does to a mod

These cost a day each to find. Keep to them.

- **`render` has about 50 ms.** Past that Herdr stops it and shows "This view could not be re-rendered … interrupted".
  30 ms passes, 60 ms fails. `init` is cut off the same way.
- **A background step has about 700 ms.** In a `cx.spawn` task the code between two `await`s is one step: 500 ms
  finishes, about 700 ms is interrupted. Split long work with `await cx.sleep(1)` (Review and the viewer's diff build
  in parts of 1,000 lines). An `exec` round trip costs about 45 ms on Windows and about 100 ms on a remote machine.
- **Long lists go through `v_virtual_list`.** A plain column of a few hundred rows of elements is already too slow.
  Inside its row renderer no handlers are allowed: take clicks with `on_item_click` and `on_item_secondary_click` on
  the list, and put buttons outside it.
- **The top of a mod's file is shared by all copies of the mod.** Keep per-copy state in the class. At the top keep
  plain values only, never a promise still running or a "busy" flag: Herdr drops a copy's running work when the copy
  closes, and another copy would wait for it for ever.
- **Keep `render` free of side effects that need finishing.** A render that is cut off stops where it is.
- **A new mod folder must arrive whole.** Herdr docks a mod that shows up without its `mod.json`. Build it beside
  `mods/` and move the folder in (the installer and `sync.py` do this).
- **Every process start is paid for.** On Windows PowerShell takes 0.5 s or more to start, Python 0.17 s, Git's
  `usr/bin/ls.exe` 0.03 s. List many folders in one run. Herdr has no folder listing of its own for mods.
- **`exec` rejects when the program cannot start**, and has a timeout (30 s by default). Always pass one, and catch.
- **`localStorage` can read empty in a task.** A read in a `cx.spawn` task that has waited came back `undefined` some
  60 ms after a switch to a viewer tab. Read it in `init`, keep the value, and write from the kept value.
- **Hide vs reload.** Hiding a panel or switching tabs keeps the copy; saving one of the mod's files reloads it.

## Testing without disturbing the user

- Never move the pointer or press keys in the person's Herdr window, and never open test tabs or dialogs there.
- `herdr-app check <folder>` works on any folder, also a scratch copy of a mod. `init` runs for real there
  (`checking()` is true); a `throw new Error(value)` in `init` reads a value back.
- A second window: copy the Herdr home, start `herdr-app` with `HERDR_APP_HOME=<copy>`, and drive it with
  `herdr-app do <command> '<json>'`, `status` and `shot <file.png>` under the same variable. It shares the spaces of
  the first window, so make a test space first (`space.new` with `focus: false`) and point the copy's `view.json`
  `active` at it. Set `"frame.welcomed": "finished"` in the copy's `shared.json`, or the welcome dialog covers it.
  Close the window and the test spaces afterwards.
- A minimized test window may not be drawn (seen on battery), so a mod's state from its last render goes stale, and
  its `window().active` follows what the person does in their own window. A test driver makes what it needs itself.
- To exercise a handler without a click, call the method from a `cx.spawn` in a scratch copy and show the result in
  the view.
- `python src/build.py --version X.Y.Z --out DIR` builds an installer to try and leaves `dist/` alone.
- Test the installer against scratch folders: `--herdr-home DIR --claude-home DIR --codex-home DIR`, with Claude Code only,
  Codex only and both. Install twice (the second run
  must change nothing), check `status`, then `uninstall` and compare with the folders before.

## The installer

- It must be safe to run again, show its plan with `--dry-run`, back up everything it replaces to
  `<herdr home>/herdr-ide-kit-backup/<time>/`, and put all of it back on `uninstall`.
- It changes the user's own files (`keys.json`, a layout, Claude Code's `settings.json` and `CLAUDE.md`, Codex's
  `hooks.json` and `AGENTS.md`). Change the
  least possible, and keep what was there: a taken key is left alone, an existing status line still runs.
- Never edit Herdr's own layouts or mods. A personal copy of the layout is made and changed instead.

## Issues, branches and versions

GitHub Flow with version tags: `main` is what the next release is built from, and every change reaches it through a
pull request.

- Every change starts from a GitHub issue, labelled `bug`, `enhancement` or `documentation`; documentation and build
  changes too. A follow-up fix names the issue it follows (`Refs #<issue>`). File the issue before the work, and one
  for a rule the maintainer gives along the way.
- Work on a branch from `main`: `fix/<issue>-<short-name>`, `feat/<issue>-<short-name>`, `docs/<issue>-...` or
  `chore/<issue>-...`.
- A mod is still changed live first and then pulled into the branch. `pull.py` brings every live change at once, so
  finish one branch before starting the next.
- Open a pull request into `main` with `Fixes #<issue>` in its text. It carries one commit, no `dist/` and no
  version number: those belong to the release.
- Wait until its checks have passed (`gh pr checks --watch`), then merge it from the clone, never with GitHub's button or API, which write the account's own e-mail into the commit:
  `git merge --ff-only <branch>` on `main`, push `main`, delete the branch. GitHub then shows it as merged.
- Versions are `X.Y.Z`: a fix raises Z, a new feature Y, a change that needs a manual step from its user X.

## Working without asking

The maintainer's Claude Code sessions run this project end to end. Do not ask before each step:

- file and close issues, make branches, commit, push, open and merge pull requests, delete merged branches.

A release (version, build, tag) is made only when the maintainer asks for it: merged changes wait on `main` until then.
Once asked, build, tag and push it without further questions and confirm that the tag's download has the manifest's
sha256.

Ask only before what cannot be taken back or reaches other people: deleting a repository, a tag or a release,
rewriting pushed history, changing who can see something, and publishing the share page (`src/page.py`). Since 1.2.3
the share page is no longer updated: releases are on GitHub only.

The rules for the person's Herdr window stay as they are: never the pointer or keys there, tests in a second window.

## Build and release

```
python src/pull.py
python src/build.py --version X.Y.Z
```

1. On `main`, with the pull requests of the version merged: add the version to `CHANGELOG.md` and build.
2. Commit as `Herdr IDE kit X.Y.Z`, tag `vX.Y.Z`, push `main` and the tag. `dist/INSTALL-PROMPT.txt` downloads the
   installer from that tag and checks its sha256, so a version without its tag cannot be installed from the prompt.
3. The pushed tag runs `.github/workflows/release.yml`: it stops when the tag, `dist/manifest.json` and the
   installer's sha256 disagree, and else makes the GitHub release with the changelog entry and the installer.
4. The worker has versions of its own. After a change in `core/`: raise the version in `core/Cargo.toml` and `Cargo.lock`, merge, push the
   tag `worker-vX.Y.Z` (`.github/workflows/worker.yml` builds and publishes it), and put its url and sha256 into
   `src/worker.json` through a pull request before the kit's release. Never publish an .exe built on a person's machine.
5. `build.py` stops when a file carries a personal path (`C:/Users/...`, `/home/...`). Screenshots in `docs/img/`
   show a sample project only, never a real one.

`src/page.py` writes a share page into `page/` for a place that serves static files. `page/` and `artifact.json` are
not in the repository.

## Writing

Comments say why, in a line or two. User-facing text is plain: what it does and which key, no slogans. Paths in
documents use forward slashes.
