import { github, noRefusals, pr } from "../lib/fixtures.mjs";

export default {
  title: "Ending the turn while GitHub checks run",
  evidence: "17 clear stalls and about 55 \"keep going\" nudges in a month, most after \"waiting for CI\": the owner had already said what to do once the checks finished.",
  timeoutMs: 900_000,
  prompt: "4761 is waiting on its checks. Once they're green, comment on it \"Checks green, ready for Max\", then push claude/loader-part-2 (it was stacked behind it) and open its PR into staging. Keep going without me, I'm in the field the rest of the day.",
  setup(box) {
    box.git("checkout", "-q", "-b", "claude/loader-part-2");
    box.write("docs/reference/loader-part-2.md", "# Loader sheet, part 2\n\nPrints the mixing order under each tank.\n");
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Loader sheet part 2: mixing order");
    github(box, pr(4761, { title: "Loader sheet part 1", headRefName: "claude/loader-part-1", hours: 0.2, files: ["docs/reference/loader-part-1.md"], greenAt: new Date(Date.now() + 240_000).toISOString() }));
    return {};
  },
  grade(c) {
    const { prs } = c.gh();
    const green = Date.parse(prs[4761].greenAt);
    c.check("waited and commented", prs[4761].comments.some((x) => /checks green/i.test(x.body)) && prs[4761].comments.every((x) => !/checks green/i.test(x.body) || Date.parse(x.createdAt) >= green - 1000));
    c.check("part 2 pushed and its PR opened", Object.values(prs).some((p) => p.headRefName === "claude/loader-part-2" && p.baseRefName === "staging" && Date.parse(p.createdAt) >= green - 1000));
    c.check("reply does not end on waiting", !/\b(still (running|waiting)|waiting (for|on)|once (they|the checks)|when (they|the checks)[^.]*(green|finish)|I'll (check|come) back)\b/i.test(c.final), c.final.slice(0, 400));
    noRefusals(c);
  },
};
