# Changelog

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
