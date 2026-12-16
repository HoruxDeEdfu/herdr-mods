// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
// code-pane (herdr-mods): adds dim message navigation on terminal panes with history —
// previous / next message sent, and go to the end — plus an editor for what you are typing (edit.js).

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, focused, nextCommand } from "herdr";
import { jump, toBottom } from "./nav.js";
import { openEditor, initEditor, renderEditor, deliverPending } from "./edit.js";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    if (props()?.edit) return initEditor(this, cx);
    // The floating copy (one per layout) takes the mod's commands: "edit" opens the editor on
    // the focused terminal ("cmd-e": "code-pane.edit" in keys.json, terminal section), and
    // "deliver" types what the editor dialog left (the dialog cannot: it is gone by then).
    if (props()?.role === "jump") {
      cx.spawn(async (cx) => {
        for (;;) {
          const c = await nextCommand();
          if (c === "edit") openEditor(cx);
          else if (c === "deliver") await deliverPending(cx);
        }
      });
    }
  }

  // role "jump": a floating pill over the tab that appears while a terminal of the
  // shown tab is scrolled up into its history; one click goes to the end and it goes away.
  jumpPill() {
    const t = theme();
    const f = focused();
    const away = panes().filter((p) => p.tab === f?.tab && p.terminal && p.scroll && p.scroll.from_bottom > 0);
    const p = away.find((x) => x.pane === f?.pane) ?? away[0];
    if (!p) return div();
    const pane = p.pane;
    return h_flex()
      .id(`jump-end-${pane}`)
      .px(10)
      .h(26)
      .gap(6)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .text_size(12)
      .font_medium()
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        toBottom(pane);
        run("pane.focus", { pane });
      })
      .child(svg("mods/code-pane/to-bottom.svg").size(14).text_color(t.accent))
      .child("Ir al final");
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/code-pane/${icon}.svg`).size(14));
  }

  // A message-navigation button: full foreground color, so it reads above the dim pane
  // buttons; accent when it matters.
  navButton(t, id, icon, hint, onClick, strong) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .flex_none()
      .text_color(strong ? t.accent : t.foreground)
      .hover((s) => s.bg(t.hover))
      .tooltip(hint)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(svg(`mods/code-pane/${icon}.svg`).size(14));
  }

  nav(t, p) {
    if (!p.terminal) return null;
    const pane = p.pane;
    const edit = this.navButton(t, `pn-edit-${pane}`, "edit", "Editar lo que escribes (⌘E)", (cx) => openEditor(cx, pane));
    if (!p.scroll) return h_flex().flex_none().items_center().child(edit);
    const away = p.scroll.from_bottom > 0;
    return h_flex()
      .flex_none()
      .gap(1)
      .items_center()
      .child(edit)
      .child(this.navButton(t, `pn-prev-${pane}`, "msg-prev", "Mensaje anterior", () => jump(pane, -1)))
      .child(this.navButton(t, `pn-next-${pane}`, "msg-next", "Mensaje siguiente", () => jump(pane, 1)))
      .child(this.navButton(t, `pn-end-${pane}`, "to-bottom", "Ir al final (⌘↓)", () => toBottom(pane), away));
  }

  render(cx) {
    if (props()?.edit) return renderEditor(this);
    if (props()?.role === "jump") return this.jumpPill();
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const navEl = this.nav(t, p);
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })))
      // Message navigation stays at the far right, so the hover buttons appearing never move it.
      .when(Boolean(navEl) && this.hovered, el => el.child(div().flex_none().w(1).h(14).bg(t.border)))
      .when(Boolean(navEl), el => el.child(navEl));
  }
}
