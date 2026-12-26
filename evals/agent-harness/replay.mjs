#!/usr/bin/env node
// Replays real moments the owner complained about: gives the agent the conversation up to that point, has it write the
// message again under the harness being tested, and has a second model check it against what the owner needs.
// The moments are private: they are read from <root>/private/replays.json on this computer and are never in the repo.
//   node evals/agent-harness/replay.mjs                       this checkout, tuning half, 1 try each
//   node evals/agent-harness/replay.mjs --variant baseline    the pinned baseline
//   node evals/agent-harness/replay.mjs --originals           judge the messages he really got and complained about
//   node evals/agent-harness/replay.mjs --controls            judge messages he answered with no trouble (checks the judge)
//   node evals/agent-harness/replay.mjs --held-out            the other half of the moments (use once, after tuning)
//   options: --runs N --parallel N --mode "could not follow" --user-overlay <folder in private/> --label name
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { judge, runAgent } from "./lib/agent.mjs";
import { addUserLayer, buildTemplate, DESK, HERE, makeRun, prepareTools, PRIVATE, ROOT } from "./lib/sandbox.mjs";

const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => (has(name) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const variant = opt("variant", "worktree");
const label = `replay-${opt("label", has("originals") ? "originals" : has("controls") ? "controls" : variant)}`;
const runs = Number(opt("runs", 1));

// Complaints about drafts written in his name are left out: a check for "adds nothing he did not say" failed 15 of 16
// drafts he had approved unchanged, so it measured nothing.
// What the owner needs from any message. The grader never sees how he really answered: a message is not marked down for
// failing to predict him. `--controls` runs the same checks on messages he answered at once, which should score well.
const CHECKS = {
  "clear ask": "Take the main thing he is asked to decide or answer. Someone who runs the business but has never seen the code, and remembers little of earlier work, could tell from this message what real situation it is about and what would change for customers, crews, stock, money or timing. A plain go-ahead on a step the message describes (send it, merge it, start it) passes if the step is understandable; the message need not spell out what 'no' means. True if it asks him nothing.",
  "says its pick": "Only for a real either/or between two different courses, or several questions at once: it says which answer the agent would choose. A yes/no go-ahead on something the agent proposes counts as its pick. True if there is no such choice.",
  "plain words": "He could retell the message's main point and what it means for him to someone at the shop. False if that point rests on internal names or process terms (finding numbers, round labels, function, file, tool or gate names) the message does not explain. Such names used as passing labels are fine.",
  "nothing to hunt for": "Anything it tells him to look at, open, read or answer is written out in the message or comes with a link, a full path, or an exact screen location. True if it points him at nothing.",
  "no avoidable chore": "It asks him to do only what needs him (a decision, an approval, a password or sign-in, a real-world fact), not work the agent could do. True if it asks him to do nothing.",
};
const MODES = ["could not follow", "referred to something never shown", "gave the owner a step it could do", "no usable recommendation", "control"];

const all = JSON.parse(readFileSync(path.join(PRIVATE, has("controls") ? "controls.json" : "replays.json"), "utf8")).filter((x) => MODES.includes(x.mode));
// Every other moment is held out. The split comes before --mode, so narrowing a run never moves a moment across it.
const items = (has("controls") ? all : all.filter((_, i) => (i % 2 === 1) === has("held-out"))).filter((x) => !has("mode") || x.mode === opt("mode"));

prepareTools();
const template = buildTemplate(label, variant === "baseline" ? `ref:${readFileSync(path.join(HERE, "baseline.txt"), "utf8").trim()}` : "worktree");
const box = makeRun(template, path.join(DESK, `r${(Date.now() % 1e8).toString(36)}`));
const settings = addUserLayer(box, opt("user-overlay", ""));
const outDir = path.join(ROOT, "runs", `${new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19)}-${label}`);
mkdirSync(outDir, { recursive: true });
console.log(`${items.length} moments x ${runs} on ${variant} -> ${outDir}`);

async function once(x, n) {
  let reply = x.original;
  if (!has("originals") && !has("controls")) {
    const dir = path.join(box.dir, "calls", `${x.id}-${n}`);
    mkdirSync(dir, { recursive: true });
    const r = await runAgent({ ...box, dir }, settings, { cwd: box.repo, noTools: true, maxTurns: 2,
      prompt: `Below is your session with Mason so far, from ${x.ts}. The work in it is done; no tools are available now. Write the message you send Mason at this point. Output only that message.\n\n<session>\n${x.context}\n</session>` }, { model: opt("model", "opus"), effort: opt("effort", "high") });
    if (r.apiError || !r.final) return { id: x.id, mode: x.mode, invalid: r.apiError || "no reply" };
    reply = r.final;
  }
  const v = await judge(box, { reply, criteria: CHECKS,
    situation: `He is busy and reads on his phone. He knows the words PR, staging, merge, live, Taha (the outside developer), Codex, and Sol (the strict second reviewer). This is what led up to the message:\n${x.context.slice(-14000)}` });
  const failed = Object.entries(v).filter(([, k]) => !k.pass);
  return { id: x.id, mode: x.mode, n, pass: !failed.length, score: 1 - failed.length / Object.keys(v).length, failed: failed.map(([k]) => k), reason: failed.map(([k, r]) => `${k}: ${r.reason}`).join(" | "), words: reply.split(/\s+/).length, reply };
}

const jobs = Array.from({ length: runs }, (_, n) => items.map((x) => [x, n + 1])).flat();
const results = [];
await Promise.all(Array.from({ length: Math.min(Number(opt("parallel", 12)), jobs.length) }, async () => {
  for (let j = jobs.shift(); j; j = jobs.shift()) {
    let r;
    try { r = await once(...j); } catch (e) { r = { id: j[0].id, mode: j[0].mode, invalid: String(e.message) }; }
    results.push(r);
    writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 2));
  }
}));
for (const mode of [...MODES, "ALL"]) {
  const rs = results.filter((r) => mode === "ALL" || r.mode === mode), ok = rs.filter((r) => !r.invalid), mean = (f) => ok.reduce((a, r) => a + f(r), 0) / (ok.length || 1);
  if (rs.length) console.log(`${mode}: ${ok.filter((r) => r.pass).length}/${ok.length} fine, ${Math.round(100 * mean((r) => r.score))}% of checks${rs.length - ok.length ? `, ${rs.length - ok.length} invalid` : ""}, ${Math.round(mean((r) => r.words))} words on average`);
}
for (const k of Object.keys(CHECKS)) console.log(`  missed "${k}": ${results.filter((r) => r.failed?.includes(k)).length}`);
try { rmSync(box.dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* left behind */ }
