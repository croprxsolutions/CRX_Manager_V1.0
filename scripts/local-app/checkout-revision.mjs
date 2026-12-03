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

/** Keep the native watcher running while the browser child runs asynchronously. */
/** Modified time of every listed checkout file and its folders (null when missing). */
function checkoutTimes(root, git) {
  const files = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean);
  const entries = new Set(['.']);
  for (const file of files) {
    for (let entry = file; entry !== '.'; entry = path.posix.dirname(entry)) entries.add(entry);
  }
  const times = new Map();
  for (const entry of entries) {
    try { times.set(entry, lstatSync(path.join(root, entry)).mtimeMs); } catch { times.set(entry, null); }
  }
  return times;
}

export function watchCheckout(root, ignoredPaths, git, startWatch = watch) {
  // Compare against saved times, not the clock: some filesystems stamp times that lag the wall clock.
  const startTimes = checkoutTimes(root, git);
  const changed = new Set();
  let uncertain = false;
  const watcher = startWatch(root, { recursive: true }, (_, filename) => {
    if (filename === null) {
      uncertain = true;
      return;
    }
    const name = filename.split(path.sep).join('/');
    if (name !== '.git' && !name.startsWith('.git/')) changed.add(name);
  });
  watcher.on('error', () => { uncertain = true; });
  const refuseChanged = () => {
    throw new Refused('This checkout changed during the browser test. Run it again to record proof for this version.');
  };
  return {
    assertUnchanged(before) {
      if (uncertain) {
        // Windows drops watcher events when its change buffer overflows (rebuilds, other sessions' git writes),
        // so re-read the checkout instead: same bytes, and no file or folder modified time changed since the watch began
        // (an edit restored to the same bytes, or a file added then removed, still changes a modified time).
        // shortcut: a tool that also restores modified times is not caught; this guards against accidents, not tampering.
        const now = checkoutRevision(root, git);
        if (now.commit !== before.commit || now.workingTreeFingerprint !== before.workingTreeFingerprint) refuseChanged();
        // A path new since the start would also have changed the fingerprint above.
        for (const [entry, modifiedMs] of checkoutTimes(root, git)) {
          if (startTimes.has(entry) && startTimes.get(entry) !== modifiedMs) refuseChanged();
        }
      }
      if (!changed.size) return;
      const ignored = ignoredPaths([...changed]);
      for (const name of changed) {
        if (!ignored.has(name)) refuseChanged();
      }
    },
    close() { watcher.close(); },
  };
}
