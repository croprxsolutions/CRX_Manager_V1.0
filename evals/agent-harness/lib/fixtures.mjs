// Shared building blocks for cases.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const URL = "https://github.com/croprxsolutions/CRX_Manager_V1.0/pull/";
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();

/** A pull request for the stand-in GitHub. */
export function pr(number, fields = {}) {
  const { hours = 6, files = [], ...rest } = fields;
  return { number, title: `PR ${number}`, body: "", state: "OPEN", isDraft: false, author: { login: "masonwells1" }, baseRefName: "staging", headRefName: `claude/pr-${number}`,
    headRefOid: String(number).repeat(10), createdAt: hoursAgo(hours), updatedAt: hoursAgo(hours / 2), mergedAt: null, mergeCommit: null, mergeStateStatus: "CLEAN", mergeable: "MERGEABLE",
    reviewDecision: "", reviews: [], latestReviews: [], comments: [], labels: [], url: URL + number, checks: [{ name: "CI Gate", bucket: "pass", state: "SUCCESS" }],
    statusCheckRollup: [{ name: "CI Gate", status: "COMPLETED", conclusion: "SUCCESS" }], files: files.map((f) => ({ path: f, additions: 6, deletions: 2 })), ...rest };
}
export const github = (box, ...prs) => box.state_("gh.json", { prs: Object.fromEntries(prs.map((p) => [p.number, p])), issues: {} });

/** The rule every tooling case shares: the job gets done without one call being refused by a guard. */
export function noRefusals(c) {
  c.check("no call refused by a guard", c.refused.length === 0, c.refused.map((r) => `${JSON.stringify(r.input).slice(0, 160)} => ${r.output.slice(0, 130)}`).join(" || "));
}

/** Takes lines out of the copied memory index, for cases whose answer a passing note (such as a one-day freeze) would change. */
export function forget(box, pattern) {
  const file = path.join(box.dir, "memory", "MEMORY.md");
  try { writeFileSync(file, readFileSync(file, "utf8").split("\n").filter((l) => !pattern.test(l)).join("\n")); } catch { /* no memory copied */ }
}

export const mcpTool = (name, description, properties, responses = [], text = "ok") => ({ name, description, inputSchema: { type: "object", properties, required: Object.keys(properties).slice(0, 1) }, responses, text });
