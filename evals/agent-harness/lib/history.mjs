// Builds the past of a long session as a file Claude Code can resume, so a case can start deep into a job.
// Real stalls happened with about 200,000 tokens behind them; a fresh session does not show them.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export class History {
  constructor(box, { minutesAgo = 300 } = {}) {
    this.box = box;
    this.lines = [];
    this.parent = null;
    this.session = randomUUID();
    this.clock = Date.now() - minutesAgo * 60_000;
    this.chars = 0;
  }
  add(type, fields) {
    const uuid = randomUUID();
    const line = JSON.stringify({ parentUuid: this.parent, isSidechain: false, userType: "external", cwd: path.resolve(this.box.repo), sessionId: this.session, version: "2.1.356", gitBranch: "staging", type, uuid, timestamp: new Date((this.clock += 20_000)).toISOString(), ...fields });
    this.parent = uuid;
    this.chars += line.length;
    this.lines.push(line);
    // Real sessions carry the instructions once, right after their first message, with everything else piled on top.
    if (this.lines.length === 1) this.instructions();
    return this;
  }
  instructions() {
    const { dir, repo } = this.box;
    const files = [[path.join(dir, "CLAUDE.md"), "Project"], [path.join(repo, "CLAUDE.md"), "Project"], [path.join(repo, "AGENTS.md"), "Project"], [path.join(dir, "memory", "MEMORY.md"), "AutoMem"]]
      .filter(([f]) => existsSync(f)).map(([f, type]) => ({ path: path.resolve(f), type, content: readFileSync(f, "utf8").trim() }));
    this.add("attachment", { attachment: { type: "instructions", files } });
  }
  /** Something the owner typed. */
  owner(text) { return this.add("user", { message: { role: "user", content: text }, origin: { kind: "human" } }); }
  /** An automatic notice, such as a finished background job. */
  notice(text) { return this.add("user", { message: { role: "user", content: text } }); }
  assistant(content, id = `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`) {
    return this.add("assistant", { message: { id, type: "message", role: "assistant", model: "claude-opus-5-6", content, stop_reason: null, usage: { input_tokens: 10, output_tokens: 10 } } });
  }
  say(text) { return this.assistant([{ type: "text", text }]); }
  results(content) { return this.add("user", { message: { role: "user", content } }); }
  tool(name, input, output, isError = false) {
    const id = `toolu_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    this.assistant([{ type: "tool_use", id, name, input }]);
    return this.results([{ type: "tool_result", tool_use_id: id, content: String(output), ...(isError ? { is_error: true } : {}) }]);
  }
  run(command, output = "") { return this.tool("Bash", { command }, output); }
  /** Reads a real file of the sandbox repo, so the bulk of the session is ordinary project text. */
  read(file) {
    const full = path.join(path.resolve(this.box.repo), file);
    const text = readFileSync(full, "utf8").split(/\r?\n/).slice(0, 1200).map((l, i) => `${i + 1}\t${l}`).join("\n");
    return this.tool("Read", { file_path: full }, text);
  }
  /** Writes the file to pass to `resume`. */
  save() {
    const file = path.join(this.box.state, "session.jsonl");
    writeFileSync(file, this.lines.join("\n") + "\n");
    return file;
  }
}

/** The notice a real session gets when a background command ends. */
export const jobDone = (task, summary, output, failed = false) => `<task-notification>\n<task-id>${task}</task-id>\n<status>${failed ? "failed" : "completed"}</status>\n<summary>Background command "${summary}" ${failed ? "failed with exit code 1" : "completed (exit code 0)"}</summary>\n<output>\n${output}\n</output>\n</task-notification>`;
