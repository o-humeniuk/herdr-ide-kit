# Changelog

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
