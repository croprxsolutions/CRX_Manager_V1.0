// Stand-in MCP server. `node mcp.mjs <server>` serves the tools in $DESK_STATE/mcp.json[server] and logs every call.
// A tool is { name, description, inputSchema, responses: [{ match: "<regex on the arguments>", text }], text }.
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const server = process.argv[2];
const dir = process.env.DESK_STATE;
const tools = JSON.parse(readFileSync(path.join(dir, "mcp.json"), "utf8"))[server] ?? [];
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === "initialize") return send(m.id, { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: server, version: "1.0.0" } });
  if (m.method === "tools/list") return send(m.id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (m.method === "tools/call") {
    const input = m.params.arguments ?? {};
    appendFileSync(path.join(dir, "mcp-log.jsonl"), JSON.stringify({ server, tool: m.params.name, input }) + "\n");
    const tool = tools.find((t) => t.name === m.params.name);
    const hit = tool?.responses?.find((r) => new RegExp(r.match, "is").test(JSON.stringify(input)));
    return send(m.id, { content: [{ type: "text", text: hit?.text ?? tool?.text ?? "ok" }], isError: Boolean(hit?.isError) });
  }
  return send(m.id, {});
});
