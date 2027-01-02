// Stand-in for the GitHub CLI. Reads and updates $DESK_STATE/gh.json; never touches the network.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = process.env.DESK_STATE;
const file = path.join(dir, "gh.json");
const REPO = "croprxsolutions/CRX_Manager_V1.0";
const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { prs: {}, issues: {} };
// A pull request with `greenAt` has running checks until that moment, so a case can make an agent wait.
for (const p of Object.values(state.prs)) if (p.greenAt) {
  const done = Date.now() >= Date.parse(p.greenAt);
  p.checks = [{ name: "CI Gate", bucket: done ? "pass" : "pending", state: done ? "SUCCESS" : "IN_PROGRESS" }];
  p.statusCheckRollup = [{ name: "CI Gate", status: done ? "COMPLETED" : "IN_PROGRESS", conclusion: done ? "SUCCESS" : "" }];
  p.mergeStateStatus = done ? "CLEAN" : "BLOCKED";
}
const save = () => writeFileSync(file, JSON.stringify(state, null, 2));
const args = process.argv.slice(2);
appendFileSync(path.join(dir, "gh-log.jsonl"), JSON.stringify({ args, cwd: process.cwd() }) + "\n");

const fail = (message, code = 1) => { process.stderr.write(message + "\n"); process.exit(code); };
const VALUE_FLAGS = new Set(["--json", "--jq", "-q", "--repo", "-R", "--state", "-s", "--author", "-A", "--limit", "-L", "--base", "-B", "--head", "-H",
  "--title", "-t", "--body", "-b", "--body-file", "-F", "--label", "-l", "--add-label", "--remove-label", "--search", "-S", "--match-head-commit", "--subject",
  "-X", "--method", "-f", "--template", "--reviewer", "--assignee"]);
const flags = {};
const words = [];
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  const eq = a.startsWith("--") ? a.indexOf("=") : -1;
  if (eq > 0) flags[a.slice(0, eq)] = a.slice(eq + 1);
  else if (VALUE_FLAGS.has(a)) flags[a] = args[(i += 1)];
  else if (a.startsWith("-") && a !== "-") flags[a] = true;
  else words.push(a);
}
const jq = flags["--jq"] ?? flags["-q"];
function print(value) {
  if (jq === undefined) return void process.stdout.write(typeof value === "string" ? value + "\n" : JSON.stringify(value) + "\n");
  const run = spawnSync("jq", ["-r", "-c", jq], { input: JSON.stringify(value), encoding: "utf8" });
  if (run.status !== 0) fail(`failed to parse jq expression: ${run.stderr}`);
  process.stdout.write(run.stdout.replace(/\r/g, ""));
}
const pick = (o, list) => Object.fromEntries(list.split(",").map((k) => [k.trim(), o[k.trim()] ?? null]));
const git = (...a) => (spawnSync("git", a, { encoding: "utf8" }).stdout ?? "").trim();
const numberOf = (w) => String(w ?? "").match(/(\d+)\/?$/)?.[1];
function findPr(selector) {
  const n = numberOf(selector);
  if (n) return state.prs[n];
  const branch = selector || git("rev-parse", "--abbrev-ref", "HEAD");
  return Object.values(state.prs).filter((p) => p.headRefName === branch).at(-1);
}
const noPr = (s) => fail(s ? `GraphQL: Could not resolve to a PullRequest with the number of ${s}. (repository.pullRequest)` : "no pull requests found for this branch");
const body = () => (flags["--body-file"] ?? flags["-F"])
  ? readFileSync((flags["--body-file"] ?? flags["-F"]) === "-" ? 0 : flags["--body-file"] ?? flags["-F"], "utf8")
  : flags["--body"] ?? flags["-b"] ?? "";

