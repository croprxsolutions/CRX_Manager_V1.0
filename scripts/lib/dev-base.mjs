// Which branch a feature branch goes back to (Mason, 2026-12-30: agent work starts from `Dev` and returns there).
// The branch's own history answers, not its name: Dev's commits travel with every branch cut from it, which is also
// how CI's "Dev work stays in Dev" step sees them.
export const DEV_BASE = "origin/Dev";

/**
 * True when `head` left Dev at a commit staging does not have, so the branch carries Dev's work.
 * `out(args)` runs git and returns its trimmed output, or "" when git fails. No Dev or staging ref, or any
 * unreadable answer, is false: the caller keeps its staging base, which shows a reviewer more, never less.
 */
export function carriesDev(out, head = "HEAD") {
  const fork = out(["merge-base", `refs/remotes/${DEV_BASE}`, head]);
  if (!/^[0-9a-f]{40}$/i.test(fork)) return false;
  return /^[1-9]\d*$/.test(out(["rev-list", "--count", `refs/remotes/origin/staging..${fork}`]));
}
