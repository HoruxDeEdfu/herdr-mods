// Files with an editor: the project tree, files open in tabs, edits saved with
// Cmd/Ctrl+S. Saves never replace a file an agent changed meanwhile: writeTextFile
// only writes over the text this tab loaded, and a changed file asks first.
// Tabs belong to the space and come back after a restart; unsaved edits are kept
// as drafts in .drafts/ until saved or discarded.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, ScrollHandle, Scrollbar, v_virtual_list, TextView, InputState, Input } from "gpui-base";
import { spaces, readTextFile, writeTextFile, watchFolder, nextCommand, theme, settings, shared, setShared, home, exec, window, props, openOverlay } from "herdr";
import { location, locationKey, languageOf, directory, PER_FOLDER, TOTAL } from "./tree.js";
import { lineDiff } from "./diff.js";
import { loadDrafts, saveDrafts } from "./drafts.js";
import { isImage, loadImage, dropFile, heartbeat, sweep, clearOwn, formatBytes } from "./images.js";
import { renderMenu, menuHeight, PICK } from "./menu.js";
import { blobId, knownArgs, folderOf } from "./gitblob.js"; // git-panel integration
import { badName, create, badRename, rename, trash } from "./create.js";
import { listFiles, search } from "./search.js";
import { createHash } from "crypto";
import { Buffer } from "buffer";

const SESSIONS = "code-files.sessions";
const WIDE = 640, TREE_WIDTH = 230, POLL = 3000;
const basename = (path) => path.split(/[\\/]/).pop() || path;
const isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path);

const revealLabel = () => { const p = window()?.platform; return p === "macos" ? "Reveal in Finder" : p === "windows" ? "Show in Explorer" : "Open containing folder"; };

