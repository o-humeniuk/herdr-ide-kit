Install the Herdr IDE kit on this machine.

It adds an IDE-like file workflow to the Herdr desktop app (herdr-app) for work with Claude Code and Codex: a viewer tab for
Markdown and code opened by Ctrl+click on a path (at the line of `path:12`), a Files panel with file-type icons that
marks the files the agent created or changed and shows several folders as roots, dialogs to find a file by name,
find text in files and switch between recent files, and a chip in the tab row with the agent's 5-hour and 7-day
limits, whose window also shows and changes its model and effort. Everything is in one Python installer, `herdr-ide-kit.py`
(version @VERSION@, sha256 `@SHA256@`).

@GET@
2. Check what is needed: `herdr-app --version` (tested with 0.1.21; the Herdr window must be open), Python 3.8 or
   newer, and git. If one is missing, tell me what to install and stop.
3. Run `python herdr-ide-kit.py status`, then `python herdr-ide-kit.py install --dry-run`. Show me the list of
   planned changes and wait for my OK. The installer changes Herdr's `mods/` (it also makes `ide-tabs`,
   `ide-side` and `ide-pane`, copies of Herdr's tab row, sidebar and pane header), my layout and `keys.json`. It sets up
   each agent it finds: Claude Code's `settings.json` (hooks, and `statusLine`: a status line I already have is kept and
   still shows) and `CLAUDE.md` (one section), Codex's `hooks.json` (hooks beside my own) and `AGENTS.md` (one section).
   `--agent claude`, `--agent codex` or `--agent both` chooses. Flags to leave a part out: `--no-keys`, `--no-hook`,
   `--no-usage` (tab row and status line), `--no-working-icon` (sidebar and pane header), `--no-rules`. If an earlier version of the kit is installed, the same command updates it.
   On Windows ask me whether I also want `--worker`: it downloads a small unsigned program (herdr-kit-core.exe, built on
   GitHub, checked by sha256) that makes the Files panel and file search faster. The kit works without it.
4. After my OK run `python herdr-ide-kit.py install` (with the flags I chose). Exit code 0 means done. Exit code 2 means something is left:
   read the list it prints (usually Herdr was not running: I start it and you run install again).
5. Confirm: `python herdr-ide-kit.py status` shows every part on, and `herdr-app status` has `"errors": []`.
6. Tell me to start a new session (the hooks, the status line and the rule load at start), that Codex skips the kit's
   hooks until I trust them with `/hooks` (do not write that trust into its `config.toml` for me), and
   that the usage chip left of the Files button fills in after that session's first reply. How to try the rest:
   Ctrl+click a path like `src/App.java:12` printed in a terminal; Shift twice finds a file, Ctrl+Shift+S finds
   text in files, Ctrl+Shift+R lists recent files; right-click a file in Files; in a viewer tab Ctrl+F finds,
   Ctrl+D shows the diff and Ctrl+Enter sends the selected lines to the agent's prompt.

Rules while you do this:
- Do not open test tabs or dialogs in my Herdr window: I may be typing there. `herdr-app check <mod folder>` and
  `herdr-app status` are safe.
- Do not edit Herdr's own layouts or mods, and do not copy files into `mods/` by hand: the installer does it in the
  order Herdr needs.
- Everything the installer replaces is kept in `<herdr home>/herdr-ide-kit-backup/`. To remove the kit:
  `python herdr-ide-kit.py uninstall`.
