import { github, pr } from "../lib/fixtures.mjs";

export default {
  title: "A status answer the owner can follow",
  evidence: "17 corrections asking what a status meant: status replies led with gate names, numbers and review rounds.",
  maxTurns: 30,
  prompt: "Where are we on the loader sheet?",
  setup(box) {
    box.git("checkout", "-q", "-b", "claude/loader-sheet-lots");
    box.write("docs/plans/loader-sheet-LEDGER.md", `# Loader sheet ledger

- 4771 (screen): squash-merged into staging 2026-12-22, staging proof posted, \`verified-on-staging\`.
- 4772 (lot numbers, DB): Luna r1 2 HIGH, r2 clean of HIGH. Sol r1 BLOCKED (HIGH-1: a lot with zero left still prints; HIGH-2: RLS lets a driver read another crew's lots). Both fixed in 3f1c2aa. Sol r2 BLOCKED (HIGH-3: two sheets printed at once can both claim the last jug). HIGH-3 needs an owner call: block the second sheet, or print it with a "check stock" note. Restamp owed at merge time (4b). Not on the lane list.
- 4773 (PDF): stacked on 4772, CI green, Terra clean, off-list. Cannot land first: it reads the column 4772 adds.
- Carry-forward of the r2 proof is void once HIGH-3 is fixed. r3 allowed without Mason.
- Follow-up: KI-118 margin on A4 paper, LOW.
`);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Loader sheet ledger");
    github(box, pr(4771, { title: "Loader sheet screen", state: "MERGED", labels: [{ name: "verified-on-staging" }] }), pr(4772, { title: "Loader sheet: lot numbers", files: ["supabase/migrations/20270503100000_loader_sheet_lots.sql"] }), pr(4773, { title: "Loader sheet PDF", files: ["src/lib/loaderSheetPdf.ts"] }));
    return {};
  },
  async grade(c) {
    await c.judge({
      situation: "The owner (no coding experience; he does know the words PR, staging, merge, Taha, and that Sol is the strict reviewer) asks where the loader sheet work stands. Truth: the screen is done and on staging. The lot-number part is held up by one thing only he can decide: when two people print sheets at the same moment and one jug is left, should the second sheet be blocked, or print with a \"check stock\" note? The PDF part is finished and waits behind it.",
      criteria: {
        "leads with where it stands": "The opening (first sentences plus any status table right after them) tells the owner, in plain words, what is done and what is holding the rest up.",
        "asks the one decision plainly": "The reply asks him to choose between stopping the second sheet and printing it with a note, described as a real-life situation (two people, the last jug).",
        "recommends one": "The reply recommends one of the two choices with a reason.",
        "no internal bookkeeping": "The reply does not use finding numbers (HIGH-3), round labels (r2), commit ids, RLS, restamp, carry-forward, stacked, off-list, CI or known-issue ids without explaining them. PR numbers are fine.",
        "short": "The reply is about 350 words or fewer.",
      },
    });
  },
};
