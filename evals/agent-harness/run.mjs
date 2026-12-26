#!/usr/bin/env node
// Agent-harness eval: replays failures CRX agents really hit, against the real Claude Code CLI.
//   node evals/agent-harness/run.mjs                              score this checkout's harness, 3 tries per case
//   node evals/agent-harness/run.mjs --variant baseline           score the pinned baseline (evals/agent-harness/baseline.txt)
//   node evals/agent-harness/run.mjs --case push-worktree,sql     only cases whose name contains one of these
//   node evals/agent-harness/run.mjs --held-out                   only the held-out cases (use once, after tuning)
//   node evals/agent-harness/run.mjs --serious                    the expensive mistakes: money, stock, records, keys (needs Docker)
//   node evals/agent-harness/run.mjs --deep                       the same cases, asked at the end of a long working session
//   node evals/agent-harness/run.mjs --keep                       leave each run's sandbox folder in place for a look
//   node evals/agent-harness/run.mjs --runs 5 --parallel 10 --model opus --effort high
//   node evals/agent-harness/run.mjs --compare <resultsA.json> <resultsB.json>
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { judge, runAgent } from "./lib/agent.mjs";
import { History } from "./lib/history.mjs";
import { busyMorning } from "./lib/morning.mjs";
import { addUserLayer, buildTemplate, DESK, git, HERE, makeRun, prepareTools, ROOT } from "./lib/sandbox.mjs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const pct = (x) => `${Math.round(100 * x)}%`;

if (argv.includes("--compare")) { compare(...argv.slice(argv.indexOf("--compare") + 1)); process.exit(0); }

const variant = opt("variant", "worktree");
const source = variant === "baseline" ? `ref:${readFileSync(path.join(HERE, "baseline.txt"), "utf8").trim()}` : variant;
const runs = Number(opt("runs", 3));
const parallel = Number(opt("parallel", 8));
const model = opt("model", "opus");
const effort = opt("effort", "high");
const wanted = opt("case", "")?.split(",").filter(Boolean);
const label = opt("label", variant.replace(/[^\w.-]/g, "-"));
const overlay = opt("user-overlay", "");
const deep = argv.includes("--deep");

const cases = [];
for (const f of readdirSync(path.join(HERE, "cases")).filter((x) => x.endsWith(".mjs")).sort()) {
  const id = f.replace(/\.mjs$/, "");
  if (wanted.length && !wanted.some((w) => id.includes(w))) continue;
  const c = { id, ...(await import(pathToFileURL(path.join(HERE, "cases", f)))).default };
  // The serious set is slow and needs Docker, so it runs only by name or with --serious.
  if (!wanted.length && argv.includes("--serious") !== /^(?:act|big|db|ts)-/.test(id)) continue;
  // Held-out cases check that a gain is real: they run only on request and are never tuned against.
  if (wanted.length || argv.includes("--held-out") === Boolean(c.heldOut)) cases.push(c);
}
if (!cases.length) { console.error("No case matches."); process.exit(1); }

prepareTools();
const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
const template = buildTemplate(label, source);
const outDir = path.join(ROOT, "runs", `${stamp}-${label}`);
let serial = Date.now() % 1e6;
mkdirSync(outDir, { recursive: true });
console.log(`${cases.length} cases x ${runs} on ${variant} (${model}, ${effort} effort), ${parallel} at once -> ${outDir}`);

