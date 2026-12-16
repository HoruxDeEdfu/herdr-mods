// A text editor for what you are typing in a terminal: a dialog with a real text area
// (click anywhere, select, fix), that puts the result back in the program's input.
//
// Claude Code and Codex: the dialog opens with the text already in the program's input, with
// the cursor where the terminal had it. On send, the input is emptied with Ctrl+K / Ctrl+U
// (each removes one line part, so repeating them empties it, wherever the cursor is) and the
// new text goes in as a paste. Other programs: the dialog opens empty and its text is pasted
// at the cursor, nothing is removed.
//
// The paste goes through the clipboard; what was on it is put back right after.

import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { div } from "gpui-kit";
import { panes, focused, props, run, theme, openOverlay, closeOverlay, terminalRows, shared, setShared } from "herdr";

const RULE = /^\s*─{8,}\s*$/;
// What an empty input shows, dimmed, with the cursor at its start.
const CLAUDE_EMPTY = /^Try "/;
const CODEX_EMPTY = new Set([
  "Ask Codex to do anything", "Explain this codebase", "Summarize recent commits", "Implement {feature}",
  "Find and fix a bug in @filename", "Write tests for @filename", "Improve documentation in @filename",
  "Run /review on my current changes", "Use /skills to list available skills",
]);

const cellsText = (cells) => cells.map((c) => c.text || " ").join("");

// Columns a row's cells take (wide graphemes take two; their spacer cells are not listed).
function cellCols(cells) {
  let col = 0;
  return cells.map((c) => { const at = col; col += c.wide ? 2 : 1; return at; });
}

// Claude Code's input: the rows between the last two ──── rules, the first starting with
// "❯" and a no-break space. [top, end) row indexes, or null.
function claudeBlock(texts) {
  let bottom = -1, top = -1;
  for (let i = texts.length - 1; i >= 0; i--) {
    if (!RULE.test(texts[i])) continue;
    if (bottom < 0) bottom = i;
    else { top = i; break; }
  }
  if (top < 0 || bottom - top < 2 || !/^❯\s/.test(texts[top + 1])) return null;
  return { top: top + 1, end: bottom, width: texts[top].trim().length };
}

// Codex's input: above the status rows at the bottom and the blank row over them, up to the
// last row starting with "›" (blank rows inside are blank lines of the message). Every row
// after the first is indented two columns, and a blank row sits above it.
function codexBlock(texts, width) {
  let i = texts.length - 1;
  while (i >= 0 && !texts[i].trim()) i--; // blank rows under everything
  while (i >= 0 && texts[i].trim()) i--; // the status rows
  if (i < 0 || texts[i].trim()) return null;
  i--; // the blank row over them
  const end = i + 1;
  while (i >= 0 && !/^›\s/.test(texts[i])) {
    if (texts[i].trim() && !texts[i].startsWith("  ")) return null;
    i--;
  }
  if (i < 1 || texts[i - 1].trim()) return null;
  return { top: i, end, width };
}

// The program's input: { text, cursor (UTF-16 offset or -1), rows }, or null when none is found.
export function readInput(terminal, app, cursor) {
  if (app !== "claude-code" && app !== "codex") return null;
  const first = terminalRows(terminal, 0, 1);
  if (!first) return null;
  const total = first.total;
  const from = Math.max(0, total - 128);
  const got = terminalRows(terminal, from, total - from);
  if (!got) return null;
  const rows = got.rows;
  const texts = rows.map((r) => cellsText(r.cells).trimEnd());
  const cols0 = rows.length ? cellCols(rows[0].cells) : [];
  const termWidth = cols0.length ? cols0[cols0.length - 1] + (rows[0].cells[cols0.length - 1].wide ? 2 : 1) : 0;
  const block = app === "codex" ? codexBlock(texts, termWidth) : claudeBlock(texts);
  if (!block) return null;
  const { top, end } = block;
  const room = block.width - 2; // after the two-column prompt or indent
  let text = "", at = -1, prevLen = 0;
  for (let i = top; i < end; i++) {
    const cells = rows[i].cells;
    const cols = cellCols(cells);
    // The row's content without the two-column prefix.
    const startCell = cols.findIndex((c) => c >= 2);
    const body = startCell < 0 ? "" : cellsText(cells.slice(startCell)).trimEnd();
    if (i > top) {
      const firstWord = (body.match(/^\S+/) || [""])[0].length;
      // A full row is a word cut at the edge (no separator); a row the next word would not
      // fit on wrapped at a space; anything shorter ended in a newline.
      if (prevLen < room) text += prevLen + 1 + firstWord > room - 1 && firstWord > 0 ? " " : "\n";
    }
    if (cursor && cursor.row === from + i) {
      // Offset of the cursor's column within this row's body.
      let off = 0;
      for (let k = Math.max(0, startCell); k < cells.length && cols[k] < cursor.col; k++) off += (cells[k].text || " ").length;
      at = text.length + Math.min(off, body.length);
    }
    text += body;
    prevLen = [...body].length;
  }
  const empty = app === "codex" ? CODEX_EMPTY.has(text) : CLAUDE_EMPTY.test(text);
  if (end - top === 1 && empty && (!cursor || (cursor.row === from + top && cursor.col === 2))) {
    return { text: "", cursor: 0, rows: 1 };
  }
  return { text, cursor: at, rows: end - top };
}