export default class CodeFiles extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    // A popup copy of this mod draws the context menu and nothing else.
    const menu = props()?.menu;
    if (menu) { this.kind = "menu"; this.sel = menu.items.findIndex(i => !i.disabled && !i.sep); this.handle.focus(); return; }
    this.kind = "panel";
    this.uid = Math.random().toString(36).slice(2, 10);
    this.menuActions = new Map(); this.menuNonce = null;
    // Image cache: this copy's folder, kept alive by a heartbeat; folders of copies that are gone are swept.
    heartbeat(this.uid);
    cx.spawn(async () => sweep(this.uid));
    cx.timer.every(60000, () => { heartbeat(this.uid); sweep(this.uid); });
    // Tree (as Herdr's Files): follows the focused pane's folder.
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    // Tabs: one session per space, kept alive while the panel lives.
    this.sessions = new Map(); this.spaceId = undefined;
    this.drafts = {}; this.draftsChanged = false; this.ready = false;
    this.width = 0; this.treeWide = true; this.treeNarrow = false;
    this.view = "editor"; this.diff = null; this.confirm = null; this.flash = null; this.ticks = 0;
    this.tabScroll = ScrollHandle.new();
    this.dialogHandle = cx.focus_handle();
    // File search: an index of the folder's files, built when the search is first used.
    this.find = InputState.new({ placeholder: "Search files…" });
    this.find.on("change", (_e, cx) => { this.findText = this.find.value(); this.findSel = 0; this.findScroll.scroll_to_item(0); this.runSearch(cx); });
    this.find.on("submit", (_e, cx) => this.openFound(this.findSel, cx));
    this.findText = ""; this.findSel = 0; this.found = []; this.index = null;
    this.findScroll = ScrollHandle.new();
    // Cmd+W closes the file tab while this panel has the keyboard, not Herdr's tab.
    // Bound here (a key context of our own) so keys.json stays Herdr's and keeps updating.
    try { console.log(`code-files: ${cx.bind_keys([{ keystroke: "cmd-w", action: "code_files_close_tab", context: "CodeFiles" }])} key binding`); }
    catch (e) { console.log(`code-files: cannot bind cmd-w: ${e}`); }
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
    cx.timer.every(POLL, cx => this.tick(cx));
    cx.spawn(async cx => {
      this.drafts = await loadDrafts();
      this.ready = true;
      cx.notify();
    });
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "save") this.save(this.activeBuffer(), cx);
        else if (c === "close-tab") this.requestClose(this.activeBuffer(), cx);
        else if (c === "focus") this.handle.focus();
        else if (c === "toggle-mode") { const b = this.activeBuffer(); if (b) this.setMode(b, b.mode === "edit" ? "view" : "edit", cx); }
        cx.notify();
      }
    });
  }

  async close() {
    if (this.kind === "menu") return;
    await clearOwn(this.uid);
    this.collectDrafts();
    if (this.draftsChanged) await saveDrafts(this.drafts);
  }

  // ---------- sessions ----------

  session() {
    if (!this.sessions.has(this.spaceId)) this.sessions.set(this.spaceId, { tabs: [], active: null });
    return this.sessions.get(this.spaceId);
  }
  activeBuffer() {
    const s = this.session();
    const buf = s.tabs.find(b => b.path === s.active) ?? s.tabs[0] ?? null;
    if (buf) s.active = buf.path;
    return buf;
  }

  switchSpace(space, cx) {
    this.spaceId = space; this.view = "editor"; this.diff = null; this.confirm = null;
    if (this.sessions.has(space)) { for (const b of this.session().tabs) this.check(b, cx); return; }
    const stored = (shared(SESSIONS) ?? {})[space];
    const s = this.session();
    for (const f of stored?.files ?? []) this.open(f.path, f.on ?? null, cx, false);
    s.active = stored?.active && s.tabs.some(b => b.path === stored.active) ? stored.active : s.tabs[0]?.path ?? null;
  }

  persist() {
    const live = new Set(spaces().map(s => s.id)), all = {};
    for (const [id, v] of Object.entries(shared(SESSIONS) ?? {})) if (live.has(id)) all[id] = v;
    const s = this.session();
    all[this.spaceId] = { files: s.tabs.map(b => ({ path: b.path, on: b.on })), active: s.active };
    if (!s.tabs.length) delete all[this.spaceId];
    if (JSON.stringify(all) !== JSON.stringify(shared(SESSIONS) ?? {})) setShared(SESSIONS, all);
  }

  // ---------- buffers ----------

  open(path, on, cx, activate = true) {
    const s = this.session();
    let buf = s.tabs.find(b => b.path === path);
    if (!buf) {
      buf = { path, on, name: basename(path), state: null, baseline: null, dirty: false, readonly: Boolean(on) || isImage(path),
              image: null, fit: true,
              missing: false, error: null, conflict: null, overwrite: false, loading: true, saving: false,
              // Every file opens to read; editing is a deliberate switch (Edit, Cmd+E).
              mode: "view", viewText: "", viewState: null };
      s.tabs.push(buf);
      this.load(buf, cx);
    }
    if (activate) {
      s.active = path; this.view = "editor"; this.diff = null;
      if (this.width < WIDE) this.treeNarrow = false;
      this.tabScroll.scroll_to_item(s.tabs.indexOf(buf));
    }
    this.persist();
    return buf;
  }

  load(buf, cx) {
    if (isImage(buf.path)) { this.loadImageBuf(buf, cx); return; }
    cx.spawn(async cx => {
      let text;
      try { text = await readTextFile(buf.path, { on: buf.on }); }
      catch { buf.error = "Too large or unreadable: files up to 1 MiB open here"; buf.loading = false; cx.notify(); return; }
      const draft = this.drafts[buf.path];
      if (text === null && !draft) { buf.error = "This file is no longer available"; buf.loading = false; cx.notify(); return; }
      if (text !== null && text.includes("\0")) { buf.error = "Binary file · no text editing"; buf.loading = false; cx.notify(); return; }
      buf.baseline = draft ? draft.baseline : text;
      buf.missing = buf.baseline === null;
      buf.state = this.editorState(buf, draft ? draft.text : text, buf.readonly);
      buf.state.on("change", (_e, cx) => this.changed(buf, cx));
      buf.dirty = draft ? draft.text !== draft.baseline : false;
      // A restored draft opens where it was left: editing.
      if (buf.dirty && !buf.readonly) buf.mode = "edit";
      this.refreshView(buf);
      // A draft written over a version that has since changed on disk: ask.
      if (draft && draft.baseline !== text) { buf.conflict = { disk: text }; this.markInGit(buf, cx); }
      buf.loading = false;
      cx.notify();
    });
  }

  // An image tab: copied into the cache and shown from there. Called again when
  // the file changes; a new version gets a new cache file (named by its content).
  loadImageBuf(buf, cx) {
    if (buf.imageLoading) return;
    buf.imageLoading = true;
    cx.spawn(async cx => {
      try {
        const img = await loadImage(this.uid, buf.path, buf.on);
        const old = buf.image;
        if (!this.allTabs().includes(buf)) { this.dropImage(img.name); return; } // closed meanwhile
        buf.image = img; buf.error = null;
        if (old && old.name !== img.name) this.dropImage(old.name, buf);
      } catch (e) {
        if (!buf.image) buf.error = e?.message ?? String(e);
        else if (buf.on === null) this.notice(`Cannot reload ${buf.name}: ${e?.message ?? e}`, "warning");
      } finally { buf.imageLoading = false; buf.loading = false; cx.notify(); }
    });
  }

  allTabs() { return [...this.sessions.values()].flatMap(s => s.tabs); }

  // Deletes a cache file unless another tab still shows the same image.
  dropImage(name, except) {
    if (!name || this.allTabs().some(b => b !== except && b.image?.name === name)) return;
    dropFile(this.uid, name);
  }

  editorState(buf, value, readonly) {
    const t = theme();
    return EditorState.new({
      language: languageOf(buf.path), value, readonly,
      font_family: settings().font_family, font_size: 13,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
  }

  // The read view: rendered Markdown, or a read-only copy of the editor. The
  // editable state stays alive behind it, so undo survives switching modes.
  refreshView(buf) {
    if (!buf.state) return;
    buf.viewText = buf.state.value();
    if (isMarkdown(buf.path)) return;
    if (buf.viewState) buf.viewState.set_value(buf.viewText);
    else buf.viewState = this.editorState(buf, buf.viewText, true);
  }

  setMode(buf, mode, cx) {
    if (!buf?.state || buf.mode === mode || (mode === "edit" && buf.readonly)) return;
    if (mode === "view") this.refreshView(buf);
    buf.mode = mode;
    if (this.view === "diff") { this.view = "editor"; this.diff = null; }
    cx.notify();
  }

  changed(buf, cx) {
    const dirty = buf.missing || buf.state.value() !== buf.baseline;
    this.draftsChanged = true;
    if (dirty !== buf.dirty) { buf.dirty = dirty; cx.notify(); }
  }

  release(buf) {
    if (buf.image) { const name = buf.image.name; buf.image = null; this.dropImage(name, buf); }
    buf.state?.release(); buf.viewState?.release();
    buf.state = null; buf.viewState = null;
    if (this.drafts[buf.path]) { delete this.drafts[buf.path]; this.draftsChanged = true; }
  }

  replaceText(buf, text) {
    buf.baseline = text; buf.missing = false; buf.conflict = null; buf.overwrite = false;
    buf.state.set_value(text);
    buf.dirty = false;
    this.refreshView(buf);
    if (this.drafts[buf.path]) { delete this.drafts[buf.path]; this.draftsChanged = true; }
  }

  save(buf, cx) {
    if (!buf?.state || buf.readonly || buf.saving) return;
    if (buf.conflict) { this.notice("Resolve the change on disk before saving", "warning"); cx.notify(); return; }
    if (!buf.dirty) return;
    const text = buf.state.value(), expected = buf.missing ? null : buf.baseline;
    buf.saving = true;
    cx.spawn(async cx => {
      try {
        await writeTextFile(buf.path, text, expected);
        buf.baseline = text; buf.missing = false; buf.overwrite = false;
        buf.dirty = buf.state ? buf.state.value() !== text : false;
        if (!buf.dirty && this.drafts[buf.path]) { delete this.drafts[buf.path]; this.draftsChanged = true; }
        this.notice(`Saved ${buf.name}`, "success");
        if (buf.afterSave) { const next = buf.afterSave; buf.afterSave = null; next(cx); }
      } catch (e) {
        buf.afterSave = null;
        const disk = await readTextFile(buf.path, { on: buf.on }).catch(() => undefined);
        if (disk !== undefined && disk !== expected) buf.conflict = { disk };
        else this.notice(`Cannot save ${buf.name}: ${e}`, "error");
      } finally { buf.saving = false; cx.notify(); }
    });
    cx.notify();
  }

  // Compares an open file with the disk: a clean tab follows the disk, an edited one asks.
  check(buf, cx) {
    if (!buf?.state || buf.saving || buf.checking) return;
    buf.checking = true;
    cx.spawn(async cx => {
      try {
        const disk = await readTextFile(buf.path, { on: buf.on }).catch(() => undefined);
        if (disk === undefined || !buf.state || buf.saving) return;
        if (disk === (buf.missing ? null : buf.baseline)) { if (buf.conflict) { buf.conflict = null; cx.notify(); } return; }
        if (buf.conflict && buf.conflict.disk === disk) return;
        if (!buf.dirty) {
          if (disk === null) { buf.missing = true; buf.dirty = true; this.notice(`${buf.name} was deleted on disk`, "warning"); }
          else { this.replaceText(buf, disk); this.notice(`Reloaded ${buf.name}: changed on disk`, "info"); }
        } else { buf.conflict = { disk }; this.markInGit(buf, cx); }
        cx.notify();
      } finally { buf.checking = false; }
    });
  }

  // git-panel integration: after a checkout or merge, an edited tab may hold
  // a version Git already stores (another branch's). Then Reload loses
  // nothing, and the bar says so. Only a hint: reloading is still the person's click.
  markInGit(buf, cx) {
    const c = buf.conflict;
    if (!c || buf.on || !buf.state) return;
    const text = buf.state.value();
    cx.spawn(async cx => {
      try {
        const r = await exec("git", knownArgs(blobId(text, createHash, (x) => Buffer.from(x, "utf8"))), { cwd: folderOf(buf.path) });
        if (buf.conflict === c && buf.state?.value() === text) { c.inGit = r.code === 0; cx.notify(); }
      } catch {}
    });
  }

  tick(cx) {
    this.ticks++;
    if (this.flash && Date.now() - this.flash.at > 3500) { this.flash = null; cx.notify(); }
    if (!this.ready || this.spaceId === undefined) return;
    // Local files every tick; files on another machine every fourth.
    for (const b of this.session().tabs) if (!b.on || this.ticks % 4 === 0) this.check(b, cx);
    this.collectDrafts();
    if (this.draftsChanged) { this.draftsChanged = false; const copy = { ...this.drafts }; cx.spawn(async () => saveDrafts(copy)); }
  }

  collectDrafts() {
    for (const s of this.sessions.values()) for (const b of s.tabs) {
      if (!b.state || b.readonly) continue;
      if (b.dirty) {
        const text = b.state.value(), baseline = b.missing ? null : b.baseline, d = this.drafts[b.path];
        if (!d || d.text !== text || d.baseline !== baseline) { this.drafts[b.path] = { text, baseline, at: Date.now() }; this.draftsChanged = true; }
      } else if (this.drafts[b.path]) { delete this.drafts[b.path]; this.draftsChanged = true; }
    }
  }

  notice(text, level = "info") { this.flash = { text, level, at: Date.now() }; }

  // ---------- closing and conflicts ----------

  requestClose(buf, cx) {
    if (!buf) return;
    if (buf.dirty && !buf.readonly && buf.state) {
      this.ask({
        title: `Save changes to ${buf.name}?`,
        detail: "Your changes will be lost if you don't save them.",
        actions: [
          { label: "Save", primary: true, run: cx => { buf.afterSave = cx => this.closeTab(buf, cx); this.save(buf, cx); } },
          { label: "Don't save", danger: true, run: cx => this.closeTab(buf, cx) },
          { label: "Cancel" }] }, cx);
    } else this.closeTab(buf, cx);
  }

  closeTab(buf, cx) {
    const s = this.session(), i = s.tabs.indexOf(buf);
    if (i < 0) return;
    this.release(buf);
    s.tabs.splice(i, 1);
    if (s.active === buf.path) s.active = (s.tabs[i] ?? s.tabs[i - 1])?.path ?? null;
    if (this.diff?.path === buf.path) { this.diff = null; this.view = "editor"; }
    this.persist();
    cx.notify();
  }

  reloadFromDisk(buf, cx, safe = false) {
    const disk = buf.conflict ? buf.conflict.disk : buf.baseline;
    const go = cx => {
      if (disk === null) { this.closeTab(buf, cx); return; }
      this.replaceText(buf, disk); this.view = "editor"; this.diff = null;
      this.notice(`Reloaded ${buf.name} from disk`, "info"); cx.notify();
    };
    if (!buf.dirty || safe) { go(cx); return; }
    this.ask({
      title: `Discard your changes to ${buf.name}?`,
      detail: disk === null ? "The file was deleted on disk. Its tab closes." : "The tab shows the version on disk. Your edits are lost.",
      actions: [{ label: "Discard mine", danger: true, primary: true, run: go }, { label: "Cancel" }] }, cx);
  }

  keepMine(buf, cx) {
    const disk = buf.conflict?.disk ?? null;
    buf.baseline = disk; buf.missing = disk === null; buf.conflict = null; buf.overwrite = true;
    buf.dirty = true; this.draftsChanged = true;
    this.view = "editor"; this.diff = null;
    cx.notify();
  }

  compare(buf, cx) {
    const disk = buf.conflict ? buf.conflict.disk : buf.baseline;
    const rows = lineDiff(disk ?? "", buf.state.value());
    this.diff = { path: buf.path, rows: rows ?? [{ kind: "@", text: "Too many differences to compare here" }] };
    this.diffWidth = Math.max(300, ...this.diff.rows.map(r => (String(r.text ?? "").length + 1) * 7 + 100));
    this.view = "diff";
    cx.notify();
  }

  ask(dialog, cx) {
    this.confirm = dialog;
    this.dialogHandle.focus();
    cx.notify();
  }
  answer(action, cx) {
    this.confirm = null;
    this.handle.focus();
    action?.run?.(cx);
    cx.notify();
  }

  // ---------- tree (from Herdr's Files) ----------

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try {
        while (this.context === context) {
          const changed = await watchFolder(root);
          if (!this.current(context)) continue;
          this.refresh(cx);
          if (this.index) this.index.stale = true;
          const all = changed.includes(root), set = new Set(changed);
          for (const b of this.session().tabs) if (!b.on && (all || set.has(b.path))) { if (b.image) this.loadImageBuf(b, cx); else this.check(b, cx); }
        }
      } catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) { return this.context === context && locationKey() === context.key; }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = locationKey();
    if (next !== this.context?.key) {
      if (this.context) this.saved.set(this.context.key, { folders: this.folders });
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.watched = null; this.error = null; this.limited = false; this.loading = false;
      this.index = null; if (this.findText) this.runSearch(cx);
    }
    if (!cwd || this.loading) return;
    const context = this.context;
    this.loading = true; this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {};
        if (top?.code === 0) {
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) { this.folders.delete(folder); this.entries.delete(folder); }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // ---------- context menu (a popup copy of this mod) ----------

  openMenu(title, items, cx) {
    const nonce = Math.random().toString(36).slice(2);
    this.menuActions = new Map(items.filter(i => i.run).map(i => [i.id, i.run]));
    this.menuNonce = nonce;
    openOverlay({ mod: "code-files", kind: "popup", width: 260, height: menuHeight(title, items), props: { menu: { owner: this.uid, nonce, title, items: items.map(({ run, ...rest }) => rest) } } });
    cx.notify();
  }

  takePick(cx) {
    const pick = shared(PICK);
    if (!pick || pick.owner !== this.uid || pick.nonce !== this.menuNonce) return;
    this.menuNonce = null;
    const run = this.menuActions.get(pick.id);
    cx.spawn(async cx => { setShared(PICK, null); run?.(cx); cx.notify(); });
  }

  // A file or folder of the tree, or an open tab (tab: its buffer).
  entryMenu({ path, on, dir, mark, tab }, cx) {
    const local = !on, rel = this.relative(path), git = !dir && !isImage(path) && (mark === "M" || mark === "A" || mark === "U");
    const remoteHint = "Not available for files on another machine";
    // New file / folder: inside a folder, or beside a file (not from a tab).
    const where = dir ? path : folderOf(path);
    const items = [
      ...(tab ? [] : [
        { id: "new-file", label: "New file…", disabled: !local, hint: local ? undefined : remoteHint, run: cx => this.askCreate(where, false, cx) },
        { id: "new-folder", label: "New folder…", disabled: !local, hint: local ? undefined : remoteHint, run: cx => this.askCreate(where, true, cx) },
        { id: "s0", sep: true }]),
      { id: "reveal", label: revealLabel(), disabled: !local, hint: local ? undefined : remoteHint, run: cx => this.reveal(path, cx) },
      { id: "open-default", label: dir ? "Open folder" : "Open with default app", disabled: !local, hint: local ? undefined : remoteHint, run: cx => this.openDefault(path, cx) },
      { id: "s1", sep: true },
      { id: "copy-path", label: "Copy path", run: cx => this.copy(path, "Path", cx) },
      { id: "copy-rel", label: "Copy relative path", disabled: rel === path, run: cx => this.copy(rel, "Relative path", cx) },
    ];
    items.push(
      { id: "s-edit", sep: true },
      { id: "rename", label: "Rename…", disabled: !local, hint: local ? undefined : remoteHint, run: cx => this.askRename(path, dir, cx) },
      { id: "trash", label: "Move to Trash", danger: true, disabled: !local, hint: local ? "You can put it back from the Trash" : remoteHint, run: cx => this.askTrash(path, dir, cx) });
    if (!dir) items.push(
      { id: "s2", sep: true },
      { id: "changes", label: "View changes", disabled: !git, hint: git ? "Working tree against the last commit" : isImage(path) ? "Images have no text diff" : "No uncommitted changes", run: cx => this.gitDiff(path, on, cx) });
    if (tab?.image) items.push({ id: "reload", label: "Reload image", run: cx => { this.loadImageBuf(tab, cx); } });
    if (tab) items.push({ id: "s3", sep: true }, { id: "close", label: "Close tab", run: cx => this.requestClose(tab, cx) });
    this.openMenu(basename(path), items, cx);
  }

  // ---------- new files and folders ----------

  askCreate(dir, folder, cx) {
    if (this.on || !dir) return;
    const input = InputState.new({ value: "" });
    this.creating = { dir, folder, input, error: null, busy: false };
    this.watchInput(input, cx);
  }

  // Rename: the same dialog, the name filled in with its stem selected.
  askRename(path, folder, cx) {
    if (this.on) return;
    const name = basename(path), dot = folder ? -1 : name.lastIndexOf(".");
    const input = InputState.new({ value: name });
    input.set_selected_range({ start: 0, end: dot > 0 ? dot : name.length });
    this.creating = { rename: path, dir: folderOf(path), folder, input, error: null, busy: false };
    this.watchInput(input, cx);
  }

  watchInput(input, cx) {
    input.on("change", (_e, cx) => { if (this.creating) this.creating.error = null; cx.notify(); });
    input.on("submit", (_e, cx) => this.doCreate(cx));
    input.focus();
    cx.timer.after(100, () => input.focus());
    cx.notify();
  }

  doCreate(cx) {
    const c = this.creating;
    if (!c || c.busy) return;
    const name = c.input.value();
    const bad = c.rename ? badRename(name) : badName(name);
    if (bad) { c.error = bad; cx.notify(); return; }
    c.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (c.rename) {
          const to = await rename(c.rename, name);
          this.creating = null;
          this.moved(c.rename, to);
          this.refresh(cx);
          this.notice("Renamed", "success");
          cx.notify();
          return;
        }
        const path = await create(c.dir, name, c.folder);
        this.creating = null;
        // Unfold the folders down to it, so it shows in the tree.
        const rel = path.startsWith(this.root + "/") ? path.slice(this.root.length + 1) : null;
        if (rel) {
          const parts = rel.split("/");
          for (let i = 1; i < parts.length + (c.folder ? 1 : 0); i++) {
            const f = parts.slice(0, i).join("/");
            if (!this.folders.has(f)) this.toggle(f, cx);
          }
        }
        this.refresh(cx);
        if (!c.folder) { const buf = this.open(path, null, cx); buf.mode = "edit"; this.handle.focus(); }
        this.notice(`${c.folder ? "Folder" : "File"} created`, "success");
      } catch (e) {
        if (this.creating === c) { c.error = String(e?.message ?? e).replace(/^Error:\s*/, ""); c.busy = false; }
      }
      cx.notify();
    });
  }

  // Tabs at `from` (or inside it, a folder) follow it to `to`, unsaved edits included.
  under(path, root) { return path === root || path.startsWith(root + "/"); }

  moved(from, to) {
    for (const s of this.sessions.values()) for (const b of s.tabs) {
      if (!this.under(b.path, from)) continue;
      const next = to + b.path.slice(from.length);
      if (this.drafts[b.path]) { this.drafts[next] = this.drafts[b.path]; delete this.drafts[b.path]; this.draftsChanged = true; }
      if (s.active === b.path) s.active = next;
      if (this.diff?.path === b.path) this.diff.path = next;
      b.path = next; b.name = basename(next);
    }
    // Unfolded folders keep their place under the new name.
    const rf = this.relativeTo(from), rt = this.relativeTo(to);
    if (rf && rt) this.folders = new Set([...this.folders].map(f => (f === rf || f.startsWith(rf + "/")) ? rt + f.slice(rf.length) : f));
    this.persist();
  }

  relativeTo(path) { return this.root && path.startsWith(this.root + "/") ? path.slice(this.root.length + 1) : null; }

  askTrash(path, folder, cx) {
    if (this.on) return;
    const tabs = this.allTabs().filter(b => this.under(b.path, path));
    const unsaved = tabs.filter(b => b.dirty).length;
    this.ask({
      title: `Move “${basename(path)}” to the Trash?`,
      detail: (folder ? "The folder and everything in it go to the Trash. " : "") + "You can put it back from the Trash."
        + (unsaved ? ` ${unsaved === 1 ? "An open tab has" : `${unsaved} open tabs have`} unsaved changes that will be lost.` : ""),
      actions: [
        { label: "Move to Trash", danger: true, run: cx => this.doTrash(path, cx) },
        { label: "Cancel" }] }, cx);
  }

  doTrash(path, cx) {
    cx.spawn(async cx => {
      try {
        await trash(path);
        for (const s of this.sessions.values()) {
          const gone = s.tabs.filter(b => this.under(b.path, path));
          for (const b of gone) {
            this.release(b);
            if (this.drafts[b.path]) { delete this.drafts[b.path]; this.draftsChanged = true; }
            if (this.diff?.path === b.path) { this.diff = null; this.view = "editor"; }
          }
          if (gone.length) {
            s.tabs = s.tabs.filter(b => !gone.includes(b));
            if (gone.some(b => b.path === s.active)) s.active = s.tabs[0]?.path ?? null;
          }
        }
        const rel = this.relativeTo(path);
        if (rel) for (const f of [...this.folders]) if (f === rel || f.startsWith(rel + "/")) { this.folders.delete(f); this.entries.delete(f); }
        this.persist();
        this.refresh(cx);
        this.notice(`${basename(path)} moved to the Trash`, "success");
      } catch (e) { this.notice(String(e?.message ?? e).replace(/^Error:\s*/, ""), "error"); }
      cx.notify();
    });
  }

  createDialog(t) {
    const c = this.creating;
    if (!c) return null;
    const where = this.relative(c.dir) === c.dir ? c.dir.split(/[\\/]/).pop() : this.root === c.dir ? (this.root.split(/[\\/]/).pop() ?? "") : this.relative(c.dir);
    const cancel = cx => { this.creating = null; cx.notify(); };
    return div().absolute().inset_0().flex().items_center().justify_center().p(16)
      .child(div().absolute().inset_0().bg(t.canvas).opacity(0.7).on_mouse_down("left", (_e, cx) => cancel(cx)))
      .child(v_flex().id("cf-create").max_w(380).w_full().p(16).gap(8).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg()
        .on_key_down((e, cx) => { if (e.key === "escape") { cancel(cx); cx.stop_propagation(); } })
        .child(div().font_semibold().text_size(13).child(c.rename ? `Rename ${c.folder ? "folder" : "file"}` : c.folder ? "New folder" : "New file"))
        .child(div().text_size(12).text_color(t.muted).truncate().child(`In ${where || "this folder"}`))
        .child(Input.new(c.input).h(32).px(9).rounded(7).border_1().border_color(c.error ? t.ansi1 : t.accent).bg(t.background).text_size(12.5))
        .child(div().text_size(11.5).text_color(c.error ? t.ansi1 : t.dim).child(c.error ?? (c.rename ? "Open tabs follow the new name" : c.folder ? "Use / to make folders inside folders" : "Use / to put it in new folders, e.g. src/util.py")))
        .child(h_flex().pt(4).gap(8).justify_end()
          .child(this.button("cf-create-cancel", "Cancel", t, cancel))
          .child(this.button("cf-create-ok", c.rename ? (c.busy ? "Renaming…" : "Rename") : c.busy ? "Creating…" : "Create", t, cx => this.doCreate(cx), "primary"))));
  }

  relative(path) {
    const h = home();
    if (this.root && path.startsWith(this.root + "/")) return path.slice(this.root.length + 1);
    return h && path.startsWith(h + "/") ? "~" + path.slice(h.length) : path;
  }

  copy(text, what, cx) { cx.write_to_clipboard(text); this.notice(`${what} copied`, "success"); cx.notify(); }

  // Shows the file selected in Finder / Explorer; on Linux opens the folder that holds it.
  reveal(path, cx) {
    const p = window()?.platform;
    const [cmd, args] = p === "macos" ? ["open", ["-R", path]] : p === "windows" ? ["explorer", [`/select,${path.replace(/\//g, "\\")}`]] : ["xdg-open", [folderOf(path)]];
    this.launch(cmd, args, p === "windows", cx);
  }

  openDefault(path, cx) {
    const p = window()?.platform;
    const [cmd, args] = p === "macos" ? ["open", [path]] : p === "windows" ? ["cmd", ["/c", "start", "", path]] : ["xdg-open", [path]];
    this.launch(cmd, args, p === "windows", cx);
  }

  // explorer.exe exits with 1 even when it worked, so on Windows only a failure to start counts.
  launch(cmd, args, ignoreCode, cx) {
    cx.spawn(async cx => {
      try {
        const r = await exec(cmd, args, { timeout: 10000 });
        if (r.code !== 0 && !ignoreCode) { this.notice(`${cmd}: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`, "error"); cx.notify(); }
      } catch (e) { this.notice(`Cannot run ${cmd}: ${e}`, "error"); cx.notify(); }
    });
  }

  // The file on disk against HEAD, in the diff view (opens the file's tab first).
  gitDiff(path, on, cx) {
    cx.spawn(async cx => {
      const cwd = folderOf(path), name = basename(path);
      try {
        const [head, disk] = await Promise.all([
          exec("git", ["--no-optional-locks", "show", `HEAD:./${name}`], { cwd, on }).catch(() => null),
          readTextFile(path, { on })]);
        if (disk === null) { this.notice(`${name} is not on disk`, "warning"); cx.notify(); return; }
        const base = head?.code === 0 ? head.stdout : "";
        const buf = this.open(path, on, cx);
        const rows = lineDiff(base, disk);
        this.diff = { path, label: head?.code === 0 ? "− last commit   + on disk" : "New file · + on disk", rows: rows ?? [{ kind: "@", text: "Too many differences to compare here" }] };
        this.diffWidth = Math.max(300, ...this.diff.rows.map(r => (String(r.text ?? "").length + 1) * 7 + 100));
        this.view = "diff";
        if (buf) this.handle.focus();
      } catch (e) { this.notice(`Cannot compare ${name}: ${e?.message ?? e}`, "error"); }
      cx.notify();
    });
  }

  // ---------- file search ----------

  // Builds the index when missing or stale (the folder changed), then matches.
  runSearch(cx) {
    const context = this.context, idx = this.index;
    if (!context?.cwd || !this.findText.trim()) { this.found = []; cx.notify(); return; }
    if (idx && idx.key === context.key && !idx.stale) { this.found = search(idx.files, this.findText); cx.notify(); return; }
    if (idx?.key === context.key && idx.files) this.found = search(idx.files, this.findText);
    if (this.indexing === context) { cx.notify(); return; }
    this.indexing = context;
    cx.spawn(async cx => {
      try {
        const { files } = await listFiles(context.cwd, context.on);
        if (!this.current(context)) return;
        this.index = { key: context.key, files, error: null };
      } catch (e) {
        if (this.current(context)) this.index = { key: context.key, files: [], error: String(e?.message ?? e) };
      } finally {
        if (this.indexing === context) this.indexing = null;
        if (this.current(context) && this.findText.trim()) this.found = search(this.index?.files ?? [], this.findText);
        cx.notify();
      }
    });
    cx.notify();
  }

  openFound(i, cx) {
    const hit = this.found[i];
    if (!hit || !this.root) return;
    this.open(`${this.root}/${hit.path}`, this.on, cx);
    this.handle.focus();
    cx.notify();
  }

  clearFind(cx) {
    this.find.set_value(""); this.findText = ""; this.found = []; this.findSel = 0;
    this.handle.focus();
    cx.notify();
  }

  focusFind(cx) {
    if (this.width < WIDE) this.treeNarrow = true; else this.treeWide = true;
    this.find.focus();
    cx.timer.after(50, () => this.find.focus());
    cx.notify();
  }

  findBox(t) {
    const move = (d, cx) => {
      if (!this.found.length) return;
      this.findSel = Math.max(0, Math.min(this.found.length - 1, this.findSel + d));
      this.findScroll.scroll_to_item(this.findSel);
      cx.notify();
    };
    return h_flex().id("cf-find").flex_none().h(28).mx(6).mt(6).px(8).gap(6).items_center().rounded(7).border_1()
      .border_color(this.findText ? t.accent : t.input).bg(t.background)
      .on_key_down((e, cx) => {
        if (e.key === "down") move(1, cx);
        else if (e.key === "up") move(-1, cx);
        else if (e.key === "escape") this.clearFind(cx);
        else return;
        cx.stop_propagation();
      })
      .child(svg("mods/code-files/search.svg").size(12).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).h_full().child(Input.new(this.find).h_full().text_size(12).text_color(t.foreground)))
      .when(Boolean(this.findText), el => el.child(div().id("cf-find-clear").w(16).h(16).flex_none().flex().items_center().justify_center().rounded(4)
        .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Clear (Esc)")
        .on_click((_e, cx) => { cx.stop_propagation(); this.clearFind(cx); }).child("×")));
  }

  results(t, active) {
    const idx = this.index, busy = this.indexing === this.context;
    const note = (text) => div().p(8).text_size(12).text_color(t.dim).child(text);
    const list = v_flex().id("cf-found").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.findScroll).p(6)
      .children(this.found.map((hit, i) => {
        const abs = `${this.root}/${hit.path}`, cut = hit.path.lastIndexOf("/");
        const name = hit.path.slice(cut + 1), dir = cut > 0 ? hit.path.slice(0, cut) : "", mark = this.marks[abs];
        return h_flex().id(`cf-hit-${hit.path}`).h(28).flex_none().px(8).gap(7).items_center().rounded(7).cursor_pointer()
          .when(i === this.findSel, el => el.bg(t.selected)).when(i !== this.findSel && abs === active, el => el.bg(t.hover)).hover(s => s.bg(t.hover))
          .tooltip(hit.path)
          .on_click((_e, cx) => { this.findSel = i; this.openFound(i, cx); })
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.entryMenu({ path: abs, on: this.on, dir: false, mark }, cx); })
          .child(svg("mods/code-files/file.svg").size(14).flex_none().text_color(t.muted))
          .child(div().flex_none().max_w_full().truncate().child(name))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))
          .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark)));
      }));
    const empty = !this.found.length;
    return v_flex().flex_1().min_h(0)
      .when(empty, el => el.child(note(idx?.error ? `Cannot search: ${idx.error}` : busy && !idx?.files?.length ? "Indexing files…" : "No matching files")))
      .when(!empty, el => el.child(list))
      .when(!empty && this.found.length >= 200, el => el.child(div().px(10).py(4).text_size(11).text_color(t.dim).child("Showing the best 200 · type more to narrow")));
  }

  // ---------- rendering ----------

  rows(prefix, depth, out, t, active) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, abs = `${this.root}/${path}`, open = this.folders.has(path), mark = this.marks[abs];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(!entry.dir && abs === active, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { if (entry.dir) this.toggle(path, cx); else { this.open(abs, this.on, cx); cx.notify(); } })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.entryMenu({ path: abs, on: this.on, dir: entry.dir, mark }, cx); })
        .child(entry.dir ? svg(`mods/code-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/code-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, active);
    }
    return out;
  }

  tree(t, active) {
    return v_flex().size_full().min_h(0)
      .when(Boolean(this.root), el => el.child(this.findBox(t)))
      .child(this.findText.trim() ? this.results(t, active) : this.folderTree(t, active));
  }

  folderTree(t, active) {
    return v_flex().id("files-tree").flex_1().w_full().min_h(0).overflow_y_scrollbar().p(6)
      // Right-click below the files: new file or folder at the top.
      .on_mouse_down("right", (_e, cx) => {
        if (!this.root) return;
        const local = !this.on, hint = local ? undefined : "Not available for files on another machine";
        this.openMenu(this.root.split(/[\\/]/).pop(), [
          { id: "new-file", label: "New file…", disabled: !local, hint, run: cx => this.askCreate(this.root, false, cx) },
          { id: "new-folder", label: "New folder…", disabled: !local, hint, run: cx => this.askCreate(this.root, true, cx) }], cx);
      })
      .children(this.rows("", 0, [], t, active))
      .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
      .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")));
  }

  tabStrip(t, s) {
    return h_flex().id("cf-tabs").h(34).flex_none().w_full().min_w(0).overflow_x_scrollbar().track_scroll(this.tabScroll).border_b(1).border_color(t.border).bg(t.chrome)
      .children(s.tabs.map(b => {
        const active = b.path === s.active, warn = Boolean(b.conflict) || (b.missing && Boolean(b.state));
        return h_flex().id(`cf-tab-${b.path}`).h_full().flex_none().pl(12).pr(6).gap(6).items_center().cursor_pointer()
          .border_r(1).border_color(t.border).text_size(12)
          .bg(active ? t.background : t.chrome).text_color(active ? t.foreground : t.muted)
          .when(!active, el => el.hover(st => st.bg(t.hover)))
          .tooltip(b.path)
          .on_click((_e, cx) => { this.open(b.path, b.on, cx); cx.notify(); })
          .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); this.requestClose(b, cx); })
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.entryMenu({ path: b.path, on: b.on, dir: false, mark: this.marks[b.path], tab: b }, cx); })
          .when(warn, el => el.child(div().text_color(t.blocked).font_semibold().child("!")))
          .child(div().max_w(180).truncate().when(active, el => el.font_semibold()).child(b.name))
          .child(div().id(`cf-close-${b.path}`).w(18).h(18).flex_none().flex().items_center().justify_center().rounded(4)
            .text_color(b.dirty ? t.accent : t.dim).hover(st => st.bg(t.raised).text_color(t.foreground))
            .tooltip(b.dirty ? "Unsaved changes · Close" : "Close")
            .on_click((_e, cx) => { cx.stop_propagation(); this.requestClose(b, cx); })
            .child(b.dirty ? "●" : "×"));
      }));
  }

  button(id, label, t, onClick, kind) {
    const bg = kind === "primary" ? t.solid : t.raised, fg = kind === "primary" ? t.solid_foreground : kind === "danger" ? t.ansi1 : t.foreground;
    return div().id(id).h(24).px(10).flex_none().flex().items_center().rounded(6).border_1().border_color(kind === "primary" ? bg : t.input).bg(bg).text_color(fg)
      .text_size(12).cursor_pointer().hover(s => s.opacity(0.88)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(label);
  }

  iconButton(id, icon, hint, t, onClick) {
    return div().id(id).w(24).h(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(hint)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(`mods/code-files/${icon}.svg`).size(14));
  }

  banner(t, buf) {
    if (!buf?.state) return null;
    const bar = (tone, text, actions) => h_flex().flex_none().px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised)
      .child(div().w(3).h(18).rounded(2).flex_none().bg(tone))
      .child(div().flex_1().min_w(0).text_size(12).child(text)).children(actions);
    if (buf.conflict?.inGit && buf.conflict.disk !== null) return bar(t.accent, "Changed on disk (a branch switch or merge?). Your unsaved text is a version Git already stores, so reloading loses nothing.", [
      this.button("cf-compare", "Compare", t, cx => this.compare(buf, cx)),
      this.button("cf-reload-safe", "Reload", t, cx => this.reloadFromDisk(buf, cx, true), "primary"),
      this.button("cf-keep", "Keep mine", t, cx => this.keepMine(buf, cx))]);
    if (buf.conflict) {
      const gone = buf.conflict.disk === null;
      return bar(t.blocked, gone ? "Deleted on disk while you had unsaved changes." : "Changed on disk while you had unsaved changes.", [
        this.button("cf-compare", "Compare", t, cx => this.compare(buf, cx)),
        this.button("cf-reload", gone ? "Close" : "Reload", t, cx => this.reloadFromDisk(buf, cx), "danger"),
        this.button("cf-keep", "Keep mine", t, cx => this.keepMine(buf, cx))]);
    }
    if (buf.overwrite) return bar(t.accent, "Saving replaces the version on disk with yours.", [this.button("cf-save-now", "Save", t, cx => this.save(buf, cx), "primary")]);
    if (buf.missing) return bar(t.blocked, "This file is not on disk. Save to create it again.", [
      this.button("cf-save-missing", "Save", t, cx => this.save(buf, cx), "primary"),
      this.button("cf-close-missing", "Close", t, cx => this.requestClose(buf, cx))]);
    if (buf.readonly) return bar(t.dim, "Read only: files on another machine can't be saved from here.", []);
    return null;
  }

  diffView(t, buf) {
    const rows = this.diff.rows;
    const row = ({ kind, a, b, text }) => kind === "@"
      ? div().w_full().px(12).h(20).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text)
      : h_flex().w_full().h(20).flex_none().gap(8).when(kind === "+", e => e.bg(t.ansi2 + "18")).when(kind === "-", e => e.bg(t.ansi1 + "18"))
        .child(div().w(34).flex_none().text_right().text_color(t.dim).child(a === undefined ? "" : String(a)))
        .child(div().w(34).flex_none().text_right().text_color(t.dim).child(b === undefined ? "" : String(b)))
        .child(div().w(10).flex_none().text_color(kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : t.dim).child(kind.trim()))
        .child(div().flex_1().min_w(0).whitespace_nowrap().child(text));
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised).text_size(12)
        .child(this.button("cf-diff-back", "← Back", t, cx => { this.view = "editor"; this.diff = null; cx.notify(); }))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(this.diff.label ?? (buf?.conflict ? "− on disk   + yours" : "− saved   + yours")))
        .when(Boolean(buf?.conflict) && !this.diff.label, el => el
          .child(this.button("cf-diff-reload", buf.conflict.disk === null ? "Close" : "Reload", t, cx => this.reloadFromDisk(buf, cx, Boolean(buf.conflict?.inGit)), buf.conflict?.inGit ? "primary" : "danger"))
          .child(this.button("cf-diff-keep", "Keep mine", t, cx => this.keepMine(buf, cx)))))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(12)
        .child(div().id("cf-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(this.diffWidth).h_full().child(v_virtual_list("cf-diff", rows.length, 20, i => String(i),
            range => rows.slice(range.start, range.end).map(row)).size_full())))
        .child(Scrollbar.vertical("cf-diff").viewport_from_layout().absolute().inset_0()));
  }

  editorArea(t, s, buf) {
    if (!s.tabs.length) return v_flex().flex_1().h_full().min_h(0).items_center().justify_center().gap(4).text_color(t.dim).text_size(12)
      .child(div().child("No open files")).child(div().child("Pick a file in the tree to edit it · right-click for more"));
    return v_flex().flex_1().h_full().min_w(0).min_h(0)
      .child(this.tabStrip(t, s))
      .child((this.view === "diff" ? null : this.banner(t, buf)) ?? div())
      .child(this.view === "diff" && this.diff && buf?.path === this.diff.path ? this.diffView(t, buf)
        : buf?.image ? this.imageView(t, buf)
        : buf?.state ? this.content(t, buf)
        : div().flex_1().p(12).text_color(t.dim).child(buf?.error || (buf ? "Loading file…" : "")));
  }

  // Fit: the whole image in the pane, never enlarged past its own size. 1:1: real pixels, scrolled.
  imageView(t, img_buf) {
    const img = img_buf.image, w = img.width, h = img.height, known = Boolean(w && h);
    const pic = image(img.src);
    const sized = known ? pic.w(w).h(h) : pic.size_full();
    const fit = img_buf.fit || !known;
    return v_flex().flex_1().min_h(0).min_w(0)
      .child(h_flex().flex_none().px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised).text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`${img.format}${known ? ` · ${w}×${h}` : ""} · ${formatBytes(img.bytes)}`))
        .when(known, el => el.child(this.button("cf-img-fit", img_buf.fit ? "1:1" : "Fit", t, cx => { img_buf.fit = !img_buf.fit; cx.notify(); })))
        .when(!img_buf.on, el => el.child(this.button("cf-img-reveal", revealLabel(), t, cx => this.reveal(img_buf.path, cx)))))
      .child(fit
        ? div().flex_1().min_h(0).min_w(0).p(16).flex().items_center().justify_center().bg(t.canvas)
          .child(known ? sized.max_w_full().max_h_full() : sized)
        : div().id("cf-img-scroll").flex_1().min_h(0).min_w(0).overflow_scroll().bg(t.canvas)
          .child(div().p(16).w(w + 32).h(h + 32).child(sized)));
  }

  content(t, buf) {
    if (buf.mode === "edit") return Editor.new(buf.state).flex_1().min_h(0);
    if (isMarkdown(buf.path)) return div().flex_1().min_h(0).min_w(0).px(18).py(14).text_size(13).text_color(t.foreground)
      .child(TextView.markdown(`cf-md-${buf.path}`, buf.viewText).scrollable(true).selectable(true).size_full());
    return Editor.new(buf.viewState).flex_1().min_h(0);
  }

  modeSwitch(t, buf) {
    const seg = (mode, label, hint) => {
      const on = buf.mode === mode, disabled = mode === "edit" && buf.readonly;
      return div().id(`cf-mode-${mode}`).h(20).px(9).flex().items_center().rounded(5).text_size(12)
        .bg(on ? t.background : t.raised).text_color(disabled ? t.dim : on ? t.foreground : t.muted)
        .when(on, el => el.border_1().border_color(t.border).font_semibold())
        .when(!on && !disabled, el => el.cursor_pointer().hover(s => s.text_color(t.foreground)))
        .tooltip(disabled ? "Files on another machine are read only" : hint)
        .on_click((_e, cx) => { cx.stop_propagation(); this.setMode(buf, mode, cx); })
        .child(label);
    };
    return h_flex().flex_none().h(26).p(2).gap(2).rounded(7).bg(t.raised).border_1().border_color(t.border)
      .child(seg("view", "View", "Read without changing it (Cmd+E)"))
      .child(seg("edit", "Edit", "Edit this file (Cmd+E)"));
  }

  status(t, buf) {
    if (!buf) return null;
    const h = home(), rel = this.root && buf.path.startsWith(this.root + "/") ? buf.path.slice(this.root.length + 1) : h && buf.path.startsWith(h) ? "~" + buf.path.slice(h.length) : buf.path;
    const state = buf.image ? "Image" : buf.saving ? "Saving…" : buf.conflict ? "Changed on disk" : buf.dirty ? "Unsaved" : buf.state ? "Saved" : "";
    const flash = this.flash, tone = flash?.level === "error" ? t.ansi1 : flash?.level === "warning" ? t.blocked : flash?.level === "success" ? t.ansi2 : t.muted;
    return h_flex().h(24).flex_none().px(10).gap(10).items_center().border_t(1).border_color(t.border).bg(t.chrome).text_size(11).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().when(Boolean(flash), el => el.text_color(tone)).child(flash ? flash.text : rel))
      .child(div().flex_none().child(buf.image ? buf.image.format.toLowerCase() : languageOf(buf.path)))
      .child(div().flex_none().text_color(buf.conflict ? t.blocked : buf.dirty ? t.accent : t.dim).child(state));
  }

  dialog(t) {
    const d = this.confirm;
    if (!d) return null;
    const primary = d.actions.find(a => a.primary), cancel = d.actions.find(a => !a.run);
    return div().absolute().inset_0().flex().items_center().justify_center().p(16)
      .child(div().absolute().inset_0().bg(t.canvas).opacity(0.7))
      .child(v_flex().id("cf-dialog").track_focus(this.dialogHandle).max_w(380).w_full().p(16).gap(10).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg()
        .on_key_down((e, cx) => {
          if (e.key === "enter") this.answer(primary, cx);
          else if (e.key === "escape") this.answer(cancel, cx);
          else return;
          cx.stop_propagation();
        })
        .child(div().font_semibold().text_size(13).child(d.title))
        .child(div().text_size(12).text_color(t.muted).child(d.detail))
        .child(h_flex().pt(4).gap(8).justify_end().children(d.actions.map((a, i) =>
          this.button(`cf-dialog-${i}`, a.label, t, cx => this.answer(a, cx), a.primary && !a.danger ? "primary" : a.danger ? "danger" : undefined)))));
  }

  render(cx) {
    if (this.kind === "menu") return renderMenu(this, cx);
    this.takePick(cx);
    if (locationKey() !== this.context?.key) this.refresh(cx);
    const space = location().space;
    if (this.ready && space !== this.spaceId) this.switchSpace(space, cx);
    // git-panel integration (added 2026-11-12; backup in ~/herdr-git-panel-dev/backups):
    // the Git panel asks to open a file with shared "code-files.open" = {path, on, nonce, at}.
    const ask = shared("code-files.open");
    if (this.ready && ask?.path && ask.nonce !== this.openNonce && Date.now() - (ask.at ?? 0) < 15000) {
      this.openNonce = ask.nonce;
      cx.spawn(async (cx) => { setShared("code-files.open", null); this.open(ask.path, ask.on ?? null, cx); this.handle.focus(); cx.notify(); });
    }
    const t = theme(), s = this.session(), buf = this.activeBuffer();
    const wide = this.width >= WIDE, noTabs = !s.tabs.length;
    const showTree = wide ? this.treeWide || noTabs : (this.treeNarrow || noTabs);
    const treeOnly = showTree && (!wide || noTabs);
    const dirty = s.tabs.filter(b => b.dirty).length;
    return v_flex().id("code-files").relative().size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .key_context("CodeFiles")
      .on_action("code_files_close_tab", (_e, cx) => { if (!this.confirm) this.requestClose(this.activeBuffer(), cx); cx.stop_propagation(); })
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); } })
      .on_key_down((e, cx) => {
        if (this.confirm || this.creating) return;
        if (e.keystroke === "cmd-w") { this.requestClose(this.activeBuffer(), cx); cx.stop_propagation(); return; }
        if (e.keystroke === "cmd-s" || e.keystroke === "ctrl-s") { this.save(this.activeBuffer(), cx); cx.stop_propagation(); }
        else if (e.keystroke === "cmd-p" || (e.keystroke === "ctrl-p" && window()?.platform !== "macos")) { this.focusFind(cx); cx.stop_propagation(); }
        // Ctrl+E is end-of-line on macOS: there only Cmd+E switches.
        else if (e.keystroke === "cmd-e" || (e.keystroke === "ctrl-e" && window()?.platform !== "macos")) {
          const b = this.activeBuffer();
          if (b?.state) { this.setMode(b, b.mode === "edit" ? "view" : "edit", cx); cx.stop_propagation(); }
        }
      })
      .child(h_flex().h(42).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().id("cf-tree-toggle").w(26).h(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .when(showTree && !noTabs, el => el.bg(t.selected)).hover(st => st.bg(t.hover)).tooltip(showTree ? "Hide files" : "Show files")
          .on_click((_e, cx) => { if (wide) this.treeWide = !this.treeWide; else this.treeNarrow = !this.treeNarrow; cx.notify(); })
          .child(svg("mods/code-files/folder.svg").size(14).text_color(t.muted)))
        .child(div().font_semibold().child("Files"))
        .when(dirty > 0, el => el.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.accent).child(`${dirty} unsaved`)))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? ""))
        .when(showTree && Boolean(this.root) && !this.on, el => el.child(h_flex().flex_none().gap(2)
          .child(this.iconButton("cf-new-file", "file-plus", "New file", t, cx => this.askCreate(this.root, false, cx)))
          .child(this.iconButton("cf-new-folder", "folder-plus", "New folder", t, cx => this.askCreate(this.root, true, cx)))))
        .when(Boolean(buf?.state), el => el.child(this.modeSwitch(t, buf)))
        .when(Boolean(buf?.state) && !buf?.readonly && (buf?.mode === "edit" || buf?.dirty), el => el.child(this.button("cf-save", buf?.saving ? "Saving…" : "Save", t, cx => this.save(buf, cx), buf?.dirty && !buf?.conflict ? "primary" : undefined))))
      .child(h_flex().flex_1().items_start().min_h(0).min_w(0)
        .when(showTree, el => el.child(div().h_full().min_h(0).when(treeOnly, d => d.flex_1()).when(!treeOnly, d => d.w(TREE_WIDTH).flex_none().border_r(1).border_color(t.border)).child(this.tree(t, buf?.path))))
        .when(!treeOnly, el => el.child(this.editorArea(t, s, buf))))
      .child(this.status(t, buf) ?? div())
      .child(this.dialog(t) ?? div())
      .child(this.createDialog(t) ?? div());
  }
}
