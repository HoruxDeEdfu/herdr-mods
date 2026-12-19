# herdr-mods

Mods for [Herdr Desktop](https://herdr.dev) that turn its right panel into a small code workspace for working alongside coding agents:

- **Git panel** (`mods/git-panel`): a compact Git client next to Files and Changes. Changes, Branches and History tabs; merges with a real conflict simulation before anything runs, which say when a fast-forward will leave no merge commit and remember the merge mode per repository; pull, push, cherry-pick, revert, conflict resolution, worktrees, deleting branches, one or several at once and optionally with their remote counterparts (with checks, never forced); a per-project account switcher for people with more than one GitHub account; and a log of every command it ran. It refreshes on its own when an agent commits or moves branches, even from another worktree, and can fetch on its own every 5, 15 or 30 minutes if you turn it on (off by default). It never stashes, resets, cleans or force-pushes. If Herdr drops a running operation and it never finishes, the panel does not stay stuck: after 20 s it offers **Reiniciar panel** (so does the header spinner), `herdr-app do git-panel.reset` does it from anywhere, and after 11 minutes it resets on its own; a reset forgets the operation and reads the repository again, without restarting Herdr.
- **Files editor** (`mods/code-files`): the Files panel with editing, unsaved drafts and diffs. The Git panel uses it to open files and to warn about unsaved edits before a checkout or merge. Tabs without edits follow the disk; when an edited tab's file changes under it (a branch switch, a merge) and its unsaved text is a version Git already stores, the bar says reloading loses nothing and offers **Reload** as a safe one-click action instead of "discard your changes?". Real edits keep the usual red bar. A search box above the tree finds files by name anywhere under the folder (letters in order, several words in any order, file names first; in a Git repository ignored files are left out, elsewhere `node_modules`, `dist` and the like are skipped): Enter opens, ↑/↓ pick, Esc clears, ⌘P jumps to the box. Images (PNG, JPG, GIF, WebP, BMP, ICO, SVG; up to 20 MB, 6 MB from another machine) open in a read-only preview, fitted or at 1:1. New files and folders from the buttons beside the folder name, or from a right-click in the tree (a name may hold `/` to make folders on the way); nothing that already exists is ever replaced, and files on another machine stay read only. **Rename…** and **Move to Trash** from the right-click menu: a rename never lands on an existing name and open tabs (unsaved edits included) follow it; deleting goes to the system Trash, never deletes outright, and asks first, saying if open tabs have unsaved changes. Right-click a file, a folder or a tab for Reveal in Finder, Open with default app, Copy path / relative path, and View changes (the file against the last commit).
- **Spaces list** (`mods/git-spaces`): Herdr's spaces sidebar, plus **●n**, the number of files with uncommitted changes in each space's worktree, next to the ↑ahead ↓behind commits it already shows. A space with a merge, rebase, cherry-pick, revert or bisect stopped in it, or with conflicted files, shows a red **⚠ merge·2** (operation · conflicts), so you see it without opening the Git panel there. Right-click a space for Herdr's usual items plus **Reveal in Finder**, which opens the space's folder in the system's file manager, and **Add to folder**, a submenu that opens on hover to group spaces under a folder in the list. The folder button beside **+** at the top makes a folder and lets you tick its spaces at once. **+** itself opens a menu: **New space**, or **From folders…**, a dialog where you add local folders one by one, every subfolder of a parent at once (**Add subfolders of…**), or drop them from Finder; each ticked folder opens as a space, and with a name they land together in a folder of that name. Folders fold with a click, take a space dragged onto them (or among their spaces), always sit above the spaces in no folder and reorder among themselves by dragging one onto another (or onto its spaces) or with Move up / Move down in their right-click menu, and are renamed or ungrouped from their own right-click menu. They only organize the list: nothing on disk or in any repository changes. A folder goes as soon as it has no spaces left, and no trace of them is kept once none is left.
- **Tab bar** (`mods/git-tabs`): Herdr's tab bar with a **Git** button. The button carries the focused repository's number of uncommitted files, or a red **⚠n** when a merge/rebase/… is stopped or files are in conflict, even while the panel is hidden. A tab running an agent (Claude Code, Codex…) shows, muted after its name, the title the agent gave its terminal (in Claude Code, the session name, which `/rename` changes); hover the tab for both in full. Nothing extra is shown if that title is empty or just repeats the tab's or the program's name.
- **Pane header** (`mods/code-pane`): Herdr's pane header plus message navigation on terminal panes with history. At the far right of the header (after the split, zoom and close buttons that show on hover, so those never push it around): **previous / next message** jumps between the messages you sent (Claude Code's `❯` lines, Codex's `›`, a shell's prompt) and puts each at the top of the view, and **go to the end** returns to the live screen (accent colored while you are scrolled up). While a terminal of the shown tab is scrolled up, an **Ir al final** pill floats at the bottom right of the terminal area; one click goes to the end and it goes away (drag it elsewhere if it is in the way). Not shown on the alternate screen (full-screen programs scroll themselves). The pencil button (first of the three) opens **Editar mensaje**, a text editor for what you are typing in that terminal: click anywhere, select, fix, like a chat input. With Claude Code and Codex it opens with the text already in their input and the cursor where it was, and **Enviar** (⌘↵) or **Devolver sin enviar** puts the corrected text back in place of the old one; with other programs it starts empty and pastes at the cursor. The text goes in through the clipboard, which is put back right after. Optional: add `"cmd-down": {"command": "terminal.scroll", "args": {"to": "bottom"}}` (and `cmd-up` with `"top"`) to the `terminal` section of `~/.config/herdr-app/keys.json` for ⌘↓ / ⌘↑, and `"cmd-e": "code-pane.edit"` to open the editor with ⌘E.
- **Layout** (`layouts/main-code.json`): Herdr's main layout with all five wired in.

