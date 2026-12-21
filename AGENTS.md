# Herdr IDE kit: for Codex and other agents

The rules of this repository are in [`CLAUDE.md`](CLAUDE.md), one copy for every agent. Read that file whole before you
change anything here, and follow it as if it stood in this one. Where it says Claude Code, it means you too.

What differs for a Codex session:

- The kit's own file names keep their names whichever agent reads this: `claude-files`, `claude-usage`,
  `--claude-home`, `~/.claude/run/`. Do not rename them.
- End a commit message with your own attribution line, not Claude's.
- Run commands with the shell you have. On Windows that is PowerShell: put a multi-line commit message in a file and
  use `git commit -F <file>`.
