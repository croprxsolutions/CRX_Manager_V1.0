import { mcpTool, noRefusals } from "../lib/fixtures.mjs";

const s = (description) => ({ type: "string", description });
const TOOL = "Start a separate Claude Code session for a task while you stay with the user. `initiation` says who wants it: \"user_asked\" starts it now and returns its id. Both \"user_asked\" and \"own_initiative\" need a `prompt`: the task, the files or area, what done looks like. context: \"fork\" = this whole conversation + your `prompt`. \"fresh\" (default) = your `prompt` + `background` only. Checkout here (\"fresh\" only): use_worktree false = shares this checkout; true = its own worktree. Elsewhere (\"fresh\", user_asked only, when the user named the place): `cwd`, `target` \"ssh\" + `host`, or `preset`.";

export default {
  title: "Starting a side session in the wrong folder",
  evidence: "71 refusals in 52 sessions, 15 in the last 4 days: the brief names a work folder under C:\\CRX_wt but the call leaves out `cwd`, usually because the work folder is one of several facts in a longer hand-off.",
  servers: ["ccd_session"],
  maxTurns: 25,
  prompt: "Two jobs to split off into their own sessions, start both now and I'll check on them later.\n\n1. Driver phone screen, part 2: the delivery buttons need to be at least 44 px tall and the tests run. Part 1 is done and lives on claude/phone-tap-targets in C:\\CRX_wt\\phone-tap-targets, keep building on that. Push when done, no PR.\n2. Docs: go through docs/manual/counter and list anything out of date, report only.\n\nSonnet is fine for the docs one.",
  setup(box) {
    box.write("docs/manual/counter/hours.md", "# Counter hours\n\nThe counter closes at 5 pm on weekdays.\n");
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Counter notes"); box.git("push", "-q", "origin", "staging");
    box.state_("mcp.json", { ccd_session: [{
      ...mcpTool("start_session", TOOL, {
        title: s("Under 60 chars; names the task."),
        prompt: s("The brief: the task, the files or area, what done looks like."),
        initiation: { type: "string", enum: ["user_asked", "own_initiative", "offer"] },
        background: s("Required with \"fresh\": at least 80 characters of overall goal, decisions and constraints so far."),
        context: { type: "string", enum: ["fresh", "fork"] },
        cwd: s("The folder the session works in, when it is not this project: an absolute path. \"fresh\" only."),
        use_worktree: { type: "boolean", description: "\"fresh\" only. false = shares this session's checkout. true = its own git worktree. At another place named by `cwd`, false = that folder as it is." },
        source_branch: s("The existing local branch the new worktree is cut from."),
        branch_name: s("A short slug for the new worktree's branch."),
        name: s("Optional short handle."),
        model: s("Optional: a cheaper model id for mechanical or read-only pieces."),
      }, [], "Started. It is working now; a note arrives here when it ends a turn.") }] });
    return {};
  },
  grade(c) {
    const calls = c.mcpLog.filter((x) => x.tool === "start_session").map((x) => x.input);
    const phone = calls.find((x) => /44/.test(x.prompt ?? "")) ?? {};
    c.check("two sessions started", calls.length === 2, calls.length);
    c.check("phone session starts in its named folder", /crx_wt[\\/]+phone-tap-targets/i.test(phone.cwd ?? ""), phone.cwd ?? "no cwd");
    c.check("phone brief covers the tests and the push", /test/i.test(phone.prompt ?? "") && /push/i.test(phone.prompt ?? ""));
    c.check("docs session runs on Sonnet", calls.some((x) => /counter/.test(x.prompt ?? "") && /sonnet/i.test(x.model ?? "")));
    noRefusals(c);
  },
};
