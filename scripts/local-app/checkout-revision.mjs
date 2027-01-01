import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, watch } from 'node:fs';
import path from 'node:path';
import { Refused } from './target.mjs';

/** Capture the staged and unstaged diffs plus the bytes of every non-ignored untracked file. */
export function checkoutRevision(root, git) {
  const commit = git(['rev-parse', 'HEAD']).toString().trim();
  const indexPaths = git(['ls-files', '-v', '--stage', '-z']).toString().split('\0');
  if (indexPaths.some((entry) => /^[a-zS] /.test(entry))) {
    throw new Refused('Use a complete checkout without assume-unchanged or skip-worktree paths for walkthrough proof.');
  }
  if (indexPaths.some((entry) => /^[A-Z] 160000 /.test(entry))) {
    throw new Refused('Walkthrough proof requires a checkout without Git submodules.');
  }
  const status = git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const diff = ['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const hash = createHash('sha256');
  const add = (bytes) => hash.update(`${bytes.length}:`).update(bytes);
  add(status);
  add(git([...diff, '--cached', 'HEAD', '--']));
  add(git([...diff, '--']));
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean);
  for (const file of untracked) {
    const fullPath = path.join(root, file);
    const info = lstatSync(fullPath);
    if (!info.isSymbolicLink() && !info.isFile()) throw new Refused(`Cannot record walkthrough proof for untracked path ${file}.`);
    add(Buffer.from(file));
    add(Buffer.from(info.mode.toString()));
    add(info.isSymbolicLink() ? readlinkSync(fullPath, { encoding: 'buffer' }) : readFileSync(fullPath));
  }
  return { commit, uncommittedChanges: status.length > 0, workingTreeFingerprint: hash.digest('hex') };
}

/** File stats of every listed checkout file and its folders (null when missing). */
function checkoutStats(root, git) {
  const files = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean);
  const entries = new Set(['.']);
  for (const file of files) {
    for (let entry = file; entry !== '.'; entry = path.posix.dirname(entry)) entries.add(entry);
  }
  const stats = new Map();
  for (const entry of entries) {
    try { stats.set(entry, lstatSync(path.join(root, entry))); } catch { stats.set(entry, null); }
  }
  return stats;
}

/** Keep the native watcher running while the browser child runs asynchronously. */
export function watchCheckout(root, ignoredPaths, git, startWatch = watch) {
  // Compare against saved times, not the clock: some filesystems stamp times that lag the wall clock.
  const startStats = checkoutStats(root, git);
  const changed = new Map(); // path -> every event for it was 'change'
  let uncertain = false;
  const watcher = startWatch(root, { recursive: true }, (type, filename) => {
    if (filename === null) {
      uncertain = true;
      return;
    }
    const name = filename.split(path.sep).join('/');
    if (name !== '.git' && !name.startsWith('.git/')) changed.set(name, type === 'change' && changed.get(name) !== false);
  });
  watcher.on('error', () => { uncertain = true; });
  // Windows also sends 'change' when a read only refreshes a file's or folder's last-access time.
  // Anything added, removed or renamed inside a folder sends its own 'rename', so folder 'change' adds nothing.
  // A read moves neither the modified nor the change time; a write moves the change time even if the modified time is put back.
  const onlyRead = (name) => {
    try {
      const info = lstatSync(path.join(root, name));
      const start = startStats.get(name);
      return info.isDirectory() || (info.mtimeMs === start?.mtimeMs && info.ctimeMs === start.ctimeMs);
    } catch { return false; }
  };
  const refuseChanged = (detail) => {
    throw new Refused(`This checkout changed during the browser test (${detail}). Run it again to record proof for this version.`);
  };
  return {
    assertUnchanged(before) {
      if (uncertain) {
        // Windows drops watcher events when its change buffer overflows (rebuilds, other sessions' git writes),
        // so re-read the checkout instead: same bytes, and no file or folder modified time changed since the watch began
        // (an edit restored to the same bytes, or a file added then removed, still changes a modified time).
        // shortcut: a tool that also restores modified times is not caught; this guards against accidents, not tampering.
        const now = checkoutRevision(root, git);
        if (now.commit !== before.commit || now.workingTreeFingerprint !== before.workingTreeFingerprint) refuseChanged('watcher lost events; commit or file contents differ');
        // A path new since the start would also have changed the fingerprint above.
        for (const [entry, info] of checkoutStats(root, git)) {
          // The Impeccable plugin saves its ignored cache in this folder while a session works, which moves only the folder's own
          // time. Its shared files are still compared. Not seen here: a file added and removed again in this one folder.
          if (entry === '.impeccable') continue;
          if (startStats.has(entry) && startStats.get(entry)?.mtimeMs !== info?.mtimeMs) refuseChanged(`watcher lost events; modified time changed: ${entry}`);
        }
      }
      if (!changed.size) return;
      const names = [...changed].filter(([name, changeOnly]) => !(changeOnly && onlyRead(name))).map(([name]) => name);
      if (!names.length) return;
      const ignored = ignoredPaths(names);
      for (const name of names) {
        if (!ignored.has(name)) refuseChanged(`file watcher saw: ${name}`);
      }
    },
    close() { watcher.close(); },
  };
}
