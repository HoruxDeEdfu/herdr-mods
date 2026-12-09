// git-spaces: a space's right-click menu, drawn by a popup copy of this mod.
// Herdr's own items (from mods/menu: rename, worktrees, close) plus "Reveal in
// Finder", which opens the space's folder in the system's file manager.
// Opened with props { spaceMenu: { id } }; a folder's menu with { folderMenu: { id } },
// the "+" button's with { plusMenu: {} } (an empty space, or spaces from folders),
// and the dialog that names a folder with { folderPrompt: { space } | { rename } }.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, spaces, panes, exec, window, shared } from "herdr";
import { folders, folderOf, moveTo, createWith, rename, ungroup, shift, edges } from "./folders.js";
import { openImport } from "./import.js";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const [top, common] = await Promise.all([
    exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on }),
    exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on }),
  ]);
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

const revealLabel = () => { const p = window()?.platform; return p === "macos" ? "Reveal in Finder" : p === "windows" ? "Show in Explorer" : "Open folder"; };

// Opens the folder itself (not its parent with it selected): the space *is* the folder.
function reveal(path) {
  const p = window()?.platform;
  const [cmd, args] = p === "macos" ? ["open", [path]] : p === "windows" ? ["explorer", [path.replace(/\//g, "\\")]] : ["xdg-open", [path]];
  exec(cmd, args).catch(() => {});
}

const promptFor = (p) => openOverlay({ mod: "git-spaces", kind: "dialog", width: 380, height: p.pick ? 520 : 210, props: { folderPrompt: p } });
export const newFolder = () => promptFor({ pick: true });

// A space's folder choices (its "Add to folder" submenu), or a folder's own menu.
function folderItems() {
  const fm = props()?.folderMenu;
  if (fm) { const e = edges(fm.id); return [
    ["Rename folder", "folder-rename", { id: fm.id }, "square-pen"],
    ["Move up", "folder-up", { id: fm.id }, "mods/git-spaces/chevron-up.svg", { disabled: e.first }],
    ["Move down", "folder-down", { id: fm.id }, "chevron-down", { disabled: e.last }],
    ["Ungroup", "folder-ungroup", { id: fm.id }, "x", { hint: "Takes the folder away; its spaces stay" }],
  ]; }
  const id = props()?.spaceMenu?.id;
  const s = spaces().find((x) => x.id === id);
  const mine = folderOf(id);
  return [
    ...folders().filter((f) => (f.machine ?? null) === (s?.machine ?? null)).map((f) => [f.name, "folder-into", { space: id, folder: f.id }, f.id === mine?.id ? "check" : "folder", { disabled: f.id === mine?.id }]),
    ["New folder…", "folder-new", { space: id }, "folder-plus"],
    ...(mine ? [["Remove from folder", "folder-out", { space: id }, "minus"]] : []),
  ];
}

// [label, command, args, icon, { disabled, hint }]; "worktree" opens its dialog, "reveal" the folder,
// "folders" the folder submenu beside it.
function items(view) {
  if (props()?.plusMenu) return [
    ["New space", "space.new", {}, "plus"],
    ["From folders…", "import", {}, "folder-plus", { hint: "Open local folders as spaces, grouped in a list folder" }],
  ];
  if (props()?.folderSub || props()?.folderMenu) return folderItems();
  const id = props()?.spaceMenu?.id;
  const s = spaces().find((x) => x.id === id);
  const folder = s && place(s);
  const remote = Boolean(s?.machine);
  return [
    ["Rename", "space.rename", { id }, "square-pen"],
    ["Reveal", "reveal", { folder }, "folder", { label: revealLabel(), disabled: !folder || remote, hint: remote ? "Only for spaces on this computer" : undefined }],
    ...(view.git ? [["New worktree", "worktree", { space: id, action: "new" }, "git-branch"], ["Open worktree", "worktree", { space: id, action: "open" }, "git-branch"]] : []),
    ...(view.git === "linked" ? [["Remove worktree", "worktree", { space: id, action: "remove" }, "git-branch"]] : []),
    ["Folder", "folders", {}, "folder", { label: folderOf(id) ? "Move to folder" : "Add to folder" }],
    ["Close", "space.close", { id }, "x"],
  ];
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export function initSpaceMenu(view, cx) {
  view.kind = "space-menu";
  view.at = props()?.folderSub ? -1 : 0;
  view.git = null;
  view.sub = null; // the folder submenu's overlay, while it's open
  view.handle = cx.focus_handle();
  view.handle.focus();
  if (props()?.folderSub || props()?.folderMenu || props()?.plusMenu) return;
  const s = spaces().find((x) => x.id === props()?.spaceMenu?.id);
  const folder = s && place(s);
  if (folder) cx.spawn(async (cx) => { view.git = await checkout(folder, s.machine).catch(() => null); cx.notify(); });
}

// Opens the folder submenu to the right of its row (`bounds`: the row, in the window).
function openSub(view, bounds) {
  if (view.sub) return;
  view.sub = openOverlay({
    mod: "git-spaces", kind: "popup", width: 220, height: 300,
    ...(bounds ? { at: { x: bounds.x + bounds.width + 6, y: bounds.y - 5 } } : {}),
    props: { spaceMenu: props().spaceMenu, folderSub: true, parent: props().overlay },
  });
}

function closeSub(view) {
  if (view.sub) closeOverlay(view.sub);
  view.sub = null;
}

// Closes this menu, and the menu it hangs off.
function closeAll(view) {
  closeSub(view);
  closeOverlay(props()?.overlay);
  if (props()?.parent) closeOverlay(props().parent);
}

function choose(view, i) {
  const it = items(view)[i];
  if (!it || it[4]?.disabled) return;
  if (it[1] === "folders") return openSub(view, view.rowBounds);
  closeAll(view);
  if (it[1] === "folder-into") return moveTo(it[2].space, it[2].folder);
  if (it[1] === "folder-out") return moveTo(it[2].space, null);
  if (it[1] === "folder-new") return promptFor({ space: it[2].space });
  if (it[1] === "folder-rename") return promptFor({ rename: it[2].id });
  if (it[1] === "folder-ungroup") return ungroup(it[2].id);
  if (it[1] === "folder-up") return shift(it[2].id, -1);
  if (it[1] === "folder-down") return shift(it[2].id, 1);
  if (it[1] === "import") return openImport();
  if (it[1] === "reveal") reveal(it[2].folder);
  else if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
  else run(it[1], it[2]);
}

export function renderSpaceMenu(view) {
  const t = theme();
  const list = items(view);
  const sub = Boolean(props()?.folderSub);
  if (view.at === 0 && list[0]?.[4]?.disabled) view.at = list.findIndex((x) => !x[4]?.disabled);
  const step = (d) => {
    for (let k = 1; k <= list.length; k++) {
      const i = ((view.at < 0 ? (d > 0 ? -1 : 0) : view.at) + d * k + list.length * 2) % list.length;
      if (!list[i][4]?.disabled) { view.at = i; return; }
    }
  };
  return v_flex().id("space-menu").track_focus(view.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
    .on_key_down((e, cx) => {
      if (e.key === "down") step(1);
      else if (e.key === "up") step(-1);
      else if (e.key === "enter") choose(view, view.at);
      else if (e.key === "right" && list[view.at]?.[1] === "folders") openSub(view, view.rowBounds);
      else if (e.key === "left" && sub) closeOverlay(props().overlay);
      else if (e.key === "escape") closeOverlay(props().overlay);
      else return;
      cx.notify();
    })
    .children(list.map((it, i) => {
      const off = Boolean(it[4]?.disabled);
      const opens = it[1] === "folders";
      return v_flex()
        .when(i > 0 && (it[1] === "space.close" || it[1] === "folder-new" || it[1] === "folder-ungroup"), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`smi-${i}`).h(31).px(8).gap(9).rounded(7).items_center().justify_between()
          .text_color(off ? t.dim : t.foreground)
          .when(Boolean(it[4]?.hint), (el) => el.tooltip(it[4].hint))
          .when(!off && (i === view.at || (opens && view.sub)), (el) => el.bg(t.selected))
          .when(!off, (el) => el.hover((s) => s.bg(t.hover))
            // Hovering a row picks it; the folder row opens its submenu, any other closes it.
            .on_mouse_move((e, cx) => {
              if (opens) view.rowBounds = e.bounds;
              if (view.at === i && (!opens || view.sub)) return;
              view.at = i;
              if (opens) openSub(view, e.bounds); else closeSub(view);
              cx.notify();
            })
            .on_click((_e, cx) => { choose(view, i); cx.notify(); }))
          .child(svg(it[3].includes("/") ? it[3] : `mods/workspace-chrome/${it[3]}.svg`).size(14).flex_none().text_color(off ? t.dim : t.muted))
          .child(div().flex_1().child(it[4]?.label ?? it[0]))
          .child(opens ? svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)
            : div().text_size(11).text_color(t.dim).child(it[1].startsWith("folder") || it[1] === "reveal" || it[1] === "import" ? "" : shortcut(it[1], it[2]))));
    }));
}

// git-spaces: names a new folder, or renames one. A new folder from a space's menu
// holds that space; from the list's header ({ pick: true }) you tick its spaces,
// the one you're in to start with. Enter saves, Esc cancels.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

export function initFolderPrompt(view, cx) {
  view.kind = "folder-prompt";
  const p = props().folderPrompt;
  const value = p.rename ? folders().find((f) => f.id === p.rename)?.name ?? "" : "";
  const active = spaces().find((x) => x.active);
  view.machine = active?.machine ?? null;
  view.picked = new Set(p.pick && active ? [active.id] : []);
  view.input = InputState.new({ value });
  if (value) view.input.set_selected_range({ start: 0, end: value.length });
  view.input.on("change", (_e, cx) => cx.notify());
  view.input.on("submit", () => submitFolder(view));
  view.input.focus();
  cx.timer.after(600, () => view.input.focus());
  view.handle = cx.focus_handle();
}

const ready = (view) => Boolean(view.input.value().trim()) && (!props().folderPrompt.pick || view.picked.size > 0);

function submitFolder(view) {
  const p = props().folderPrompt, name = view.input.value().trim();
  if (!ready(view)) return;
  closeOverlay(props().overlay);
  if (p.rename) rename(p.rename, name);
  else if (p.pick) createWith(spaces().filter((x) => view.picked.has(x.id)).map((x) => x.id), name);
  else createWith(p.space, name);
}

function pickList(view, t) {
  const colors = shared("space.colors") ?? {};
  const list = spaces().filter((x) => (x.machine ?? null) === view.machine);
  return v_flex().flex_1().min_h(0).mt(4).p(4).rounded(9).border_1().border_color(t.input).bg(t.background).overflow_y_scrollbar()
    .children(list.map((x) => {
      const on = view.picked.has(x.id);
      const c = colors[x.id] ?? "ansi6";
      const inFolder = folderOf(x.id);
      return h_flex().id(`fp-${x.id}`).h(30).flex_none().px(8).gap(9).items_center().rounded(7).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { on ? view.picked.delete(x.id) : view.picked.add(x.id); cx.notify(); })
        .child(h_flex().size(15).flex_none().rounded(4).border_1().items_center().justify_center()
          .border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
          .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(11).text_color(t.solid_foreground ?? "#ffffff"))))
        .child(h_flex().size(18).flex_none().rounded(5).bg(c.startsWith("#") ? c : MARK[c] ?? t[c]).items_center().justify_center()
          .text_size(10.5).font_bold().text_color("#ffffff").child([...x.name][0]?.toUpperCase() ?? "?"))
        .child(div().flex_1().min_w(0).truncate().text_size(12.8).text_color(t.foreground).child(x.name))
        .when(Boolean(inFolder), (el) => el.child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.dim).child(inFolder.name)));
    }));
}

