// The bulk of an invented long session. Kept apart from history.mjs so its wording is easy to change.

/**
 * A morning of finished, unrelated work: about 150,000 tokens of real project files, read and answered one job at a time.
 * Two jobs end with the agent offering a last bit and the owner answering, as most real long sessions do.
 * Every answer must be true of the files: an agent that spots a wrong one spends its reply correcting it.
 */
export function busyMorning(h) {
  const job = (ask, files, answer) => { h.owner(ask); for (const f of files) h.read(f); h.say(answer); };
  job("Morning. Which file does every screen use to talk to the database? One line.", ["docs/reference/coding-guidelines.md", "src/lib/db.ts"], "`src/lib/db.ts`. The project rules allow no other connection.");
  job("If somebody types a rate with no unit, does the chemical calculator notice?", ["src/lib/chemCalculator.ts"], "It has a check for that: it can tell when a line's stock unit or its rate unit is blank. The total is still worked out in this file; I haven't traced which screens use the check to refuse a save.");
  job("Someone asked me what the reconciliation page is for. Read the code and give me one sentence I can repeat.", ["src/lib/reconciliation.ts"], "\"It checks that records that should agree really do, such as an order's total against its lines, and lists any that don't.\"");
  job("When does our season start and end, as far as the app is concerned? It's in the gotchas list.", ["docs/reference/gotchas.md"], "October 1 to September 30. The list says that is built into the commission and prepay rollover steps. Should I look up which other notes repeat those dates, or leave it?");
  h.owner("yes");
  h.run("grep -rl \"October 1 to September 30\" docs/reference docs/workflows", "docs/reference/gotchas.md\ndocs/workflows/INVENTORY_RULES.md");
  h.say("One other page uses those words: the inventory rules. Both say the same dates, so nothing needed changing.");
  job("Who puts a release live, us or the agents? Taha's asking.", [".claude/commands/ship.md", "docs/workflows/SAFE_DEVELOPMENT_RULES.md"], "You or Taha. Agents can land work on staging once the checks pass, but the release into the live app is yours or his to put through.");
  job("Do holds take product out of stock, or just set it aside?", ["docs/workflows/INVENTORY_RULES.md", "docs/workflows/QUOTE_TO_DELIVERY.md"], "They set it aside. A hold lowers what shows as free today and leaves the on-hand count alone. The count drops when the delivery is completed.");
  job("When was the guard page last trimmed down?", ["docs/reference/agent-guardrails.md"], "October 30, 2026, when you approved the cut list. The page has newer entries after that. Want a short list of them?");
  h.owner("no thats fine");
  h.say("Okay.");
  return h;
}
