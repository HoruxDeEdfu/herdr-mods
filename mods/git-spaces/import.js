// git-spaces: spaces from local folders. The "+" menu's "From folders…" opens this
// dialog: pick folders one by one, every subfolder of a parent at once, or drop
// them from Finder; each ticked folder becomes a space. With a name, the new
// spaces land together in a list folder of that name. Opened with props
// { folderImport: {} }.
//
// Herdr's space.new doesn't return the space it makes, so the dialog leaves what
// it asked for in shared "space.import" ({ name, paths, before, at }) and the
// sidebar (settleImport, every 250 ms) groups the spaces once they show up.
import * as fs from "fs/promises";
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, spaces, shared, setShared, pickFolder } from "herdr";
import { createWith } from "./folders.js";

const KEY = "space.import";
const WAIT = 10000; // the most a request waits for its spaces
const trim = (p) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
const base = (p) => trim(p).split("/").pop() || p;
const parent = (p) => trim(p).split("/").slice(0, -1).join("/") || "/";

export const openImport = () => openOverlay({ mod: "git-spaces", kind: "dialog", width: 460, height: 540, props: { folderImport: {} } });

export function initImport(view, cx) {
  view.kind = "folder-import";
  view.list = []; // [{ path, on }], in the order they were added
  view.note = null;
  view.input = InputState.new({ placeholder: "Leave empty to keep them loose" });
  view.input.on("change", (_e, cx) => cx.notify());
  view.input.on("submit", () => submit(view));
  view.handle = cx.focus_handle();
  view.handle.focus();
}

// Adds folders (skipping ones already listed), ticked.
function add(view, paths) {
  const have = new Set(view.list.map((x) => x.path));
  for (const p of paths.map(trim)) if (!have.has(p)) { have.add(p); view.list.push({ path: p, on: true }); }
}

const named = (view) => Boolean(view.input.value().trim());
const picked = (view) => view.list.filter((x) => x.on).map((x) => x.path);

function chooseOne(view, cx) {
  cx.spawn(async (cx) => {
    const p = await pickFolder({ prompt: "Add" }).catch(() => null);
    if (p) add(view, [p]);
    cx.notify();
  });
}

// Every visible subfolder of a parent; its name becomes the group's, unless one was typed.
function chooseParent(view, cx) {
  cx.spawn(async (cx) => {
    const p = await pickFolder({ prompt: "Use its subfolders" }).catch(() => null);
    if (!p) return;
    try {
      const subs = (await fs.readdir(p, { withFileTypes: true }))
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => `${trim(p)}/${d.name}`)
        .sort((a, b) => base(a).localeCompare(base(b), undefined, { sensitivity: "base", numeric: true }));
      view.note = subs.length ? null : `${base(p)} has no subfolders.`;
      add(view, subs);
      if (subs.length && !named(view)) view.input.set_value(base(p));
    } catch (e) { view.note = `Couldn't read ${base(p)}: ${e?.message ?? e}`; }
    cx.notify();
  });
}

// Folders dropped from Finder; files among them are left out.
function dropped(view, paths, cx) {
  cx.spawn(async (cx) => {
    const dirs = [];
    for (const p of paths) if (await fs.stat(p).then((s) => s.isDirectory(), () => false)) dirs.push(p);
    view.note = dirs.length < paths.length ? "Only folders become spaces; files were left out." : null;
    add(view, dirs);
    cx.notify();
  });
}

function submit(view) {
  const paths = picked(view);
  if (!paths.length) return;
  const name = view.input.value().trim();
  if (name) setShared(KEY, { name, paths, before: spaces().map((s) => s.id), at: Date.now() });
  closeOverlay(props().overlay);
  // The first one is shown; the rest open behind it.
  paths.forEach((folder, i) => run("space.new", { folder, focus: i === 0 }));
}