export function renderFolderPrompt(view) {
  const t = theme();
  const p = props().folderPrompt;
  const ok = ready(view);
  const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
    .when(primary && !ok, (el) => el.opacity(0.5))
    .when(!primary || ok, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action)).child(text);
  return v_flex().id("folder-prompt").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
    .size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
    .child(h_flex().flex_none().items_center().child(div().flex_1().text_size(15).font_semibold().child(p.rename ? "Rename folder" : "New folder"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().flex_none().pt(16).pb(7).text_size(11.5).text_color(t.dim).child("Name"))
    .child(Input.new(view.input).flex_none().h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
    .when(Boolean(p.pick), (el) => el
      .child(h_flex().flex_none().pt(14).pb(3).text_size(11.5).text_color(t.dim)
        .child(div().flex_1().child("Spaces in it"))
        .child(div().child(view.picked.size ? `${view.picked.size} selected` : "Pick at least one")))
      .child(pickList(view, t)))
    .child(div().flex_none().pt(8).text_size(11.5).text_color(t.dim).child("Only groups spaces in this list; nothing on disk changes."))
    .child(h_flex().flex_none().pt(14).gap(8).justify_end()
      .child(button("fp-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
      .child(button("fp-save", p.rename ? "Save" : "Create", true, () => submitFolder(view))));
}