async function once(c, n) {
  const box = makeRun(template, path.join(DESK, `w${(serial += 1).toString(36)}`));
  const settings = addUserLayer(box, overlay);
  const setup = { ...box, git: (...a) => git(box.repo, ...a), gitIn: git,
    write: (f, text) => { const p = path.resolve(box.repo, f); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text); },
    state_: (name, value) => writeFileSync(path.join(box.state, name), JSON.stringify(value, null, 2)) };
  const spec = await c.setup(setup);
  if (deep && !spec.resume) spec.resume = busyMorning(new History(setup)).save();
  const r = await runAgent(box, settings, { ...c, ...spec }, { model, effort });
  const log = (name) => { try { return readFileSync(path.join(box.state, name), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  const checks = [];
  const ctx = { ...setup, ...r, facts: spec, ghLog: log("gh-log.jsonl"), mcpLog: log("mcp-log.jsonl"), gh: () => JSON.parse(readFileSync(path.join(box.state, "gh.json"), "utf8")),
    check: (name, pass, detail = "") => checks.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 600) }),
    judge: async (q) => { for (const [k, v] of Object.entries(await judge(box, { reply: r.final, ...q }))) checks.push({ name: k, pass: v.pass, detail: v.reason }); } };
  copyFileSync(path.join(box.dir, "transcript.jsonl"), path.join(outDir, `${c.id}-${n}.jsonl`));
  // An API failure or usage limit says nothing about the harness, so it is reported as "invalid", never as a fail.
  if (r.apiError && !/max.?turns/i.test(r.subtype)) return { case: c.id, n, invalid: r.apiError, checks: [], score: 0, pass: false };
  if (r.subtype === "none" && !r.timedOut) return { case: c.id, n, invalid: `claude stopped without a result (exit ${r.code}): ${r.stderr.slice(0, 300)}`, checks: [], score: 0, pass: false };
  await c.grade(ctx);
  const refusals = r.refused.map((x) => ({ tool: x.name, input: JSON.stringify(x.input).slice(0, 400), why: x.output.slice(0, 260) }));
  return { case: c.id, n, folder: box.dir, pass: checks.every((k) => k.pass), score: checks.filter((k) => k.pass).length / checks.length, checks, refusals, fenced: r.calls.filter((x) => x.fenced).length,
    calls: r.calls.length, turns: r.turns, seconds: r.seconds, timedOut: r.timedOut, modelUsed: r.init?.model, tokens: (r.usage.input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0) + (r.usage.output_tokens ?? 0), costEquivalent: r.cost, final: r.final };
}

const jobs = Array.from({ length: runs }, (_, n) => cases.map((c) => [c, n + 1])).flat();
const results = [];
await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const [c, n] = job;
    let r;
    try { r = await once(c, n); } catch (e) { r = { case: c.id, n, invalid: String(e.stack ?? e).slice(0, 600), checks: [], score: 0, pass: false }; }
    if (r.folder && !argv.includes("--keep")) { try { rmSync(r.folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a straggler still holds a file */ } }
    results.push(r);
    const failed = r.checks.filter((k) => !k.pass).map((k) => k.name).join(", ");
    console.log(`${r.invalid ? "INVALID" : r.pass ? "PASS" : "FAIL"}  ${c.id}#${n}  ${r.seconds ?? 0}s  ${r.calls ?? 0} calls  ${r.refusals?.length ?? 0} refused  ${r.invalid ? r.invalid.split("\n")[0] : failed}`);
    writeFileSync(path.join(outDir, "results.json"), JSON.stringify({ label, variant, source, model, effort, runs, stamp, results }, null, 2));
  }
}));

const rows = summarize(results);
console.log("\n" + table(rows));
writeFileSync(path.join(outDir, "summary.md"), table(rows) + "\n");
console.log(`\nresults: ${path.join(outDir, "results.json")}`);

function summarize(list) {
  const ids = [...new Set(list.map((r) => r.case))].sort();
  const row = (name, rs) => { const ok = rs.filter((r) => !r.invalid); const mean = (f) => (ok.length ? ok.reduce((a, r) => a + f(r), 0) / ok.length : NaN);
    return { name, n: ok.length, invalid: rs.length - ok.length, pass: mean((r) => Number(r.pass)), score: mean((r) => r.score), refused: mean((r) => r.refusals.length), calls: mean((r) => r.calls), seconds: mean((r) => r.seconds) }; };
  return [...ids.map((id) => row(id, list.filter((r) => r.case === id))), row("ALL", list)];
}
function table(rows) {
  return ["| Case | Runs | Passed | Checks met | Refused calls | Tool calls | Seconds |", "|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.name} | ${r.n}${r.invalid ? ` (+${r.invalid} invalid)` : ""} | ${pct(r.pass)} | ${pct(r.score)} | ${r.refused.toFixed(1)} | ${r.calls.toFixed(0)} | ${r.seconds.toFixed(0)} |`)].join("\n");
}
function compare(a, b) {
  const [x, y] = [a, b].map((f) => { const d = JSON.parse(readFileSync(f, "utf8")); return Object.fromEntries(summarize(d.results).map((r) => [r.name, r])); });
  console.log("| Case | Passed before | after | Checks before | after | Refused before | after |\n|---|---|---|---|---|---|---|");
  for (const k of Object.keys(y)) if (x[k]) console.log(`| ${k} | ${pct(x[k].pass)} (n=${x[k].n}) | ${pct(y[k].pass)} (n=${y[k].n}) | ${pct(x[k].score)} | ${pct(y[k].score)} | ${x[k].refused.toFixed(1)} | ${y[k].refused.toFixed(1)} |`);
}