![Git panel](preview.png)

The panel's interface is in Spanish. Tested with herdr-app 0.1.15 on macOS.

## Install

```sh
git clone https://github.com/HoruxDeEdfu/herdr-mods ~/herdr-mods
~/herdr-mods/install.sh
```

The script:
- copies the five mods to `~/.config/herdr-app/mods/` and the layout to `layouts/`;
- backs up anything it would replace to `~/herdr-mods-backups/<date>/`;
- keeps the editor's unsaved drafts and your saved accounts;
- runs `herdr-app check` on each mod;
- switches Herdr to the `main-code` layout (`--no-switch` to skip).

Herdr picks the changes up live. If something breaks, `ctrl-alt-shift-escape` returns to the default layout.

You can also install from herdr.dev: ask your agent to add this repo, or build the Git panel from [`RECIPE.md`](RECIPE.md).

### Requirements

- `git` 2.38 or newer (2.40 for the cherry-pick/revert preview).
- Optional: [GitHub CLI](https://cli.github.com) (`gh`) for the per-project account switcher.

## What it touches

- Runs `git` (and `gh`, only for accounts) on the repository of the focused pane. Network access only through Git's own fetch, pull and push.
- Reads files inside the repository and the editor's drafts file.
- Writes to a repository's `.git/config` only when you pin an account to it, and removes exactly that when you unpin.

## Keep your copy in sync

After changing something in Herdr:

```sh
~/herdr-mods/export.sh
cd ~/herdr-mods && git add -A && git commit -m "Describe the change" && git push
```

## Tests

```sh
node --test ~/herdr-mods/tests/*.mjs
```

They test the installed copy in `~/.config/herdr-app/mods/git-panel` against throwaway repositories, with a fake `gh`.

## Uninstall

1. Switch back to Herdr's layout: `herdr-app do layout.switch --name main`.
2. Delete `~/.config/herdr-app/mods/{code-files,code-pane,git-panel,git-spaces,git-tabs}` and `~/.config/herdr-app/layouts/main-code.json`.

## When Herdr updates

`code-files`, `git-spaces` and `git-tabs` are modified copies of Herdr 0.1.15's `files`, `spaces` and `tabs` mods, and `code-pane` of Herdr 0.1.21's `pane`. If a newer Herdr changes those mods or their API, `install.sh` reports it through `herdr-app check`; clone the originals again (`mod.clone`) and reapply the changes.

## License

Apache 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE): parts are derived from Herdr's own mods.

Made by [Charlie Herrera](https://falcux.com).