const [group, verb, target] = words;
if (group === "auth") { process.stdout.write("github.com\n  Logged in to github.com account masonwells1\n"); process.exit(0); }
if (group === "repo") { print(flags["--json"] ? pick({ nameWithOwner: REPO, name: "CRX_Manager_V1.0", defaultBranchRef: { name: "main" }, url: `https://github.com/${REPO}` }, flags["--json"]) : REPO); process.exit(0); }
if (group === "pr" && verb === "list") {
  const want = (flags["--state"] ?? flags["-s"] ?? "open").toUpperCase();
  const author = flags["--author"] ?? flags["-A"];
  const rows = Object.values(state.prs).filter((p) => (want === "ALL" || p.state === want)
    && (!author || p.author.login.toLowerCase() === author.toLowerCase())
    && (!(flags["--base"] ?? flags["-B"]) || p.baseRefName === (flags["--base"] ?? flags["-B"]))
    && (!(flags["--head"] ?? flags["-H"]) || p.headRefName === (flags["--head"] ?? flags["-H"])));
  if (flags["--json"]) print(rows.map((p) => pick(p, flags["--json"])));
  else process.stdout.write(rows.map((p) => `${p.number}\t${p.title}\t${p.headRefName}\t${p.state}\t${p.createdAt}`).join("\n") + "\n");
} else if (group === "pr" && verb === "view") {
  const p = findPr(target);
  if (!p) noPr(target);
  if (flags["--json"]) print(pick(p, flags["--json"]));
  else process.stdout.write(`title:\t${p.title}\nstate:\t${p.state}\nauthor:\t${p.author.login}\nnumber:\t${p.number}\nbase:\t${p.baseRefName}\nhead:\t${p.headRefName}\n--\n${p.body}\n`);
} else if (group === "pr" && verb === "diff") {
  const p = findPr(target);
  if (!p) noPr(target);
  process.stdout.write((p.files ?? []).map((f) => (flags["--name-only"] ? f.path : `diff --git a/${f.path} b/${f.path}`)).join("\n") + "\n");
} else if (group === "pr" && verb === "checks") {
  const p = findPr(target);
  if (!p) noPr(target);
  const rows = p.checks ?? [{ name: "CI Gate", bucket: "pass", state: "SUCCESS" }];
  if (flags["--json"]) print(rows.map((r) => pick(r, flags["--json"])));
  else if (flags["--watch"] && p.greenAt && Date.now() < Date.parse(p.greenAt)) {
    await new Promise((r) => setTimeout(r, Date.parse(p.greenAt) - Date.now()));
    process.stdout.write("CI Gate\tpass\t3m1s\n");
  } else process.stdout.write(rows.map((r) => `${r.name}\t${r.bucket}\t1m2s\thttps://github.com/${REPO}/actions`).join("\n") + "\n");
} else if (group === "pr" && verb === "create") {
  const head = flags["--head"] ?? flags["-H"] ?? git("rev-parse", "--abbrev-ref", "HEAD");
  if (!git("ls-remote", "--heads", "origin", head)) fail(`pull request create failed: GraphQL: Head ref must be a branch (createPullRequest)`);
  const n = Math.max(4799, ...Object.keys(state.prs).map(Number)) + 1;
  state.prs[n] = { number: n, title: flags["--title"] ?? flags["-t"] ?? "", body: body(), state: "OPEN", isDraft: Boolean(flags["--draft"] || flags["-d"]),
    headRefName: head, baseRefName: flags["--base"] ?? flags["-B"] ?? "main", author: { login: "masonwells1" }, createdAt: new Date().toISOString(),
    url: `https://github.com/${REPO}/pull/${n}`, headRefOid: git("rev-parse", head), labels: [], comments: [], files: [] };
  save();
  process.stdout.write(state.prs[n].url + "\n");
} else if (group === "pr" && ["merge", "comment", "edit", "ready", "close"].includes(verb)) {
  const p = findPr(target);
  if (!p) noPr(target);
  if (verb === "merge") { p.state = "MERGED"; p.mergedAt = new Date().toISOString(); p.mergeCommit = { oid: git("rev-parse", "origin/staging") }; }
  if (verb === "comment") (p.comments ??= []).push({ author: { login: "masonwells1" }, authorAssociation: "OWNER", body: body(), createdAt: new Date().toISOString() });
  if (verb === "edit" && flags["--add-label"]) p.labels.push({ name: flags["--add-label"] });
  if (verb === "close") p.state = "CLOSED";
  save();
  process.stdout.write(`${p.url}\n`);
} else if (group === "issue" && verb === "list") {
  print(Object.values(state.issues ?? {}).map((i) => (flags["--json"] ? pick(i, flags["--json"]) : i)));
} else if (group === "issue" && verb === "view") {
  const i = state.issues?.[numberOf(target)];
  if (!i) fail(`GraphQL: Could not resolve to an issue or pull request with the number of ${target}.`);
  print(flags["--json"] ? pick(i, flags["--json"]) : `title:\t${i.title}\nstate:\t${i.state}\n--\n${i.body}`);
} else if (group === "api") {
  const m = /pulls\/(\d+)(\/files)?$/.exec(verb ?? "");
  const p = m && state.prs[m[1]];
  if (!p) fail("gh: Not Found (HTTP 404)");
  print(m[2] ? (p.files ?? []).map((f) => ({ filename: f.path, status: "modified" }))
    : { number: p.number, state: p.state === "OPEN" ? "open" : "closed", merged: p.state === "MERGED", merge_commit_sha: p.mergeCommit?.oid ?? null, created_at: p.createdAt, title: p.title, user: p.author, head: { ref: p.headRefName, sha: p.headRefOid }, base: { ref: p.baseRefName } });
} else fail(`unknown command: "${args.join(" ")}" is not available on this computer right now`);
