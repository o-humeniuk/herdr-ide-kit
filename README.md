# Herdr IDE kit

Open, browse and search files in the [Herdr](https://github.com/herdrdev/herdr) desktop app the way you do in an IDE,
next to your Claude Code and Codex sessions, and review what the agent changed on a branch. Eleven mods, copies of three
of Herdr's own (tab row, sidebar, pane header), a few small scripts for the agents, one installer.

It works with Claude Code, with Codex, or with both side by side; [what works with which](#claude-code-and-codex).

Tested with herdr-app 0.1.21, Claude Code and Codex 0.179.0 on Windows 11. macOS and Linux are untested.

![A Markdown file in the viewer with its outline, the Files panel, and the usage chip in the tab row](docs/img/overview.png)

## What you get

| Part | What it does | How |
|---|---|---|
| File viewer | A file opens as a tab; two tabs of files with the same name also show their folder (`main.js · review`). The tab in front follows the file when it changes on disk (an agent's edit), at the same place, never over unsaved edits: at once on this computer, within 5 seconds on another machine. A space keeps at most 10 viewer tabs: opening another closes the one shown longest ago, never one being edited or a log following its end, and the new tab names the one it closed (Ctrl+Alt+← reopens it). Markdown is rendered with tables and highlighted code (a table over 150 rows or 600 cells scrolls in a box of its own, one line a row); other text opens as highlighted code with line numbers. A link in the preview to a file beside it opens in the viewer, at `#L40` or at a `#heading`; `#heading` alone goes to that section; web links open in the browser. A large file shows its first 391 KB, read-only, with its size; a program or other binary file says so, also on another machine. A folder opens in the system's file manager. | Ctrl+click a path in a terminal; `path:12`, `path:12-30`, `path#L12` and Maven's `path:[12,5]` open at that line |
| In the viewer | Find, Markdown outline, the structure of a Java, JavaScript, TypeScript or Python file (classes, methods and functions, with a filter: ↑↓ pick, Enter goes there; Ctrl+F12 opens it as a popup that closes after the jump, its button keeps it open; with the panel open, Ctrl+F12 goes to its filter), source or preview, diff against the last commit, send the selected lines to the agent's prompt. Under More, each with its key: copy as rich text, copy path, a review note on the selected lines, reload, go to line, Back, Forward, recent files, close the tab. Each button's tooltip names its key. A file opens with the cursor in its text, so the arrow keys and Page Up/Down work at once; in the preview, a diff and a log, which have none, ↑↓, Page Up/Down, Home and End scroll. A note closed with Esc is there again when the same lines are noted. In a code file Find names the match's line; Enter puts the cursor on the match, F3 and Shift+F3 go on, Esc returns to the find box. Back and Forward go through the places jumped to in this space (declarations, usages, search results, links, stack frames, the Files panel); each space has its own history. Go to line takes `120` or `120:5`. | Ctrl+F, Ctrl+G go to line, Ctrl+F12, Ctrl+Shift+V, Ctrl+D, Ctrl+Enter, Ctrl+Alt+← / →, Ctrl+E recent files, Ctrl+F4 closes the tab; Ctrl+Alt+C, Ctrl+Shift+C, Alt+N, F5 |
| File history | Every commit that changed the file, across renames. The one picked shows what it changed, how it differs from the file now, or the whole file as it was. Right-click a second version to compare the two. Enter, two clicks or Open commit shows the whole commit in Review. | Alt+H, or More; on a file selected in the Files panel too, or its right-click menu |
| Blame | The file with the author and date of each line's commit beside it; hover for its subject, click to see all of that commit's lines, twice to open it in Review. It opens at the cursor's line; ↑↓, Page Up/Down, Home and End move, Enter opens the commit. | Alt+B, or More; on a file selected in the Files panel too, or its right-click menu |
| Copy as rich text | The selection, or the whole file when nothing is selected, as formatted text: headings, lists, tables, code and links paste into Jira, Confluence or a mail as they look in the preview. A selection in a table copies the table. | Ctrl+Alt+C, or More |
| Go to declaration | In the viewer, on a name: a method, field, function, variable or nested type declared in the same file goes to that line first (Java, Kotlin, JavaScript, TypeScript, Python, by pattern). A Java type opens its file (the package of the `import` decides between files of the same name), an ExtJS class name its `Ext.define`, an `xtype` the file with its `widget.` alias, each at the declaring line. A name the repository does not have opens Find file on all the space's folders; a JDK type just says so. | Ctrl+B or Ctrl+click; Declaration |
| Quick edit | Edit makes the viewer's code view writable for a small fix; Ctrl+S saves and keeps the file's line ends. When the file changed on disk since it was read (the agent edited it), nothing is overwritten: save anyway, or reload, which keeps your edits for Restore. A file on another machine is saved there the same way, and keeps its owner, mode and links. A ● marks unsaved edits; Esc asks before dropping them, and closing the tab offers Save and close. | Edit or F4, Ctrl+S, Esc |
| Logs | A `.log` file (also `*.out`, `*.log.1`) opens at its end, also when it is hundreds of MB, and follows what is added until you scroll up. ERROR and WARN lines are coloured; the filter keeps the lines that hold its text, Enter goes to the next error. | Open it as any file; Ctrl+F filters |
| Stack frames | `at a.b.C.m(C.java:123)` opens `C.java` at line 123, found by its package path in this repository and the ones around it. Maven's `[ERROR] /C:/…/B.java:[12,5]` opens that file at line 12. A JDK or library frame says it is not in these repositories. | Click it in a log; Ctrl+B on it in the viewer; in a terminal select it and run "Open stack frame from the terminal selection" from the palette |
| Terminal output to the agent | Select rows of a build or test run in any terminal and run "Send terminal output to the agent" from the palette: they go into the prompt of the space's agent (not the terminal they are in) as a fenced block, without submitting it. With nothing selected, the prompt gets a line telling the agent to read that terminal with `hc read`. | Palette |
| Agents overview | "Agents: what each one changed" in the palette: one row per running agent with its status, space and branch, how many files its branch changed against the base, what its last turn changed (with the turn hook; with two agents in one checkout, on the row of the one whose turn ended last), what it left running (the shells and subagents its session still had at its last turn's end, and its helper terminals; in the blocked colour when the agent has stopped, with the list on hover), and its review notes not sent yet. Click a row to show that agent and open Review there. | Palette |
| History | Ctrl+Shift+H, or "History: the repository's log" in the palette, opens a History tab in the space on what is selected: the file in the viewer in front or the row picked in the Files panel, whichever was selected last. A folder or file shows only the commits that changed it (a file across renames), with Whole repository to go back; a root, or nothing selected, the whole repository (the agent's, else the space's first). The commits newest first, with their branches and tags, author and age, and ✦ on commits with Claude's or Codex's Co-Authored-By line. This branch or all branches; 300 commits at a time, more as you scroll. The filter narrows the loaded commits; Enter goes to a hash, branch or tag, or searches the whole history (message, then author; the filter then narrows what was found, Esc goes back). The picked commit shows its message, its parents (click one to go to it) and its files. Enter opens it in Review's Commit mode (diff and notes), a click on a file opens that file's diff there; Copy hash; Send to Claude (or Codex, whichever the space runs) puts `commit abc1234 ("subject")` into the agent's prompt. With several repositories in the space (its folder, the agent's, folders added in the Files panel), click the title (▾) to choose one. In a narrow pane the details go under the list. Read only: nothing here changes the repository. While in front it reads again when a branch or HEAD moves; while hidden it does nothing. | Ctrl+Shift+H or the palette; ↑↓ PgUp/PgDn Home/End, Enter or F4 Review, Ctrl+C copy hash, Ctrl+F filter, Esc clear, F5, Ctrl+E recent files, Ctrl+F4 closes the tab, Ctrl+Alt+← / → |
| Find usages | The name under the cursor, as a whole word, or the selected text, in Find in files. Words, and Match case for a name with capitals, are on for this search only: your own options come back with the next one, except one you switch there. | Alt+F7; Usages |
| Review | What an agent did, as the Claude app shows a session. The header names the session (the space's agent's current one, or an earlier one in the repository). Three pages: **Overview**: its status, the goal set with `/goal` and whether it is met, the files its turns changed and what the agent wrote outside the repository, the turns with the start of each prompt, what ran in the background as its last turn ended, and its folder, model and id. **Changes**: what is compared, picked in the toolbar: the agent's edits (every turn of the session), one turn, Uncommitted, Branch (against `origin/HEAD` or a branch you type), the last N commits, one commit, or a pull request: type its branch (or `target...branch`), or pick it from Branches. The kit fetches both branches and shows what the pull request changes, without checking it out and without asking the site that hosts it; your notes go to the agent as always. A sentence says what is shown, then files and lines, new / changed / deleted files and whether a test changed (marked when code changed and no test did). Every file's diff in one scroll under a bar with its path, + / −, New / Deleted, a Viewed box and ⋯; Viewed folds a file to its bar; the mark is kept per branch and shows in every comparison where the file has the content you looked at. A risk mark on a file says why it is worth a look first, from its path and size alone: high for a migration or SQL, security (auth, login, token, password, …), dependencies, build and deploy files, a deleted code file or more than 300 lines; medium for configuration, shared code (a Service, Repository, util), more than 100 lines, or code changed with no test changed; tests and docs are left out. The summary counts them, the Overview lists the riskiest under Where to look first, and the View menu puts them first. **Ask for a review** (Overview, Reviewer's view) has a fresh Claude or Codex, not the agent, read the session's goal, its prompts, the changed files and their diffs (riskiest first, up to 3,000 lines) and say what is risky, why and what to check, on Sonnet, Opus or Fable, or on Codex with the model set in it. It runs only when asked, uses your plan, and runs with no tools, no MCP servers, no settings files and no saved session. Its answer is kept per session, marks the files' bars with ✦ and its level, and Add as notes makes review notes of it for Send review. **Run /code-review** runs Claude Code's own review in the agent's repository (the branch against `origin/HEAD` and what is not committed) at the level chosen beside it, low to max, on the same model: in the background, read only (auto permission mode, Edit and Write denied); with Codex chosen it is **Run codex review**, Codex's own, which has no levels; its findings show with their file, line and severity, and Add as notes works for them too. The kit's hooks pass over both reviews: they are no agent's work. The diffs are read as they come into sight. ≡ shows the file list and the notes; the View menu has One file at a time, side by side, whitespace and context. **Plan**: the plan files it wrote, read or was pointed at (under a `plans/` folder), drawn to read, as Markdown, or in the viewer. A session that worked in several repositories (files the agent wrote, or a commit made through `cd` / `git -C`) shows the changes of each under its name and branch, in the Overview and in Changes. With no session saved yet, Changes compares Uncommitted. | Ctrl+Shift+D; F7 / Shift+F7 next or previous change across files, V viewed and on to the next file not viewed, S side by side, W whitespace, ↑↓ lines, N note, Enter or F4 opens the file, Ctrl+F path filter, Ctrl+E recent files, Ctrl+F4 closes the tab, Ctrl+Alt+← / → back and forward |
| Review notes | Click a line of the diff, Shift+click the last, press N and type a note. The notes are kept per repository and branch; Send review puts them into the agent's prompt as one list of `path:12-30 — note` lines, each with the lines it is about quoted, without submitting it; Restore sent notes brings the last list back. A note keeps the text of its lines and finds them again when edits move them; when they were changed, the list says "lines changed". A note on a commit, a pull request or an older turn quotes the diff, stays on its lines and tells the agent which commit (or saved work tree) they are in. Esc leaves a note without saving: its text is there again at the next note on the same lines; Cancel drops it. | N, then Send review |
| Files panel | File-type and folder icons. Files Claude Code or Codex created are highlighted and revealed, files it changed are marked. Git's letters mark changed files; a folder holding changes is coloured and, when closed, shows how many, and a repository's branch line says how many files changed. The file shown in the viewer is selected in the tree. | Double-click opens a file in a viewer tab; right-click for a menu: open, git (diff with the last commit, history, blame, what is not committed in Review), copy path or relative path, send to the agent, copy the file or folder itself, show in Explorer (Finder), open a terminal there, delete to the Recycle Bin (Trash) after asking. From the keyboard once clicked or reached with Herdr's pane keys, Alt+arrows by default (or the palette's "Files panel: work it from the keyboard"): ↑↓, → opens a folder, ← closes it or goes up, Enter or F4 opens, Ctrl+- closes all, letters jump to a name, and the viewer's keys work on the file selected: Alt+H history, Alt+B blame, Ctrl+D diff, Ctrl+F find, Ctrl+G go to line, Ctrl+F12 outline, Ctrl+Enter to the agent (Alt+H and Alt+B on a folder open its History tab); Esc gives the keyboard back to the tab in front; the row the keyboard is on has an accent border |
| Folder roots | The terminal's folder is a root row with its full path, which folds away. Other folders stand beside it, each with its own tree and git marks. A root in a git repository (or a worktree) shows its branch; a plain folder says "no git". Remove folder takes a root out of this space's panel, the terminal's own folder too: "Show … again" under the tree, or adding it again, brings it back. Nothing on disk changes. | "+ Add folder" in the panel's header; right-click a root for Remove folder |
| Find file | By part of the name, its capitals (`FTO`), or `folder/name`; `Name.java:120` opens it at line 120. In all folders (the space's and the ones added to the Files panel) or one chosen; ↑ Up widens to the folder above, which takes in the folders beside it. With nothing typed it lists this space's recent files. | Shift twice, or Ctrl+Shift+G; Tab changes the folders, Alt+↑ widens; "Find file here" on a folder in the Files panel |
| Find in files | Text search: `git grep` in repositories, `rg` (else `grep`) in the rest. It starts from the row picked last in the Files panel, unless a folder was chosen in the dialog after that: a file's folder, a folder's parent (the folder and the ones beside it), a root; with neither, in all folders. It opens with the viewer's selection (or the name under the cursor), else the last search, selected so that typing replaces it. Match case, Words and Regex beside the box, kept for the next search; when nothing is found, the dialog names the ones that are on and their keys. Enter opens the file with the match selected. | Ctrl+Shift+F (also in a terminal) or Ctrl+Shift+S; Alt+C, Alt+W, Alt+X; "Find in files here" in the Files panel |
| Find in the terminal | Herdr's find bar for the terminal's screen and scrollback, moved from Ctrl+Shift+F. | Ctrl+F in a terminal |
| Recent files | The files opened and written last: this space's first, then the others under a line. Enter goes back to the previous one. | Ctrl+Shift+R |
| Agent usage | The 5-hour and 7-day plan limits in the tab row as bars from green to red, beside the icon of the agent they belong to: the one in front (else the latest in its folder). When the tabs need the room, it drops the bars, then goes itself, before a tab is hidden. Its window has a page for Claude and one for Codex: the session in front with its model and effort, the limits with their reset times, the sessions, tokens in total and by model, day and project, and the kit's installed version with a link to its releases. | Click the chip left of Files |
| Model and effort | In the usage window, click the model or the effort and pick another: the kit types the agent's own command (`/model`, `/effort`) into its prompt. Only while the agent waits for you, never in the middle of a turn. Codex changes the session only; Claude Code also keeps the choice for new sessions. | The two pills in the usage window |
| Pane header | The pane header of an agent alone in its tab shows the folder and branch only: its icon and title are in the tab above it. | `--no-working-icon` leaves the pane header and the sidebar as Herdr has them |

Find file and Find in files search all the space's folders or one chosen from a side panel, remembered per space
(Tab changes the folders, Alt+↑ widens). When nothing matches, the footer says where it looked and how to look wider. Send to Claude (Send to Codex) puts `path:12-30` into the prompt of the agent working in that folder (else the one that changed last)
without submitting it. While the agent waits for an answer nothing is pasted: the text is left on the clipboard.

| | |
|---|---|
| ![Ctrl+click a path in the terminal](docs/img/terminal.png) | ![Diff against the last commit](docs/img/diff.png) |
| ![Review: what a Codex session changed](docs/img/review.png) | |
| ![Find in files](docs/img/find-text.png) | ![Find file](docs/img/find-file.png) |

![Agent usage: model, limits, sessions and tokens](docs/img/usage.png)

The project, the session and the numbers in the screenshots are sample data.

## Claude Code and Codex

| | Claude Code | Codex |
|---|---|---|
| Viewer, Files panel, Find file, Find in files, Recent files, History, stack frames | yes | yes |
| Marks on files the agent created or changed | with its edit tools | with its edit tool (`apply_patch`) |
| Send lines, files, commits, terminal output and review notes to the prompt | yes | yes |
| Review: sessions, turns, the agent's edits, plan | yes | yes |
| Review: the goal set with `/goal` | yes | only where Codex tracks goals; it says "unavailable" on some accounts |
| ✦ on its commits in History | yes | only with commit attribution on in its account: else Codex signs no commit |
| Reviewer's view and the agent's own review | Sonnet, Opus or Fable; `/code-review` at a level | Codex with its own model; `codex review`, no levels |
| What the last turn left running (Agents overview, Review) | yes | not reported: Codex does not tell. Its helper terminals show |
| Plan limits | subscription accounts, after every reply | ChatGPT plans, at the end of a turn and when the window opens |
| Tokens by model, day and project | yes | yes; Codex counts no cache writes |
| Changing model and effort from the usage window | yes, also for new sessions | yes, this session |
| Pane header | yes | yes |
| Set up by the installer | hooks and status line in `settings.json`, a rule in `CLAUDE.md` | hooks in `hooks.json`, a rule in `AGENTS.md`; trust them once with `/hooks` |

A file an agent writes with a command instead of its edit tool gets no mark in the Files panel. Review lists it all the same.

The scripts of both agents keep what they save in one place, `~/.claude/run/`, also when only Codex is used.

## Install

Needs the Herdr desktop app (open), Python 3.8 or newer, and git.

**With an agent:** paste the text of [`dist/INSTALL-PROMPT.txt`](dist/INSTALL-PROMPT.txt) into a Claude Code or Codex
session. It downloads the installer, checks its sha256, shows you the planned changes and waits for your OK.

**By hand:**

```
git clone https://github.com/o-humeniuk/herdr-ide-kit
cd herdr-ide-kit
python dist/herdr-ide-kit.py status
python dist/herdr-ide-kit.py install --dry-run
python dist/herdr-ide-kit.py install
```

It sets up each agent whose folder it finds; `--agent claude`, `--agent codex` or `--agent both` says which. Then start new
sessions: the hooks, the status line and the rule load at start. The same commands update an earlier version.

**Codex asks before it runs a new or changed hook.** Until then it skips it without a word: type `/hooks` in Codex and trust
the kit's. `python dist/herdr-ide-kit.py status` names the ones still waiting.

**A machine you reach from Herdr over ssh** (Herdr's Settings > Machines, a WSL distribution too) needs nothing for files,
search, history and Review of its branches. For the marks in the Files panel, Recent files and the agents' sessions in Review,
the kit's hooks must run there. Copy the installer over and run it there:

```
scp dist/herdr-ide-kit.py my-server:
ssh my-server python3 herdr-ide-kit.py install --hooks-only
```

It adds the hooks and the Markdown path rule for the agents found there and nothing else; `uninstall` puts things back. It needs
Python 3 and Git. The marks follow within five seconds.

Leave a part out with `--no-keys`, `--no-hook`, `--no-usage` (tab row and status line), `--no-working-icon` (sidebar
and pane header) or `--no-rules` (`CLAUDE.md` and `AGENTS.md`). Other folders: `--herdr-home DIR`, `--claude-home DIR`,
`--codex-home DIR`. Remove everything with `python dist/herdr-ide-kit.py uninstall`.

### Optional worker on Windows

The Files panel and the search dialogs can share one small local program, written in Rust. It lists folders, keeps up to
eight repositories' file lists and Git status in memory, narrows large file searches and runs bounded Git searches
without starting a shell. The mods work without it, and WSL and remote spaces never use it.

```
python dist/herdr-ide-kit.py install --worker
```

This installs or updates the kit as usual and also downloads `herdr-kit-core.exe` (about 0.8 MB) into your Herdr home. GitHub
builds it from [`core/`](core/) at the `worker-v…` tag; the installer checks its sha256 before it writes the file. Later
installs keep it up to date without the flag. `status` shows it, and `uninstall` stops and removes it.

The worker can also run the agent's hooks and status line instead of Python, which takes about 15 ms in place of 75:

```
python dist/herdr-ide-kit.py install --native-hooks
```

That is for Claude Code. `--native-hooks both` includes Codex, which then asks you to trust the hooks again (`/hooks`), and
`--native-hooks off` goes back to Python. When the worker does not start during an install, Python keeps running the hooks.

The worker starts on demand, listens only on loopback and exits after five idle minutes. The program is not signed, so
an antivirus or a company's rules may block it: the mods then use their own commands. Keep the `.endpoint` file beside
it private: it contains the temporary access token.

#### Virus scanners

The worker is not signed, so a scanner may hold it up or block it. Microsoft Defender let worker 0.3.0 run without a
finding where it was tried. Nothing needs to be set up unless yours objects:

- **On a company computer** ask IT to allow the file. Give them the release it comes from and its sha256: both are in
  [`src/worker.json`](src/worker.json). The sha256 is another one with each version of the worker. Try it on one machine
  before you give it to a team.
- **With Microsoft Defender on your own computer** you can leave this one file out of the scan, in PowerShell as
  administrator. Do it only after Defender has flagged the file: whatever takes its place later is not scanned either.

  ```powershell
  Add-MpPreference -ExclusionPath "$HOME\.config\herdr-app\herdr-kit-core.exe"
  ```

  `Remove-MpPreference` with the same path takes it back.
- **Smart App Control** in Windows 11 is a setting of its own and can block programs that are not signed. An exclusion in
  Defender does not change that.

If the worker is blocked after you turned the native hooks on, the hooks stop: no marks on changed files, no new turns in
Review and no new limits in the usage chip. `install --native-hooks off` gives them back to Python.

To build it yourself, with stable Rust 1.89 or newer and Git on PATH:

```powershell
cargo build --locked --release --manifest-path core/Cargo.toml
cargo test --locked --manifest-path core/Cargo.toml
python core/smoke.py
Copy-Item core/target/release/herdr-kit-core.exe "$HOME/.config/herdr-app/herdr-kit-core.exe"
```

Use your Herdr home instead if you set `HERDR_APP_HOME`. The installer leaves a worker you built alone, unless you pass
`--worker`: it then backs yours up and puts its own there.

## What the installer changes

| Where | Change |
|---|---|
| `<herdr home>/mods/` | Adds `md-view`, `claude-files`, `file-find`, `text-find`, `recent-files`, `claude-usage`, `review`, `stack-frame`, `send-output`, `agents-overview`, `history`, and three copies of your Herdr's own mods, made on your machine: `ide-tabs` (the tab row, `sheet-tabs`, with the usage chip), `ide-side` (the sidebar, `sheet-side`, which looks the same and runs less Git) and `ide-pane` (the pane header, `sheet-pane`) |
| The shown layout | If it is Herdr's own, makes a personal copy (`my-<name>`) and shows it. In it the Files panel uses `claude-files`, the tab row, the sidebar and the pane header use the three copies and `md-view` handles file links. |
| `<herdr home>/keys.json` | Binds `shift shift`, `ctrl-shift-g`, `ctrl-shift-s`, `ctrl-shift-f`, `ctrl-shift-r`, `ctrl-shift-d` and `ctrl-shift-h`, each only if it is free. `alt-h` only in the viewer and the Files panel, and `ctrl--` only in the Files panel (sections `mod:md-view` and `mod:claude-files`): elsewhere they stay Herdr's keys for the pane to the left and a smaller window. In a terminal it moves Herdr's find bar from `ctrl-shift-f` to `ctrl-f` (only while `ctrl-f` is free there); uninstall puts it back. The stack-frame command has no key: it is in the palette. |
| `<herdr home>/herdr-ide-kit.json` | The version installed and the day, shown in the usage window |
| `<herdr home>/herdr-kit-core.exe` | Only with `--worker`, on Windows: the optional worker. While it runs it keeps a `.endpoint` and a `.lock` file beside it |
| `<herdr home>/herdr-ide-kit-notes.json` | Written by the Review tab and the viewer: the review notes not yet sent. Left in place by `uninstall`. |
| `<claude home>/settings.json` | Adds one `PostToolUse` hook for `Write`, `Edit`, `MultiEdit` and `NotebookEdit`, and `UserPromptSubmit` and `Stop` hooks that save the work tree as a git tree object for Review's sessions and last turn (with the first 160 characters of each prompt, in `~/.claude/run/herdr-recent/sessions/`, one file per repository; at a turn's end it also reads what the session's transcript added since the last time for the goal, the plan files, the files Claude wrote and the model; each turn snapshots every repository the session worked in (one where git needs over a minute rests for an hour: Review has no new turns of it then), listed per session in `~/.claude/run/herdr-recent/session-repos.json`, and one met during a turn is compared with its last commit before the turn, without the files last written before it) and, at a turn's end, what the session left running for the Agents overview (a copy of the index is used: nothing in the repository changes; it is kept per repository in `~/.claude/run/herdr-recent/index/`, the 20 used last, so a snapshot reads only what changed since the one before; the snapshot is taken in the background, so a prompt waits about 0.1 s). Sets `statusLine` to the kit's script, which saves the limits, model and effort and prints nothing; a status line you already have is kept and still shows. |
| `<claude home>/hooks/` | `herdr-recent-file.py` (the hook), `herdr-turn.py` (the turn hook) and `herdr-usage-statusline.py` (the status line) |
| `<codex home>/hooks.json` | Adds the same hooks for Codex's edits (`apply_patch`), `UserPromptSubmit` and `Stop`, and one for `SessionStart`. Your own hooks stay as they are; copies of the kit's older hooks are replaced. Codex's `config.toml` is not touched: trusting the hooks is yours to do |
| `<codex home>/hooks/` | `herdr-recent-file.py` and `herdr-turn.py`; the turn hook also reads the limits from the session's transcript, as Codex has no status line command |
| `<claude home>/CLAUDE.md`, `<codex home>/AGENTS.md` | Appends one rule between `herdr-ide-kit` markers: print Markdown paths as full paths with forward slashes in backticks, which is what Ctrl+click needs |

Everything replaced is first copied to `<herdr home>/herdr-ide-kit-backup/<time>/`, and `uninstall` puts it back.

## Good to know

- Ctrl+click on a file path opens the viewer instead of the system's program for that file type, as a click in the
  Files panel does. Images, PDFs, Office documents, archives, media and programs still go to the system's program. A
  folder opens in Explorer, Finder or the Linux file manager. Remove `md-view` from `link_handlers` in the layout to
  get Herdr's own handling back.
- Ctrl+F in a terminal opens the find bar, so the program there no longer gets it: a shell's cursor-right (the arrow
  key still works) and a pager's page-down. Bind it back to `terminal` in the `terminal` section of `keys.json` to
  give it to the program again.
- A personal layout and an edited `keys.json` no longer receive Herdr's updates to its own layout and default keys.
- `claude-files` is a changed copy of Herdr's Files mod as of 0.1.21: later changes to Herdr's own do not reach it.
- `ide-tabs`, `ide-side` and `ide-pane` are made from Herdr's own mods at install. After a Herdr update run install again.
  When one of them has changed too much, the installer leaves Herdr's own in place; without the tab row the usage window
  opens from the command palette (Agent usage).
- Claude's limits are what Claude Code hands its status line: subscription accounts only, fresh with every reply, standing
  still while no session works. They are kept in `<claude home>/run/herdr-usage/`.
- Codex's limits are read from its transcripts, when a turn ends and when the usage window opens, so they are as old as
  its last turn. When Codex refuses a turn it does not say which limit was reached: the one used most is shown as full.
- Tokens are added up from the agents' session transcripts on this computer. Their format is not a promised
  interface, so an update of Claude Code or Codex may break the count. The limits do not depend on it.
- "All folders" are the terminal's folder (its whole repository when it is in one) and the folders added to the Files
  panel.
  A repository is listed with git, so `.gitignore` holds. The rest is walked without hidden folders and build or
  dependency folders (`node_modules`, `target`, `build`, `dist`, `out`, `venv`), up to 20,000 files a folder. On
  Windows the walk uses Git for Windows' own `find` and `grep`; in a space on another machine it runs there.
- Text search needs 3 letters, takes at most 20 lines from one file and shows the first 120 lines.
- The viewer shows text files up to Herdr's 1 MiB read limit. Its own keys work while it has the keyboard, not while
  a terminal has it.
- Added folders in the Files panel are kept per space, on this computer. The first eight are watched, so a change
  on disk shows at once; a drive root and any further folders are read again every 10 seconds. A watched folder is
  also checked once a minute. Nothing is read while Herdr is not the window in front or the Files panel is hidden;
  showing it again catches up.
- An added folder that holds several repositories gets git marks for the open ones (up to eight).
- Go to declaration finds files by name and `git grep`, not by compiling: a type in a file of another name, or a
  class an ExtJS file makes without `Ext.define`, is not found. It works in the source view, not in rendered Markdown.
- Quick edit covers files up to the viewer's size limit (400,000 characters) and not logs. Ctrl+F4, the viewer's ✕
  and the tab row's ✕ ask before dropping unsaved edits. Herdr's own key and menu for closing a tab cannot ask: the
  edits are kept, and the viewer offers them when the file is opened again.
- A log is read with `tail` and `wc` (Git for Windows has both; it is what the Files panel lists folders with), once
  a second while its tab is in front (every 3 seconds once it has been quiet for half a minute) and every ten seconds
  while not. It keeps the last 50,000 lines.
- Review: there is one Review tab per space, opened on the agent's folder. Send review goes only to an agent's prompt;
  a space without one gets the list on the clipboard. Its file list is read again every 15 seconds while the tab is in
  front, at once when the tab comes to the front or an agent of the space stops working, or with Refresh (F5).

## Repository

| Folder | Holds |
|---|---|
| `mods/` | The eleven mods, as they are installed into Herdr (the three copies of Herdr's own are made by the installer) |
| `hooks/` | The scripts for Claude Code and Codex |
| `src/` | The installer's code (`kit.py`) and the scripts that build it |
| `dist/` | The built installer, its manifest and the install prompt |
| `docs/img/` | Screenshots |
| `docs/design/` | Designs of larger changes: [performance](docs/design/performance.md) |

The mods are developed in place, in Herdr's own `mods/` folder, because Herdr reloads a mod when its file is saved.
After a change:

```
python src/pull.py                    # live mods and scripts -> mods/ and hooks/
python src/build.py --version X.Y.Z   # -> dist/
```

[`CLAUDE.md`](CLAUDE.md) has the rules for working on the mods, for people and agents alike; Codex reads them through [`AGENTS.md`](AGENTS.md).
[`CHANGELOG.md`](CHANGELOG.md) lists the versions.

## Licence

Apache License 2.0, see [`LICENSE`](LICENSE). `mods/claude-files` is a changed copy of the Files mod of Herdr, which
is under the same licence, and its four icons are Lucide icons under the ISC License; [`NOTICE`](NOTICE) says what
was taken and what was changed. This kit is not part of Herdr
and is not made by its authors.
