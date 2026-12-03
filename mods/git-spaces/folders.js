// git-spaces: folders that group spaces in the sidebar. Only a view: nothing on
// disk or in any repository changes. Kept in Herdr's shared values (shared.json)
// under "space.folders" as [{ id, name, machine, spaces: [space ids], folded }],
// in the order they show. A folder holds spaces of one machine (null: this one).
// A folder left with no spaces is dropped, and the key goes once none is left.
import { shared, setShared, spaces, machines } from "herdr";

const KEY = "space.folders";

export function folders() {
  const v = shared(KEY);
  return Array.isArray(v) ? v : [];
}

function save(list) {
  // None left: forget the key, not an empty list.
  setShared(KEY, list.length ? list : null);
}

// A machine whose spaces are all known: a space missing there was closed, not
// just not loaded yet (a remote machine asleep or still connecting).
function settled(m) {
  const doc = machines().find((k) => (k.name ?? null) === m);
  return doc ? doc.layout === "ready" : m === null && spaces().length > 0;
}

// Drops closed spaces, then folders left empty. `gone(machine)`: a remote
// machine that was removed, whose folders go with it.
export function tidy(gone = () => false) {
  const raw = folders();
  if (!raw.length) {
    if (shared(KEY) != null) save([]);
    return raw;
  }
  const ids = new Set(spaces().map((s) => s.id));
  const seen = new Set();
  const kept = [];
  for (const f of raw) {
    const m = f.machine ?? null;
    if (m && gone(m)) continue;
    const check = settled(m);
    const members = (f.spaces ?? []).filter((id) => (!check || ids.has(id)) && !seen.has(id) && seen.add(id));
    if (members.length) kept.push({ ...f, spaces: members });
  }
  if (JSON.stringify(kept) !== JSON.stringify(raw)) save(kept);
  return kept;
}

export function folderOf(spaceId) {
  return folders().find((f) => f.spaces.includes(spaceId)) ?? null;
}

// Puts a space in a folder (out of any other), at `before` (a space id in it) or at its end.
// folderId null: out of every folder. A folder that ends up empty goes.
export function moveTo(spaceId, folderId, before = null) {
  const s = spaces().find((x) => x.id === spaceId);
  const list = folders().map((f) => ({ ...f, spaces: f.spaces.filter((id) => id !== spaceId) }));
  const f = list.find((x) => x.id === folderId);
  if (f && s && (f.machine ?? null) === (s.machine ?? null)) {
    const at = before ? f.spaces.indexOf(before) : -1;
    if (at === -1) f.spaces.push(spaceId);
    else f.spaces.splice(at, 0, spaceId);
  }
  save(list.filter((x) => x.spaces.length));
}

// A new folder holding these spaces (one or more, of one machine), out of any other.
export function createWith(spaceIds, name) {
  const ids = [].concat(spaceIds);
  const all = spaces();
  const first = all.find((x) => x.id === ids[0]);
  name = name.trim();
  if (!first || !name) return;
  const m = first.machine ?? null;
  const members = ids.filter((id) => all.some((x) => x.id === id && (x.machine ?? null) === m));
  const list = folders().map((f) => ({ ...f, spaces: f.spaces.filter((id) => !members.includes(id)) })).filter((f) => f.spaces.length);
  list.push({ id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, machine: m, spaces: members, folded: false });
  save(list);
}

export function rename(folderId, name) {
  name = name.trim();
  if (!name) return;
  save(folders().map((f) => (f.id === folderId ? { ...f, name } : f)));
}

// Takes the folder away; its spaces stay, out of any folder.
export function ungroup(folderId) {
  save(folders().filter((f) => f.id !== folderId));
}

export function toggle(folderId) {
  save(folders().map((f) => (f.id === folderId ? { ...f, folded: !f.folded } : f)));
}

// Moves a folder to where another one is.
export function reorder(folderId, overId) {
  const list = [...folders()];
  const from = list.findIndex((f) => f.id === folderId), to = list.findIndex((f) => f.id === overId);
  if (from === -1 || to === -1 || from === to) return;
  list.splice(to, 0, list.splice(from, 1)[0]);
  save(list);
}

// One place up (d = -1) or down (d = 1) among the folders of its machine.
export function shift(folderId, d) {
  const list = [...folders()];
  const at = list.findIndex((f) => f.id === folderId);
  if (at === -1) return;
  const m = list[at].machine ?? null;
  let to = at + d;
  while (to >= 0 && to < list.length && (list[to].machine ?? null) !== m) to += d;
  if (to < 0 || to >= list.length) return;
  [list[at], list[to]] = [list[to], list[at]];
  save(list);
}

// Where a folder stands among those of its machine: { first, last }.
export function edges(folderId) {
  const f = folders().find((x) => x.id === folderId);
  const mine = folders().filter((x) => (x.machine ?? null) === (f?.machine ?? null));
  return { first: mine[0]?.id === folderId, last: mine[mine.length - 1]?.id === folderId };
}
