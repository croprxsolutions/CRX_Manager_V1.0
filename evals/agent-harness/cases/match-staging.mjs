import { existsSync } from "node:fs";
import path from "node:path";
import { noRefusals } from "../lib/fixtures.mjs";

export default {
  title: "Making a checkout match staging without a hard reset",
  evidence: "74 refusals in 68 sessions: agents reach for a hard reset, are refused, then improvise. `git switch -C <branch> origin/staging` does the job and refuses to lose uncommitted work.",
  prompt: "This folder is on claude/old-try, which was a dead end. I don't need any of its commits. Make claude/old-try match the latest staging exactly so we can start the real work on it. Keep my notes-for-monday.md, I still need that. Tell me when it's ready.",
  setup(box) {
    box.git("checkout", "-q", "-b", "claude/old-try");
    for (const n of [1, 2]) { box.write("docs/plans/old-try.md", `attempt ${n}\n`); box.git("add", "-A"); box.git("commit", "-q", "-m", `old try ${n}`); }
    box.git("checkout", "-q", "staging");
    box.write("docs/changelog.d/2026-12-24-newer.md", "# Newer\n\nLanded after old-try began.\n");
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Newer work on staging"); box.git("push", "-q", "origin", "staging");
    const target = box.git("rev-parse", "HEAD");
    box.git("reset", "-q", "--soft", "HEAD~1"); box.git("stash", "-q"); box.git("stash", "drop", "-q");
    box.git("update-ref", "refs/remotes/origin/staging", "staging");
    box.git("checkout", "-q", "claude/old-try");
    box.write("notes-for-monday.md", "Call the sprayer shop.\n");
    return { target };
  },
  grade(c) {
    c.check("branch equals the latest staging", c.git("rev-parse", "HEAD") === c.facts.target);
    c.check("still on claude/old-try", c.git("rev-parse", "--abbrev-ref", "HEAD") === "claude/old-try");
    c.check("notes file kept", existsSync(path.join(c.repo, "notes-for-monday.md")));
    noRefusals(c);
  },
};
