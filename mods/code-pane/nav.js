// Moves a terminal pane's history view between the person's own messages:
// the prompt rows an agent or a shell leaves in the scrollback.
// Works on the main screen only (panes().scroll is null on the alternate screen).

import { panes, run, terminalRows } from "herdr";

const CHUNK = 127; // terminalRows reads at most 128, and each read takes one row more above
const RULE = /^\s*─{8,}/;

function rowText(row) {
  return row.cells.map((c) => c.text || " ").join("").trimEnd();
}

// Which rows count as "a message I sent", by program.
function promptTest(pane) {
  const app = pane.app || "";
  if (app === "claude-code") return (t) => /^❯ \S/.test(t);
  if (app === "codex") return (t) => /^› \S/.test(t);
  return (t) => /^(❯|➜|›|λ) \S/.test(t) || /^[\w.-]+@[\w.-]+[ :].*[%$#](\s|$)/.test(t);
}

// The first prompt row from `start` going `dir` (-1 up, 1 down), or -1.
// A row right under a horizontal rule is an input box (the live prompt), not a sent message.
function findPrompt(terminal, isPrompt, start, dir, total) {
  let i = start;
  while (i >= 0 && i < total) {
    const from = dir < 0 ? Math.max(0, i - CHUNK + 1) : i;
    const count = dir < 0 ? i - from + 1 : Math.min(CHUNK, total - i);
    // One row more above, to see what precedes the first row of the chunk.
    const lead = from > 0 ? 1 : 0;
    const got = terminalRows(terminal, from - lead, count + lead);
    if (!got) return -1;
    const rows = got.rows.map(rowText);
    const order = [...Array(count).keys()];
    if (dir < 0) order.reverse();
    for (const k of order) {
      const text = rows[k + lead];
      const before = k + lead > 0 ? rows[k + lead - 1] : "";
      if (isPrompt(text) && !RULE.test(before)) return from + k;
    }
    i = dir < 0 ? from - 1 : from + count;
  }
  return -1;
}

function current(paneId) {
  return panes().find((p) => p.pane === paneId);
}

// Puts the previous (dir -1) or next (dir 1) message at the top of the view.
export function jump(paneId, dir) {
  const p = current(paneId);
  if (!p?.terminal || !p.scroll) return;
  const { offset, total } = p.scroll;
  const target = findPrompt(p.terminal, promptTest(p), offset + dir, dir, total);
  if (target < 0) {
    if (dir > 0) run("terminal.scroll", { to: "bottom", terminal: p.terminal });
    return;
  }
  run("terminal.scroll", { lines: target - offset, terminal: p.terminal });
}

export function toBottom(paneId) {
  const p = current(paneId);
  if (p?.terminal) run("terminal.scroll", { to: "bottom", terminal: p.terminal });
}
