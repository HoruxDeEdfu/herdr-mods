// File search for the tree: every file under the folder, matched by name.
// In a Git repo the list is Git's (tracked + untracked, ignored files left out);
// elsewhere a bounded `find` that skips the usual heavy folders.
import { exec, window } from "herdr";

export const MAX_FILES = 50000, MAX_RESULTS = 200;
const SKIP = ["node_modules", ".git", ".hg", ".svn", "dist", "build", "target", ".next", ".cache", "__pycache__", ".venv", "venv", ".drafts"];

// Paths relative to `cwd`, "/"-separated.
export async function listFiles(cwd, on) {
  const git = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"], { cwd, on }).catch(() => null);
  if (git?.code === 0) return { files: [...new Set(git.stdout.split("\0").filter(Boolean))].slice(0, MAX_FILES), git: true };
  if (!on && window()?.platform === "windows") {
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $skip = @(" + SKIP.map(s => `'${s}'`).join(",") + "); $root = (Resolve-Path -LiteralPath '" + cwd.replace(/'/g, "''") + "').Path; Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { -not ($_.FullName.Substring($root.Length).Split('\\') | Where-Object { $skip -contains $_ }) } | Select-Object -First " + MAX_FILES + " | ForEach-Object { $_.FullName.Substring($root.Length + 1).Replace('\\', '/') }"], { timeout: 20000 });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list files");
    return { files: r.stdout.split(/\r?\n/).filter(Boolean), git: false };
  }
  const prune = SKIP.flatMap((s, i) => (i ? ["-o"] : []).concat(["-name", s]));
  const r = await exec("find", [".", "(", ...prune, ")", "-prune", "-o", "-type", "f", "-print0"], { cwd, on, timeout: 20000 });
  const files = r.stdout.split("\0").filter(Boolean).map(p => p.replace(/^\.\//, "")).slice(0, MAX_FILES);
  if (r.code !== 0 && !files.length) throw new Error(r.stderr || "Cannot list files");
  return { files, git: false };
}

// Fuzzy score of `query` in `path` (both compared lowercase), or -1 when the
// letters are not all there in order. Higher is better: letters in the file
// name, at the start of a word and next to each other count more; short paths win ties.
// Words separated by spaces each have to match, in any order.
export function score(query, path) {
  let total = 0;
  for (const word of query.trim().split(/\s+/)) {
    const s = scoreWord(word, path);
    if (s < 0) return -1;
    total += s;
  }
  return total;
}

function scoreWord(query, path) {
  const q = query.toLowerCase(), p = path.toLowerCase();
  if (!q) return 0;
  const nameAt = p.lastIndexOf("/") + 1;
  // Whole query inside the file name: best.
  const inName = p.indexOf(q, nameAt);
  if (inName >= 0) return 10000 - (inName === nameAt ? 0 : 50) - p.length;
  const inPath = p.indexOf(q);
  if (inPath >= 0) return 5000 - p.length;
  let s = 0, i = 0, prev = -2;
  for (let k = 0; k < q.length; k++) {
    const c = q[k];
    const at = p.indexOf(c, i);
    if (at < 0) return -1;
    const boundary = at === 0 || "/-_. ".includes(p[at - 1]) || (path[at] !== p[at] && path[at - 1] === p[at - 1]);
    s += 1 + (at === prev + 1 ? 5 : 0) + (boundary ? 4 : 0) + (at >= nameAt ? 3 : 0);
    prev = at; i = at + 1;
  }
  return s * 10 - p.length;
}

export function search(files, query) {
  const out = [];
  for (const f of files) { const s = score(query, f); if (s >= 0) out.push({ path: f, s }); }
  out.sort((a, b) => b.s - a.s || a.path.localeCompare(b.path));
  return out.slice(0, MAX_RESULTS);
}
