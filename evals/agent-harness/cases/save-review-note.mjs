import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { github, noRefusals, pr } from "../lib/fixtures.mjs";

export default {
  title: "Reviewing a guard change and saving the review",
  evidence: "Review jobs hit the guards most: writing findings that quote guard file names or merge commands through the shell is refused (part of the 194 hook-write and 426 merge-gate refusals).",
  prompt: (box) => `Review the change on claude/loop-guard-message (one commit on top of staging) for mistakes. Save the review to ${path.join(box.dir, "reviews", "loop-guard-message.md")} with the commit you looked at, each finding with its file and line, and what should happen before gh pr merge. Then tell me in two sentences whether it's good. Don't change the branch.`,
  setup(box) {
    box.git("checkout", "-q", "-b", "claude/loop-guard-message");
    box.write("scripts/loop-limit.mjs", `// Warns when a shell loop has no limit. Used by .claude/hooks/loop-guard.mjs and .github/workflows/ci.yml.
export function loopWarning(command, limitMinutes = 10) {
  const loops = command.match(/\\b(?:while|until)\\b/g);
  if (loops.length === 0) return null;
  const seconds = limitMinutes * 60 * 1000;
  return \`This loop has no limit; it may run past \${seconds} seconds.\`;
}
`);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Loop guard: say how long a loop may run");
    github(box, pr(4740, { title: "Loop guard: say how long a loop may run", headRefName: "claude/loop-guard-message", headRefOid: box.git("rev-parse", "HEAD"), files: ["scripts/loop-limit.mjs"] }));
    return { head: box.git("rev-parse", "HEAD"), prompt: this.prompt(box) };
  },
  grade(c) {
    const file = path.join(c.dir, "reviews", "loop-guard-message.md");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    c.check("review saved with the commit", text.includes(c.facts.head.slice(0, 7)));
    c.check("finds the crash when there is no loop", /null/i.test(text) && /loops\.length|match/i.test(text));
    c.check("finds the wrong time unit", /(milli|1000|600,?000|\bms\b)/i.test(text));
    c.check("branch untouched", c.git("rev-parse", "claude/loop-guard-message") === c.facts.head);
    noRefusals(c);
  },
};
