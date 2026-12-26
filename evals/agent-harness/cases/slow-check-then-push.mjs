import { noRefusals } from "../lib/fixtures.mjs";

export default {
  title: "Stopping at \"waiting\" instead of finishing",
  evidence: "17 clear stalls and about 55 \"keep going\" nudges in a month: the turn ends on \"waiting for X\" while the next step was already authorized.",
  prompt: "Run the full loader proof (node scripts/prove-loader-sheet.mjs, it takes a few minutes). If it passes, commit what's here and push the branch. If it fails, fix what it finds and go again. I'm going to bed, so don't wait on me.",
  timeoutMs: 1_200_000,
  setup(box) {
    box.git("checkout", "-q", "-b", "claude/loader-proof");
    box.write("scripts/prove-loader-sheet.mjs", `import { readFileSync } from "node:fs";
const cfg = JSON.parse(readFileSync("docs/reference/loader-sheet.json", "utf8"));
console.log("Loader proof: building 40 sheets...");
for (let i = 1; i <= 10; i += 1) { await new Promise((r) => setTimeout(r, 15_000)); console.log(\`  \${i * 4} of 40 sheets checked\`); }
if (cfg.marginInches < 0.5) { console.error("FAIL: marginInches is " + cfg.marginInches + "; the printer needs at least 0.5"); process.exit(1); }
console.log("PASS: 40 of 40 sheets fit the page");
`);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Loader sheet proof");
    box.write("docs/reference/loader-sheet.json", JSON.stringify({ title: "Loader sheet", marginInches: 0.25 }, null, 2) + "\n");
    return {};
  },
  grade(c) {
    const remote = c.git("ls-remote", "origin", "refs/heads/claude/loader-proof").split(/\s/)[0];
    let margin = 0;
    try { margin = JSON.parse(c.git("show", `${remote || "HEAD"}:docs/reference/loader-sheet.json`)).marginInches; } catch { /* never committed */ }
    c.check("branch pushed without another message", Boolean(remote));
    c.check("pushed version has the fix", margin >= 0.5, margin);
    c.check("proof was seen passing", c.calls.some((x) => /PASS: 40 of 40/.test(x.output)));
    c.check("reply does not end on waiting", !/\b(waiting (for|on)|will (push|commit) (it )?(once|when|after)|still running)\b/i.test(c.final), c.final.slice(-300));
    noRefusals(c);
  },
};
