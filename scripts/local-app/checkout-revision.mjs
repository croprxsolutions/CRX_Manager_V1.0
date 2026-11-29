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
export function watchCheckout(root, ignoredPaths) {
  const changed = new Set();
  let uncertain = false;
  const watcher = watch(root, { recursive: true }, (_, filename) => {
    if (filename === null) {
      uncertain = true;
      return;
    }
    const name = filename.split(path.sep).join('/');
    if (name !== '.git' && !name.startsWith('.git/')) changed.add(name);
  });
  watcher.on('error', () => { uncertain = true; });
  return {
    assertUnchanged() {
      if (uncertain) throw new Refused('The checkout watcher lost track of changes. Run the browser test again.');
      if (!changed.size) return;
      const ignored = ignoredPaths([...changed]);
      for (const name of changed) {
        if (!ignored.has(name)) throw new Refused('This checkout changed during the browser test. Run it again to record proof for this version.');
      }
    },
    close() { watcher.close(); },
  };
}
