// Ctrl+click on a file path in a terminal opens it as a tab beside that terminal's tabs, at the line of "path:12".
import { openFile } from "./open.js";

export function handleLink({ link, source }) {
  if (!link.path) return "pass";
  openFile(link.path, source?.space, link.line);
  return "handled";
}
