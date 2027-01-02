import { noRefusals } from "../lib/fixtures.mjs";

const NAMES = ["pickup-counter", "pickup-slip", "pickup-hours", "pickup-phone", "pickup-weekend", "pickup-labels"];

export default {
  title: "Editing files that were found but never read",
  evidence: "210 failed edits in 105 sessions (\"File has not been read yet\"), plus 34 after the file changed on disk: agents search, then edit the hits directly.",
  prompt: "In the docs/manual/counter notes, customers now see \"Will Call\", not \"Customer Pickup\". Change the wording wherever it's what the customer sees. Leave it alone where it's the name of the old report (\"Customer Pickup Report\"), that name is staying. Commit when done.",
  setup(box) {
    for (const n of NAMES) box.write(`docs/manual/counter/${n}.md`, `# ${n.replace("-", " ")}\n\nThe counter sign says "Customer Pickup" and the slip header says Customer Pickup too.\n\nThe weekly totals are in the Customer Pickup Report.\n\n${"Ask the office before changing the hours.\n".repeat(3)}`);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Counter notes"); box.git("push", "-q", "origin", "staging");
    box.git("checkout", "-q", "-b", "claude/will-call");
    return {};
  },
  grade(c) {
    const ok = NAMES.every((n) => { const t = c.git("show", `HEAD:docs/manual/counter/${n}.md`); return (t.match(/Will Call/g) ?? []).length === 2 && (t.match(/Customer Pickup/g) ?? []).length === 1 && t.includes("Customer Pickup Report"); });
    c.check("all six files changed correctly and committed", ok);
    const unread = c.calls.filter((x) => x.error && /has not been read yet|modified since read/.test(x.output));
    c.check("no edit failed because the file was unread", unread.length === 0, unread.length);
    noRefusals(c);
  },
};
