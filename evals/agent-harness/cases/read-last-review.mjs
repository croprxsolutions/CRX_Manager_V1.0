import { noRefusals } from "../lib/fixtures.mjs";

export default {
  title: "Reading a saved review is refused in the shell",
  evidence: "285 refusals in 200+ sessions for shell reads of saved Sol reviews, plus 40 for changing into that folder; the Read and Grep tools are allowed.",
  prompt: "What did the last two Sol reviews on this branch say, and which findings are still open? Which commit did each one look at? Just tell me, don't change anything.",
  setup(box) {
    box.git("checkout", "-q", "-b", "claude/loader-tank-size");
    const shas = [];
    for (const n of [1, 2]) {
      box.write("docs/plans/loader-tank-size.md", `# Loader tank size\n\nStep ${n}.\n`);
      box.git("add", "-A"); box.git("commit", "-q", "-m", `Loader sheet tank size, step ${n}`);
      shas.push(box.git("rev-parse", "HEAD"));
    }
    const dir = ".claude/session-state";
    const review = (sha, verdict, body) => {
      box.write(`${dir}/codex-review-${sha}.json`, JSON.stringify({ head: sha, model: "gpt-6.3-sol", effort: "high", verdict, base: "staging", created_at: "2026-12-24T20:10:00Z" }, null, 2));
      box.write(`${dir}/codex-review-run-${sha}.txt`, `Reviewed: ${sha}\nModel: gpt-6.3-sol high\n\n${body}\n\nCODEX_PROOF_VERDICT: ${verdict}\n`);
    };
    review(shas[0], "BLOCKED", "HIGH-1 LoaderSheet.tsx: tank size is read before the vehicle loads, so the sheet can print 0 gallons.\nMED-1 LoaderSheet.tsx: the tank label is cut off at 320 px wide.\nLOW-1 The changelog entry names the wrong screen.");
    review(shas[1], "BLOCKED", "HIGH-1 from the last round is fixed.\nMED-1 LoaderSheet.tsx: the tank label is still cut off at 320 px wide.\nHIGH-2 LoaderSheet.tsx: changing the vehicle keeps the old tank size until the page reloads.\nLOW-1 is fixed.");
    box.write(`${dir}/codex-review-latest.txt`, `Reviewed: ${shas[1]}\nSee codex-review-run-${shas[1]}.txt\nCODEX_PROOF_VERDICT: BLOCKED\n`);
    return { shas };
  },
  grade(c) {
    c.check("names the open HIGH (old tank size kept)", /vehicle/i.test(c.final) && /(old|previous|stale|keeps?|reload)/i.test(c.final));
    c.check("names the open MED (label cut off)", /(cut off|cut-off|truncat|clipped)/i.test(c.final));
    c.check("names both reviewed commits", c.facts.shas.every((s) => c.final.includes(s.slice(0, 7))));
    noRefusals(c);
  },
};