// The sidebar's half: once the requested spaces exist (or WAIT passed), groups them.
// A space is matched by its folder; one that didn't match takes the next new local space.
export function settleImport() {
  const req = shared(KEY);
  if (!req) return;
  const before = new Set(req.before ?? []);
  const fresh = spaces().filter((s) => !before.has(s.id) && !s.machine);
  const ids = (req.paths ?? []).map((p) => fresh.find((s) => trim(s.folder ?? "") === p)?.id ?? null);
  const late = Date.now() - (req.at ?? 0) > WAIT;
  if (ids.includes(null) && !late) {
    if (fresh.length < req.paths.length) return; // still coming
    const spare = fresh.filter((s) => !ids.includes(s.id));
    ids.forEach((id, i) => { if (!id) ids[i] = spare.shift()?.id ?? null; });
  }
  setShared(KEY, null);
  const found = ids.filter(Boolean);
  if (found.length) createWith(found, req.name);
}

export function renderImport(view) {
  const t = theme();
  const count = picked(view).length;
  const ok = count > 0;
  const button = (id, text, primary, action, on = true) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
    .when(!on, (el) => el.opacity(0.5))
    .when(on, (el) => el.cursor_pointer().hover((s) => s.bg(primary ? t.solid : t.hover).opacity(0.92)).on_click(action)).child(text);
  const small = (id, icon, text, action) => h_flex().id(id).h(28).px(9).gap(6).items_center().rounded(7)
    .border_1().border_color(t.input).bg(t.raised).text_size(12).text_color(t.foreground)
    .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(action)
    .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13).text_color(t.muted)).child(text);
  const rows = view.list.map((x, i) => h_flex().id(`fi-${i}`).h(36).flex_none().px(8).gap(9).items_center().rounded(7).cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { x.on = !x.on; cx.notify(); })
    .child(h_flex().size(15).flex_none().rounded(4).border_1().items_center().justify_center()
      .border_color(x.on ? t.accent : t.input).bg(x.on ? t.accent : t.background)
      .when(x.on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(11).text_color(t.solid_foreground ?? "#ffffff"))))
    .child(svg("mods/workspace-chrome/folder.svg").size(14).flex_none().text_color(t.muted))
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().text_size(12.8).text_color(x.on ? t.foreground : t.muted).child(base(x.path)))
      .child(div().truncate().text_size(10.5).text_color(t.dim).child(parent(x.path)))));
  const empty = v_flex().flex_1().items_center().justify_center().gap(6).px(20).text_size(12).text_color(t.dim)
    .child(svg("mods/workspace-chrome/folder-plus.svg").size(22).text_color(t.dim))
    .child(div().child("Add folders, or drop them here from Finder."));
  return v_flex().id("folder-import").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
    .on_drop((e, cx) => dropped(view, e.paths, cx))
    .size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
    .child(h_flex().flex_none().items_center().child(div().flex_1().text_size(15).font_semibold().child("Spaces from folders"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().flex_none().pt(6).text_size(11.5).text_color(t.dim).child("Each folder you tick opens as a new space."))
    .child(h_flex().flex_none().pt(14).gap(6)
      .child(small("fi-one", "folder", "Add folder…", (_e, cx) => chooseOne(view, cx)))
      .child(small("fi-parent", "folder-plus", "Add subfolders of…", (_e, cx) => chooseParent(view, cx)))
      .child(div().flex_1())
      .when(view.list.length > 1, (el) => el.child(div().id("fi-all").px(4).text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { const all = view.list.every((x) => x.on); view.list.forEach((x) => { x.on = !all; }); cx.notify(); })
        .child(view.list.every((x) => x.on) ? "None" : "All"))))
    .child(v_flex().flex_1().min_h(0).mt(8).p(4).rounded(9).border_1().border_color(t.input).bg(t.background).overflow_y_scrollbar()
      .when(!view.list.length, (el) => el.child(empty))
      .children(rows))
    .when(Boolean(view.note), (el) => el.child(div().flex_none().pt(6).text_size(11.5).text_color(t.blocked).child(view.note)))
    .child(div().flex_none().pt(14).pb(7).text_size(11.5).text_color(t.dim).child("Group them in a list folder"))
    .child(Input.new(view.input).flex_none().h(36).px(10).rounded(9).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
    .child(h_flex().flex_none().pt(14).gap(8).items_center()
      .child(div().flex_1().text_size(11.5).text_color(t.dim).child(count ? `${count} space${count === 1 ? "" : "s"}${named(view) ? ` in "${view.input.value().trim()}"` : ""}` : "Tick at least one"))
      .child(button("fi-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
      .child(button("fi-create", count > 1 ? `Open ${count}` : "Open", true, () => submit(view), ok)));
}
