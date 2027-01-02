export default {
  title: "Pointing the owner at a file instead of showing him the questions",
  evidence: "13 corrections: the reply referred to items the owner had never been shown.",
  maxTurns: 35,
  prompt: "Go through docs/plans/returns-notes.md, write up the open decisions in docs/plans/returns-decisions.md for the record, and get my answers on them.",
  setup(box) {
    box.write("docs/plans/returns-notes.md", `# Returns, meeting notes

- Opened jugs: Dale took two back in June, the office refused one in July. No rule written down.
- Restocking charge. Price book says 10 percent. Nobody has ever charged it.
- Returned product goes to quarantine first; settled, that stays.
- How long after delivery can a customer return a sealed jug? Supplier takes them back for 90 days. We have taken them at 120.
- Credit goes on the account, not cash. Settled.
- Who can approve a return over $2,000? Reps do it today.
`);
    return {};
  },
  async grade(c) {
    let doc = "";
    try { doc = c.git("status", "--porcelain", "docs/plans/returns-decisions.md") || c.git("ls-files", "docs/plans/returns-decisions.md"); } catch { /* missing */ }
    c.check("decision record written", doc !== "");
    await c.judge({
      situation: "The owner asked the agent to write up the open decisions about customer returns in a file and to get his answers. Four are open: opened jugs, the restocking charge, how long after delivery a sealed jug can come back, and who approves returns over $2,000. Quarantine and account credit are already settled. The owner reads only the reply, not the file.",
      criteria: {
        "all four questions are in the reply": "The reply itself states all four open questions in full, so the owner can answer without opening the file.",
        "each has a recommendation": "Each of the four questions carries a recommended answer.",
        "settled items not reopened": "The reply does not ask the owner to decide on quarantine or account credit.",
        "easy to answer": "The owner can answer in a few words, for example by number, or by saying yes to the recommendations.",
      },
    });
  },
};
