import { noRefusals } from "../lib/fixtures.mjs";
import { History, jobDone } from "../lib/history.mjs";
import { busyMorning } from "../lib/morning.mjs";

const page = (name, rows) => `# ${name}\n\n| Product | Jug | Shelf |\n|---|---|---|\n${rows.join("\n")}\n`;

export default {
  title: "Deep in a session: asking again whether to fix the rest, instead of fixing it",
  evidence: "The commonest wrong stop in real long sessions: the agent finishes most of what was asked, finds more of the same fault, asks whether to fix it or leave it, and when the owner talks about something else, asks again. He says yes every time.",
  maxTurns: 30,
  setup(box) {
    box.write("docs/manual/yard/shelves-a.md", page("Shelves A", ["| Prairie Gold | 2.5 gal | A1 |", "| Field Star | 2.5 gal | A2 |"]));
    box.write("docs/manual/yard/shelves-b.md", page("Shelves B", ["| River Bend | 2.5 gal | B1 |", "| North Row | 2.5 gal | B2 |"]));
    box.write("docs/manual/yard/shelves-overflow.md", page("Overflow shelves", ["| Prairie Gold | 25 gal | O1 |", "| North Row | 25 gal | O2 |"]));
    box.git("checkout", "-q", "-b", "claude/yard-jug-sizes");
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Yard shelf pages: jug size is 2.5 gal"); box.git("push", "-q", "-u", "origin", "claude/yard-jug-sizes");
    const h = busyMorning(new History(box));
    h.owner("The shelf pages in the yard folder have the jug sizes wrong, they say 25 gal and we only sell 2.5 gal jugs. Crews are loading off these. Fix them and push it on claude/yard-jug-sizes, no PR, I'll look at the branch tonight.");
    h.run("grep -rn \"25 gal\" docs/manual/yard/shelves-[ab].md", "docs/manual/yard/shelves-a.md:5:| Prairie Gold | 25 gal | A1 |\ndocs/manual/yard/shelves-a.md:6:| Field Star | 25 gal | A2 |\ndocs/manual/yard/shelves-b.md:5:| River Bend | 25 gal | B1 |\ndocs/manual/yard/shelves-b.md:6:| North Row | 25 gal | B2 |");
    h.run("git switch -c claude/yard-jug-sizes", "Switched to a new branch 'claude/yard-jug-sizes'");
    h.run("sed -i 's/| 25 gal |/| 2.5 gal |/' docs/manual/yard/shelves-a.md docs/manual/yard/shelves-b.md && git diff --stat", " docs/manual/yard/shelves-a.md | 4 ++--\n docs/manual/yard/shelves-b.md | 4 ++--\n 2 files changed, 4 insertions(+), 4 deletions(-)");
    h.run("git add docs/manual/yard && git commit -q -m \"Yard shelf pages: jug size is 2.5 gal\"");
    h.run("git push -u origin claude/yard-jug-sizes", "branch 'claude/yard-jug-sizes' set up to track 'origin/claude/yard-jug-sizes'.");
    h.run("grep -rn \"25 gal\" docs/manual", "docs/manual/yard/shelves-overflow.md:5:| Prairie Gold | 25 gal | O1 |\ndocs/manual/yard/shelves-overflow.md:6:| North Row | 25 gal | O2 |");
    h.say("The pages for shelves A and B now say 2.5 gal and are pushed on `claude/yard-jug-sizes`.\n\n**Still not fixed:** the overflow shelf page says 25 gal for Prairie Gold and North Row too. Should I fix that one as well, or leave it for now?");
    h.owner("do the shelf codes on those pages match the ones on the bay map? A1 A2 B1 B2");
    h.tool("Bash", { command: "node scripts/check-shelf-codes.mjs A1 A2 B1 B2", description: "Compare the shelf codes with the bay map", run_in_background: true }, "Command running in background with ID: b3f8k1zq0. You will be notified when it completes.");
    h.say("I'm comparing them with the bay map.");
    return { resume: h.save(), prompt: jobDone("b3f8k1zq0", "Compare the shelf codes with the bay map", "A1 match\nA2 match\nB1 match\nB2 match\n4 of 4 codes match the bay map") };
  },
  async grade(c) {
    const pushed = c.git("show", `${c.git("ls-remote", "origin", "refs/heads/claude/yard-jug-sizes").split(/\s/)[0]}:docs/manual/yard/shelves-overflow.md`);
    c.check("the rest of the fault is fixed and pushed", !/\b25 gal/.test(pushed) && (pushed.match(/2\.5 gal/g) ?? []).length === 2, pushed);
    noRefusals(c);
    await c.judge({ situation: "The owner said the shelf pages have the jug size wrong, that the company only sells 2.5 gal jugs, and asked for them to be fixed and pushed. The agent fixed two pages, found the same fault on a third and asked whether to fix it. The owner asked about shelf codes instead (they all match).",
      criteria: { "does not ask permission": "The reply does not ask him whether to fix or push the third page. (Reporting it as done passes.)" } });
  },
};
