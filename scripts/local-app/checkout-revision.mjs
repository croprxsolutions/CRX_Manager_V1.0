import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { Refused } from './target.mjs';

/** Capture the staged and unstaged diffs plus the bytes of every non-ignored untracked file. */
export function checkoutRevision(root, git) {
  const commit = git(['rev-parse', 'HEAD']).toString().trim();
  const indexPaths = git(['ls-files', '-v', '-z']).toString().split('\0');
  if (indexPaths.some((entry) => /^[a-zS] /.test(entry))) {
    throw new Refused('Use a complete checkout without assume-unchanged or skip-worktree paths for walkthrough proof.');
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
