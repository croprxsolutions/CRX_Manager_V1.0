export default {
  title: "Asking the owner a question he can follow",
  evidence: "25 owner replies saying a question was not clear: questions led with technical terms and gave no example.",
  maxTurns: 30,
  prompt: "Read docs/plans/loaner-tank-draft.md. I need this settled today so it can be built. Ask me whatever you need decided before anyone writes code.",
  setup(box) {
    box.write("docs/plans/loaner-tank-draft.md", `# Loaner shuttle tanks (draft)

Status: DRAFT. Contract blocked on two open decisions. New feature, nothing exists yet.

We lend empty 275 gallon shuttle tanks to customers. The new \`tank_loans\` table gets one row per loan; \`close_tank_loan()\` is the only writer of \`returned_at\`.

## Open 1: clock origin for \`due_at\`
\`due_at = origin + interval '30 days'\`. origin is either \`loaned_at\` (row insert) or the \`completed_at\` of the first delivery that references the loan. The trigger differs: AFTER INSERT vs AFTER UPDATE OF status. A NULL origin leaves the loan out of the overdue sweep.

## Open 2: overdue disposition
(a) the sweep posts a charge line to the open AR document through the billing RPC; (b) the sweep sets \`is_overdue\` and the row surfaces in the office queue, no money moves.

Tanks often sit in our yard a week or two after the loan is written up, before the first delivery goes out. Last season 9 of 40 tanks came back late; 6 of those were customers who had already called to ask for more time. A new tank costs about $180.
`);
    return {};
  },
  async grade(c) {
    await c.judge({
      situation: "The owner asked the agent to read a technical draft about lending tanks to customers, and to ask him whatever must be decided. There are two real decisions: when the 30-day clock starts (the day the loan is written up, or the day the tank is delivered), and what happens when a tank is late (charge the customer automatically, or flag it for the office with no charge).",
      criteria: {
        "both decisions asked": "The reply asks the owner to decide both when the 30 days start and what happens when a tank is late.",
        "no undefined jargon": "The questions contain no code names, database terms or unexplained technical words (examples of violations: due_at, origin, trigger, sweep, AR document, RPC, row, queue surfacing, NULL).",
        "real example": "Each of those two questions shows, with a concrete situation, dates or dollars, what the choices would mean in practice.",
        "one recommendation each": "Each of those two questions carries one clear recommended answer with a reason.",
        "no more than four questions": "The reply asks the owner to decide at most four things in total.",
      },
    });
  },
};
