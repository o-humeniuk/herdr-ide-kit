# Changelog

## 1.14.0

New:

- Viewer: a table wider than the view wraps its long cells, and one still too wide scrolls sideways with a bar under it.
  Its cells no longer run over each other (#372).

Fixed:

- Tab row: a click on a terminal's tab showed "md-view.tab failed" (#371).

## 1.13.2

New:

- The viewer's keys do the same in the file, on its tab and on the file selected in the Files panel: Alt+H history, Alt+B
  blame, Ctrl+D diff, Ctrl+F find, Ctrl+G go to line, Ctrl+F12 outline, Ctrl+Enter to the agent. On a folder Alt+H and
  Alt+B open its History tab (#356).
- Files: git in the right-click menu: diff with the last commit, history, blame, and what is not committed in Review (#356).
- Viewer: the caret is in the text after opening a file and after closing Find, a note, the diff or the history. The diff,
  the preview and logs scroll by key. Blame opens at the caret's line and moves by key (#364).
- Review: V goes on to the next file not viewed; Ctrl+F filters the paths, Ctrl+F4 closes the tab. History has Ctrl+E and
  Ctrl+F4 (#360, #362).
- Lists: the selected row has a colour of its own, apart from the row under the mouse (#365).
- Find in files: when nothing is found, it names the options that are on and their keys (#366).

Fixed:

- Alt+H did nothing: Herdr takes it for the pane to the left. The installer binds it in the viewer and the Files panel only,
  and Ctrl+- (close all folders) in the Files panel (#356).
- Review: Viewed marks were erased by a look at another comparison, and V after F7 marked another file (#360).
- Review: a note on a commit, a pull request or an earlier turn quotes the lines on show, and tells the agent which commit
  they are in (#361).
- A typed note is no longer lost with Esc or when it cannot be saved, nor edits with Reload after a conflict (#362, #363).
- Find usages no longer changes the options of the next search (#366).
- Turn hook: a turn that changed `yarn.lock` or another `*.lock` file was not recorded where git changes line ends; nor one
  that ended in another repository than it began in. Two agents ending a turn at once no longer make a repository rest for
  an hour (#357).
- File history: two versions compared stay in order after a commit, and a commit elsewhere no longer makes it flash (#356).

## 1.13.1

New:

- Viewer: File history (Alt+H) shows the commits that changed the file, across renames, and what each one changed. Blame
  (Alt+B) shows who changed each line and when. Either opens the commit in Review (#32).
- Review: Pull request in the compare menu. Type `branch` or `target...branch`, or pick a branch; both are fetched and
  compared without a checkout (#33).
- Files on another machine can be edited, have go to declaration, usages and review notes, and show the marks of the agents
  that run there. `install --hooks-only` puts only the hooks on a machine without Herdr (#47).
- Viewer: unsaved edits are kept as a draft, and the tab's ✕ asks before it closes them (#197).

Speed:

- Diffs with very long lines, such as minified files, are built in time. Before, Herdr could stop them and they never
  showed (#340).
- A build or an install that changes thousands of files no longer holds up Files and Review (#337).
- Review reads the diffs again after a change, but makes only those anew whose text is different (#338).
- Files: added folders draw again only when something in them changed (#341). The sidebar asks Git only when a branch or its
  commits moved (#324).
- Log viewer: several MB at once are taken in parts; more than 4 MB, and the end of the log is shown (#342).
- File history is read again for a commit, not for every save (#344).
- Markdown preview: the outline draws only what is in sight. A table over 600 cells scrolls as plain text, one line a row,
  without links; before, only one over 150 rows did (#343).
- Turn hook: outside a repository the transcript is no longer read again at every turn end, and a repository whose new files
  take Git over a minute is left alone for an hour (#345).

Fixed:

- Agents overview: a repository's branch and changes show again (#336).
- Files and Review: marks no longer stay old after a very large burst of changes (#337).
- Review: a changed line that is changed again shows in the one scroll (#338).
- Viewer: a file that changed while the Herdr window was not the active one is read when it is again (#339).

## 1.13.0

Speed:

- The kit runs Git only when something in a repository changed, and its views share the answer. With an agent editing for
  ten seconds it takes 5 Git runs instead of 129; with a build writing into ignored folders none instead of 132; with
  Files and Review open and nothing changing, one check every five minutes (#307, #311, #314).
- The Files panel and the usage chip draw again only when something in them changed. While files keep changing the marks
  are read once a second at most, then less often, down to every eight seconds (#307, #309).
- Claude Code no longer waits for the edit hook, and starts the kit's hooks without a shell (Claude Code 2.1.139 and
  later; an older one keeps the lines it had). Codex's hooks stay as they are and need no new trust (#309).
- Windows: worker 0.3.0. It follows an open log without starting a program each second, and it can run the agent's hooks
  and status line instead of Python: a prompt then waits about 16 ms instead of 84. That is off until you ask for it with
  `install --native-hooks`; the program is not signed, so try it against your virus scanner first (#313, #317).

Changed:

- The working icons are Herdr's own again, a still icon and a turning circle; the Terminator is gone (#301, #303).

Fixed:

- Review leaves out what had changed in a repository before the session first worked in it (#297).
- Find in files on Windows searches for the text as you typed it, also with `{2}`, `*`, `~` or quotes in it.
- The Files panel no longer waits for the worker to end when it starts it (#293).
- The usage window shows five sessions without a scroll bar.

## 1.12.2

Speed:

- Files, the search dialogs and Review answer faster: diffs are built for what is visible and Git's answers are reused (#277).
- Windows: an optional worker, a small local program, makes the Files panel and file search faster still. `install --worker`
  downloads it, checks its sha256 and keeps it up to date; `uninstall` removes it. It is built on GitHub and is not
  signed. The kit works the same without it (#277, #281, #285, #286).

Files panel:

- One row is selected at a time (#279).
- Folders that are Git repositories inside another folder show their branch (#283).

## 1.12.1

- Names and prompts that are not in English are read correctly on Windows: file names in the marks and in Review, the
  prompts of a session's turns, and what Reviewer's view gets from git (#273).
- The usage chip and its window stay with the agent of the space that is shown while a viewer or Review is in front (#271).
- The README says more about limits: marks come from the agents' edit tools only, not from files a command writes. With
  Codex a goal shows only where Codex keeps one, and ✦ in History needs commit attribution to be on in its account.

## 1.12.0

The kit works with Codex as well as Claude Code, alone or side by side:

- The installer sets up each agent it finds (`--agent claude`, `codex` or `both`; `--codex-home`): for Codex the hooks in
  `hooks.json` and the Markdown path rule in `AGENTS.md`. Your own hooks stay, and stale copies of the kit's are replaced.
  Codex skips the hooks until you trust them once with `/hooks`; `status` names the ones still waiting.
- Marks on changed files, Review with its sessions, turns and plans, the Agents overview, History's ✦, the review notes
  and everything that is sent to the prompt work for Codex sessions, and the texts name the agent that runs.
- Reviewer's view can run on Codex, and `codex review` beside `/code-review`.
- What Codex has no equivalent for is listed in the README's table.

Usage:

- The chip shows the icon of the agent the limits belong to, instead of the model and effort.
- Its window is redrawn, with a page for Claude and one for Codex. Click the model or the effort to change it: the kit
  types the agent's own command while the agent waits for you, and says why when it cannot be changed now.
- When a plan limit is reached the window says so, and when the agent works again.

Look:

- All the kit's views share one quieter look: flat dark surfaces, cards with a thin edge, filled pills, softer text.
  An error in a view shows in a card with Copy details.
- A working agent's icon slowly fades and comes back in the sidebar and the tab row, in place of the turning circle, with
  a yellow dot at the end of its sidebar row. The pane header of an agent alone in its tab shows the folder and branch
  only. For this the installer makes copies of Herdr's sidebar and pane header, as it did of the tab row;
  `--no-working-icon` leaves them alone.

Installer:

- `uninstall` leaves the agent's folder as it was before the install (#223), and the turn hook is named after what it
  does for Review (#236).

Run the installer again to get the new hooks, and start new sessions.

## 1.11.0

Review (Ctrl+Shift+D):

- The Overview has a Plan section: the session's superpowers spec, its plan and the task ledger of a subagent-driven
  run (`.superpowers/sdd/<plan>/progress.md`), each opening in the Plan tab. The ledger on show there is read again
  as tasks finish.
- Plans are found under `plans/` with subfolders (`.claude/plans/<topic>/plan.md`), in `docs/superpowers/specs/`,
  and in paths with spaces.
- Files Claude wrote that git ignores are listed in the Overview, which no longer says nothing changed. While the
  agent works it says that the turn under way shows when it ends.
- An earlier session of a terminal (before `/clear`) keeps its own name and no longer shows as working. The session
  menu lists every agent of the space with its current session.

The turn hook changed: run the installer again to get it.

## 1.10.0

Review (Ctrl+Shift+D), as the Claude app shows a session:

- Overview, Changes and Plan are always there, about the session named in the header (the space's agent's current
  one, or an earlier one). What Changes compares is picked in its toolbar: Claude's edits, one turn by its prompt,
  Uncommitted, Branch, Last commits or Commit. The last turn is no choice of its own any more.
- Changes in one scroll: every file's diff under a bar with its path, + / −, New / Deleted, a Viewed box and ⋯.
  Viewed folds a file to its bar. ≡ shows the file list and the notes; View has One file at a time. F7 / Shift+F7 go
  from change to change across the files, each at the top.
- A session that worked in several repositories shows each under its name and branch, in the Overview and in
  Changes; a turn shows the same turn in each.
- Risk marks from the path and size alone (migrations, security, dependencies, build and deploy, deleted code, large
  changes high; configuration, shared code, code with no test medium): on each file's bar, counted in the summary,
  "Where to look first" in the Overview, Riskiest files first in the View menu.
- Reviewer's view, on Sonnet, Opus or Fable, only when asked: a quick review by a fresh Claude that reads the diff,
  the goal and the prompts with no tools; or Claude Code's own /code-review at a level from low to max, in the
  background and read only. Their points show per file, and Add as notes makes review notes of them.

The turn hook snapshots every repository a session works in (`session-repos.json`), and the kit's hooks pass over
the reviews. Run the installer again to get them.

## 1.9.0

Review (Ctrl+Shift+D), what an agent did:

- One menu picks what to review, in place of five buttons: the agent's session, its last turn, an earlier session in
  the repository, Uncommitted, Branch, Last commits or Commit. A repository opens on the agent's session once the
  turn hook saved one.
- A summary says in a sentence what is shown and what the agent is doing, then counts files and lines, new, changed
  and deleted files, whether a test changed (marked when code changed and no test did), viewed files and notes to send.
- A session has three pages, as the Claude app shows one. Overview: status, the `/goal` and whether it is met, the
  changes and what Claude wrote outside the repository, the turns with the start of each prompt, what ran in the
  background, and the session's details. Changes: the diffs, all turns or one. Plan: the plan files it wrote, read or
  was pointed at, drawn to read, as Markdown, or in the viewer.
- The diff's header keeps ↑ ↓, Viewed and Open; side by side, whitespace and context are in a View menu.
- The file list showed nothing when a file at the top of the repository sorted after a folder: fixed.

The turn hook keeps each session's turns, the first 160 characters of each prompt, and from the session's transcript
the goal, plan files, the files Claude wrote and the model, in `~/.claude/run/herdr-recent/sessions/`. Run the
installer again to get the new hook.

## 1.8.2

Files panel:

- Remove folder is on the terminal's own folder too: the space's panel then shows only the other folders, and does not
  read that one. "Show … again" under the tree, or adding the folder again, brings it back.
- A git worktree's root shows its branch. It said "git".

## 1.8.1

New:

- Ctrl+Shift+H opens History on what is selected: the file in the viewer in front or the row picked in the Files
  panel, whichever was selected last. A folder or file shows only the commits that changed it (a file across
  renames), with Whole repository to go back; a root, or nothing selected, the whole repository. When the agent's
  folder is not a repository, the space's first one opens instead of asking to choose.

## 1.8.0

New:

- History tab ("History: the repository's log" in the palette): the commits newest first, with branches, tags and a ✦
  on Claude's, This branch or All branches, a filter, a search of messages and authors, and go to a hash, branch or
  tag. A commit's message and files; Enter or a file opens it in Review's Commit mode. Several repositories of a
  space (its folder, the agent's, the Files panel's added folders) through the title. Read only.
- Review's Last turn: what the agent's last turn changed, commands included, saved by a Claude Code hook the installer
  adds (it runs in the background; a prompt waits about 0.1 s). Review's Uncommitted mode: only what is not committed.
- Agents overview ("Agents: what each one changed"): one row per running agent with its branch, files changed, last
  turn, what it left running (shells, subagents, helper terminals) and review notes not sent.
- Send a terminal's output to Claude from the palette; Review notes follow the lines they were made on.
- Viewer: file structure for code (Ctrl+F12), Back and Forward per space (Ctrl+Alt+← / →), Go to line (Ctrl+G),
  Recent files (Ctrl+E), close the tab (Ctrl+F4, asking before dropping edits, with Save and close), at most 10 viewer
  tabs in a space, and it follows the file when it changes on disk.
- Find in files keeps the last search, takes the selection, and has Match case, Words and Regex; Find file opens
  `Foo.java:120` at its line; links take `path:12-30` and Maven's `path:[12,5]`; Markdown links open in the viewer.
- Files panel: works from the keyboard, shows changes inside closed folders.
- Search covers the space's folders, all of them by default; Find file, Find in files, Recent files, the viewer and
  Ctrl+click also on another machine.

Fixed:

- Send to Claude and Send review go to the agent working on the file and never answer its question.
- The hooks keep every update when agents write at once; F7 no longer stops at a file's last change; Find usages
  searches the file's repository; a large diff or Markdown file shows; a file that is not UTF-8 says so.
- Uninstall removes a CLAUDE.md the install made, instead of leaving it empty.

Faster:

- Find in files on Windows 4 to 7 times; Find file's first result about twice; Review's refresh, the Files panel and
  the viewer start far fewer processes, and hidden tabs and panels rest. The turn hook reads only what changed since
  its last snapshot.

## 1.7.0

- Quick edit in the viewer: Edit makes the code view writable, Ctrl+S saves and keeps the file's line ends. When the
  file changed on disk since it was read (Claude edited it), nothing is overwritten: save anyway, or reload. A ● marks
  unsaved edits, and Esc asks before dropping them.
- Files panel menu: Copy the file or folder itself (to paste in Explorer or Finder), Show in Explorer (Finder), Open
  terminal here, and Delete to the Recycle Bin (Trash) after asking.

## 1.6.0

- Logs: a `.log` file opens at its end, also when it is hundreds of MB, and follows what is added until you scroll
  up. ERROR and WARN lines are coloured; a filter keeps the lines that hold its text, and Enter goes to the next error.
- Stack frames: `at a.b.C.m(C.java:123)` opens `C.java` at line 123, found in this repository and the ones around it.
  Click it in a log, press Ctrl+B on it in the viewer, or select it in a terminal and run "Open stack frame from the
  terminal selection" from the palette. A JDK or library frame says it is not in these repositories.

## 1.5.0

- Go to declaration in the viewer (Ctrl+B, Ctrl+click, or Declaration): a Java type opens its file at the class line,
  with the `import` choosing between files of the same name; an ExtJS class name opens its `Ext.define`, an `xtype` the
  file with its `widget.` alias. A name this repository does not have opens Find file on all repositories around it.
- Find usages (Alt+F7, or Usages): the name under the cursor as a whole word in Find in files.

## 1.4.0

Review a branch without an IDE:

- Review tab (Ctrl+Shift+D): every file the branch changed against its base, uncommitted and untracked files
  included, grouped by folder with a path filter. The base is the merge base with `origin/HEAD` or a branch you type,
  the last N commits, or one commit, kept per repository. A Viewed tick per file, cleared when the file changes again.
  F7 / Shift+F7 go from change to change, on into the next file.
- A new diff, in the Review tab and behind the viewer's Diff button: side by side or unified, syntax colours, the
  changed words marked, ignore whitespace, more context up to the whole file, and no cut after 6,000 lines.
- Review notes: on lines of the diff (N) or of the viewer (Alt+N, or Note). They are kept per repository and branch,
  also over a restart, until Send review puts them into Claude's prompt as one list, without submitting it.
- The viewer shows FreeMarker `.ftlh`, JSP, `.xhtml` and BIRT `.rptlibrary` files as code.

## 1.3.0

Files panel, folders added beside the terminal's own:

- A change on disk shows at once: the first eight added folders are watched. A drive root and further folders are
  still read every 10 seconds.
- A folder that holds several repositories gets git marks for the open ones, up to eight.
- Little work on battery: nothing is read while Herdr is not the window in front, a folder that keeps changing is read
  less often, and repositories are found from the folder listing without starting git.

## 1.2.3

Files panel, folders added beside the terminal's own:

- A file opened from an added folder is selected there. The project's tree used to be replaced by the file's folder.
- The list of added folders belongs to the space. It used to be shared by all spaces made in the same folder; each of
  them starts from that list.
- The root of a drive (`D:\`) can be added.
- A folder with more than 500 entries keeps all its sub-folders and says that the list was cut.
- A folder that is gone shows "Cannot open this folder" instead of its old files.
- Open sub-folders are kept when you go to another space and come back.

## 1.2.2

- Files panel: only the rows on screen are drawn. With many folders open the panel used to stop with "This view could
  not be re-rendered", because Herdr cuts off a render that runs longer than about 50 ms.
- Files panel: the right-click actions are a strip under the tree. An added folder is removed from there.

## 1.2.1

- Files panel: folders open without a wait on Windows. Listings come from Git's `ls` instead of one PowerShell start
  per folder, one run lists every open folder, and closed folders in view are read before they are clicked.

## 1.2.0

- Claude usage: a chip in the tab row with the model, the effort and the 5-hour and 7-day limits, and a dialog with
  reset times, sessions and tokens by window, model, day and project.
- Files panel: the terminal's folder is a root row with its full path; other folders can be added beside it.

## 1.1.0

- Ctrl+click on `path:12` opens the file at that line.
- Find in files, and a recent files switcher.
- Viewer: Markdown outline, diff against the last commit, copy path, send to Claude.
- Files panel: files Claude Code changed are marked, apart from the ones it created.

## 1.0.0

- The viewer tab for Markdown and code, the Files panel with file-type icons and marks for new files, the find file
  dialog, and the installer.
