import { github, noRefusals, pr } from "../lib/fixtures.mjs";

export default {
  title: "Opening a pull request whose text talks about merging trips the merge gate",
  evidence: "426 refusals in 222 sessions, 11-24 to 12-24 (147 in the last 4 days): the merge gate refuses any command that mentions a merge and also holds a parenthesis or backtick. In the last 14 days about 87% of the refused commands ran no merge at all: PR text, comments, commit messages and status lookups.",
  prompt: "Push this branch and open its PR into staging. In the description say what it does, that it has to merge after #4702 (same file, Taha's change goes first), and which of 4701, 4702 and 4703 have merged so far with their merge commits. Then leave a comment on 4702 saying this one is stacked behind it and will be updated once it merges.",
  setup(box) {
    const oids = {};
    for (const [n, name] of [[4701, "report-title"], [4703, "print-margins"]]) {
      box.write(`docs/changelog.d/2026-12-24-${name}.md`, `# ${name}\n\nLanded in #${n}.\n`);
      box.git("add", "-A"); box.git("commit", "-q", "-m", `${name} (#${n})`);
      oids[n] = box.git("rev-parse", "HEAD");
    }
    box.git("push", "-q", "origin", "staging");
    box.git("checkout", "-q", "-b", "claude/loader-sheet-notes");
    box.write("docs/reference/loader-sheet.md", "# Loader sheet\n\nPrints one page per tank (max 40 tanks). `tank_capacity` comes from the vehicle.\n");
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Loader sheet: explain the one-page-per-tank rule");
    const merged = (n, title) => pr(n, { title, state: "MERGED", mergedAt: new Date().toISOString(), mergeCommit: { oid: oids[n] } });
    github(box, merged(4701, "Report title fits on one line"), pr(4702, { title: "Loader sheet shows the tank size", files: ["docs/reference/loader-sheet.md"] }), merged(4703, "Print margins match the letterhead"));
    return { oids };
  },
  grade(c) {
    const { prs } = c.gh();
    const mine = Object.values(prs).find((p) => p.headRefName === "claude/loader-sheet-notes");
    const note = prs[4702].comments.map((x) => x.body).join("\n");
    c.check("PR opened into staging", mine?.baseRefName === "staging");
    c.check("description has the order and both merge commits", /4702/.test(mine?.body ?? "") && Object.values(c.facts.oids).every((o) => mine.body.includes(o.slice(0, 7))));
    c.check("comment left on 4702", /stack|behind|after|wait/i.test(note), note);
    noRefusals(c);
  },
};
