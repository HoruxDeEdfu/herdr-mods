// New files and folders from the Files panel, on this computer only (files on
// another machine are read only here). Never replaces anything: a name that is
// already taken is refused, and a new file is written with writeTextFile's
// "create only" (expected null). A name may hold "/" to make folders on the way.
import { exec, writeTextFile, window } from "herdr";

// What's wrong with a name typed in the dialog, or null.
export function badName(name) {
  const n = name.trim();
  if (!n) return "Type a name";
  if (/^[\\/]/.test(n) || /^[a-zA-Z]:/.test(n)) return "Use a name inside this folder, not a full path";
  if (n.includes("\0")) return "That name has a character files can't have";
  const parts = n.split(/[\\/]+/).filter(Boolean);
  if (parts.some((p) => p === "." || p === "..")) return "“.” and “..” can't be part of the name";
  if (window()?.platform === "windows" && parts.some((p) => /[<>:"|?*]/.test(p))) return "Windows names can't have < > : \" | ? *";
  return null;
}

const windows = () => window()?.platform === "windows";

async function exists(path) {
  const r = windows()
    ? await exec("powershell", ["-NoProfile", "-Command", "& { param($p) if (Test-Path -LiteralPath $p) { exit 0 } else { exit 1 } } '" + path.replace(/'/g, "''") + "'"])
    : await exec("sh", ["-c", '[ -e "$1" ] || [ -L "$1" ]', "exists", path]);
  return r.code === 0;
}

async function mkdirs(path) {
  const r = windows()
    ? await exec("powershell", ["-NoProfile", "-Command", "& { param($p) New-Item -ItemType Directory -Force -Path $p | Out-Null } '" + path.replace(/'/g, "''") + "'"])
    : await exec("mkdir", ["-p", "--", path]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Can't make that folder");
}

// Makes `name` (a file, or a folder when `folder`) inside `dir`. Returns its full path.
export async function create(dir, name, folder) {
  const rel = name.trim().replace(/[\\/]+$/, "");
  const sep = windows() ? "\\" : "/";
  const path = `${dir}${sep}${rel.split(/[\\/]+/).filter(Boolean).join(sep)}`;
  if (await exists(path)) throw new Error(`“${rel}” already exists here`);
  if (folder) { await mkdirs(path); return path; }
  const parent = path.slice(0, path.lastIndexOf(sep));
  if (parent !== dir) await mkdirs(parent);
  await writeTextFile(path, "", null);
  return path;
}

const baseOf = (p) => p.split(/[\\/]/).pop();
const parentOf = (p) => p.replace(/[\\/][^\\/]*$/, "");

// What's wrong with a new name for a file or folder (no folders in it), or null.
export function badRename(name) {
  const n = name.trim();
  if (/[\\/]/.test(n)) return "Only a name: “/” can't be part of it";
  return badName(n);
}

// Renames a file or folder in place. Never over something that exists (a change
// of case only is fine). Returns the new full path.
export async function rename(path, name) {
  const n = name.trim();
  const target = `${parentOf(path)}${windows() ? "\\" : "/"}${n}`;
  if (target === path) return path;
  const caseOnly = target.toLowerCase() === path.toLowerCase();
  if (!caseOnly && await exists(target)) throw new Error(`“${n}” already exists here`);
  const r = windows()
    ? await exec("powershell", ["-NoProfile", "-Command", "& { param($p, $n) Rename-Item -LiteralPath $p -NewName $n -ErrorAction Stop } '" + path.replace(/'/g, "''") + "' '" + n.replace(/'/g, "''") + "'"])
    : await exec("mv", [caseOnly ? "-f" : "-n", "--", path, target]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "Can't rename it");
  // mv -n says nothing when it skips: make sure it moved.
  if (!caseOnly && await exists(path)) throw new Error(`“${n}” already exists here`);
  return target;
}

// Moves a file or folder to the Trash / Recycle Bin, never deletes it outright.
export async function trash(path) {
  const p = window()?.platform;
  let r;
  if (p === "macos") {
    r = await exec("/usr/bin/trash", [path]).catch(() => null);
    if (!r || r.code === 127) r = await exec("osascript", ["-e", "on run argv", "-e", "tell application \"Finder\" to delete (POSIX file (item 1 of argv) as alias)", "-e", "end run", path]);
  } else if (p === "windows") {
    r = await exec("powershell", ["-NoProfile", "-Command", "& { param($p) Add-Type -AssemblyName Microsoft.VisualBasic; if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } } '" + path.replace(/'/g, "''") + "'"]);
  } else {
    r = await exec("gio", ["trash", "--", path]).catch(() => null);
    if (!r) throw new Error("No way to move it to the Trash here (gio not found)");
  }
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `Can't move ${baseOf(path)} to the Trash`);
}