// Opens the editor on a terminal pane (the focused one when paneId is left out).
// Its tasks belong to no view (owner: null): the clicked header re-renders and the dialog
// closes before they are done, and a task a view owns ends with it.
export function openEditor(cx, paneId) {
  cx.spawn(async (cx) => {
    const f = focused();
    const p = panes().find((x) => x.pane === (paneId ?? f?.pane));
    if (!p?.terminal) return;
    run("pane.focus", { pane: p.pane });
    await cx.sleep(30);
    let cursor = null;
    const known = p.app === "claude-code" || p.app === "codex";
    if (known) {
      run("terminal.select", { terminal: p.terminal, at: "cursor" });
      await cx.sleep(40);
      const sel = focused()?.selection;
      if (sel) cursor = { row: sel.end.row, col: sel.end.col };
      run("terminal.clear_selection", { terminal: p.terminal });
    }
    const input = known ? readInput(p.terminal, p.app, cursor) : null;
    const name = p.name || p.program?.name || p.title || "terminal";
    openOverlay({
      mod: "code-pane",
      kind: "dialog",
      modal: true,
      width: 0.6,
      height: 0.5,
      props: {
        edit: {
          pane: p.pane,
          terminal: p.terminal,
          name,
          text: input?.text ?? "",
          cursor: input?.cursor ?? -1,
          // How many keys empty the box (null: insert, remove nothing).
          clear: input ? input.rows * 2 + 2 : null,
        },
      },
    });
  }, { owner: null });
}

// Puts `text` into the terminal, replacing its input box when `clear` says so; `submit` presses Enter.
async function deliver(cx, e, text, submit) {
  run("pane.focus", { pane: e.pane });
  await cx.sleep(40);
  if (e.clear) {
    for (let i = 0; i < e.clear; i++) run("terminal.send_key", { keys: "ctrl-k", terminal: e.terminal });
    for (let i = 0; i < e.clear; i++) run("terminal.send_key", { keys: "ctrl-u", terminal: e.terminal });
  }
  if (text) {
    const saved = cx.read_from_clipboard();
    cx.write_to_clipboard(text);
    run("terminal.paste");
    await cx.sleep(150);
    if (saved !== undefined) cx.write_to_clipboard(saved);
  }
  if (submit) {
    await cx.sleep(80);
    run("terminal.send_key", { keys: "enter", terminal: e.terminal });
  }
}

// The dialog's copy of the mod.
export function initEditor(view, cx) {
  const e = props().edit;
  view.area = TextareaState.new({ value: e.text, placeholder: "Escribe o corrige aquí…" });
  view.area.set_soft_wrap(true);
  if (e.cursor >= 0) view.area.set_selected_range({ start: e.cursor, end: e.cursor });
  view.area.on("change", (_ev, cx) => cx.notify());
  view.area.on("submit", (ev, cx) => { if (ev.secondary) finish(view, cx, true); });
  view.area.focus();
  cx.timer.after(300, () => view.area.focus());
}

// The dialog closes right away, and whatever it starts ends with it (even a task it owns
// no more), so the floating copy of the mod, which stays, does the typing: the job goes
// through a shared value and the "deliver" command.
function finish(view, cx, submit) {
  if (view.done) return;
  view.done = true;
  const e = props().edit;
  setShared(JOB, { e, text: view.area.value(), submit });
  closeOverlay(props().overlay);
  run("code-pane.deliver");
}

const JOB = "code-pane.deliver";

// In the floating copy: does the job the dialog left, if any, and forgets it.
export async function deliverPending(cx) {
  const job = shared(JOB);
  if (!job) return;
  setShared(JOB, null);
  await deliver(cx, job.e, job.text, job.submit);
}

function cancel(view) {
  if (view.done) return;
  view.done = true;
  const e = props().edit;
  closeOverlay(props().overlay);
  run("pane.focus", { pane: e.pane });
}

export function renderEditor(view) {
  const t = theme();
  const e = props().edit;
  const button = (id, text, primary, action) => h_flex().id(id).h(30).px(12).items_center().rounded(8).flex_none()
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
    .cursor_pointer().hover((s) => s.opacity(0.88))
    .on_click((_ev, cx) => { cx.stop_propagation(); action(cx); })
    .child(text);
  return v_flex().id("pane-edit")
    .on_key_down((ev, cx) => {
      if (ev.key === "escape") { cancel(view); cx.stop_propagation(); }
      else if (ev.keystroke === "cmd-enter" || ev.keystroke === "ctrl-enter") { finish(view, cx, true); cx.stop_propagation(); }
    })
    .size_full().min_h(0).p(16).gap(10).bg(t.popover).text_color(t.foreground)
    .child(h_flex().flex_none().items_center().gap(8)
      .child(div().flex_none().text_size(14).font_semibold().child("Editar mensaje"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(e.name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc para cancelar")))
    .child(Textarea.new(view.area).flex_1().min_h(0).p(10).rounded(9).border_1().border_color(t.accent)
      .bg(t.background).text_size(13.5).text_color(t.foreground))
    .child(h_flex().flex_none().items_center().gap(8)
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim)
        .child(e.clear ? "Reemplaza lo que había en la caja de entrada" : "Se pega donde está el cursor de la terminal"))
      .child(button("pe-cancel", "Cancelar", false, () => cancel(view)))
      .child(button("pe-put", "Devolver sin enviar", false, (cx) => finish(view, cx, false)))
      .child(button("pe-send", "Enviar  ⌘↵", true, (cx) => finish(view, cx, true))));
}
