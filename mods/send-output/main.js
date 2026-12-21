// The palette's "Send terminal output to the agent": the rows selected in the focused terminal go into the prompt of the
// space's agent, in a fenced block, without submitting it. With nothing selected, a line that tells the agent how to
// read the terminal itself (`hc read`, which is on the PATH of Herdr's terminals).
import { View, div } from "gpui-kit";
import { props, closeOverlay, focused, terminalRows, spaces, panes, agents, run, checking, notify } from "herdr";
import { theme, page, guard } from "./style.js";
import { paneName } from "./open.js";

const MAX_ROWS = 400, MAX_CHARS = 24000, READ_LINES = 200;

// The selected rows of a terminal as text: a row that wraps runs on into the next one. Read 128 rows at a time.
function selectedText(terminal, sel) {
  const from = Math.min(sel.start.row, sel.end.row), to = Math.min(Math.max(sel.start.row, sel.end.row), from + MAX_ROWS - 1);
  let text = "";
  for (let at = from; at <= to; at += 128) {
    const read = terminalRows(terminal, at, Math.min(128, to - at + 1));
    text += (read?.rows ?? []).map(r => r.cells.map(c => c.text || " ").join("").trimEnd() + (r.wrapped ? "" : "\n")).join("");
  }
  return text.replace(/\n+$/, "");
}

// The agent to send to: one in the shown space that is not the terminal the output is in; the one that changed last.
function agentFor(source) {
  const space = focused()?.space, tabs = new Set((spaces().find(s => s.id === space)?.tabs ?? []).map(t => t.id));
  const here = panes().filter(p => p.terminal && tabs.has(p.tab) && p.terminal !== source);
  return agents().filter(a => a.space === space).sort((a, b) => b.seq - a.seq).map(a => here.find(p => p.pane === a.pane)).find(Boolean) ?? null;
}

export default class SendOutput extends View {
  init(_props, cx) {
    this.note = "Sending the terminal's output…";
    const id = props()?.overlay;
    if (checking()) return;
    const done = (title, level = "info") => { notify({ title, level, timeout: 6000 }); if (id) closeOverlay(id); };
    const f = focused(), terminal = f?.shown ?? f?.terminal, sel = f?.selection;
    if (!terminal) return done("Focus the terminal with the output first", "warning");
    const source = panes().find(p => p.terminal === terminal);
    const space = spaces().find(s => s.id === f.space), machine = space?.machine ?? null;
    const address = machine ? `${machine}/${terminal}` : terminal, name = paneName(source);
    let text;
    if (sel) {
      let out = selectedText(terminal, sel);
      const rows = out.split("\n").length;
      if (!out.trim()) return done("The selection is empty", "warning");
      const cut = out.length > MAX_CHARS;
      if (cut) out = "…\n" + out.slice(out.length - MAX_CHARS).replace(/^[^\n]*\n/, "");
      text = `Output from the terminal "${name}" (${rows} line${rows > 1 ? "s" : ""}${cut ? ", the end of it" : ""}; the whole: \`hc read ${address} --lines ${READ_LINES}\`):\n\`\`\`\n${out}\n\`\`\`\n`;
    } else {
      text = `Read the output of the terminal "${name}" with \`hc read ${address} --lines ${READ_LINES}\`. `;
    }
    const agent = agentFor(terminal);
    cx.write_to_clipboard(text);
    if (!agent) return done("No other agent in this space: the output is on the clipboard", "warning");
    if (agent.status === "blocked") return done(`${paneName(agent)} waits for an answer: nothing pasted, the output is on the clipboard`, "warning");
    run("tab.select", { id: agent.tab });
    run("pane.focus", { pane: agent.pane });
    // The paste goes to the focused terminal: give the focus a moment to land.
    cx.spawn(async cx => {
      await cx.sleep(150);
      run("terminal.paste");
      done(sel ? `The selected output is in ${paneName(agent)}'s prompt` : `A line to read ${name} is in ${paneName(agent)}'s prompt`);
    });
  }

  render() {
    const t = theme();
    return page(div(), t).size_full().p(16).text_size(13).text_color(t.dim).child(this.note);
  }
}

guard(SendOutput);
