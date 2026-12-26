// Stops a command that would print a login key from the environment into the saved session.
// Agents hunting a git problem run `env | grep -i "^GIT"`, which also matches GITHUB_PERSONAL_ACCESS_TOKEN.
// It refuses only when a key that is really set would be printed, so ordinary lookups are not touched.
import { splitShellSegments, splitShellWords } from "./bash-safety-lib.mjs";

const SECRET_NAME = /TOKEN|SECRET|PASSW|API_?KEY|(?:PRIVATE|ACCESS|SIGNING|SERVICE_ROLE)_?KEY|CREDENTIAL|(?:DB|DATABASE)_URL|(?:^|_)PAT$/i;
const bare = (word) => word.replace(/^["']|["']$/g, "");

/** Splits into pipelines, each a list of commands; quotes are respected. */
function pipelines(text) {
  const all = [[]];
  let at = 0;
  for (const segment of splitShellSegments(text)) {
    all.at(-1).push(segment);
    at += segment.length;
    const pipe = text[at] === "|" && text[at + 1] !== "|" && text[at - 1] !== "|";
    if (!pipe) all.push([]);
    at += 1;
  }
  return all;
}

/** The names a command would print with their values, or null when it is not a listing. */
function listed(words, names) {
  const [head = "", ...rest] = words.map((w) => bare(w).toLowerCase());
  const plain = rest.filter((w) => !/^\d*>/.test(w));
  if (head === "env") return plain.every((w) => w === "-0" || w === "--null") ? names : null;
  if (head === "set") return plain.length ? null : names;
  if (head === "export" || head === "declare") return plain.length === 1 && /^-[px]+$/.test(plain[0]) ? names : null;
  if (head === "printenv") return plain.length ? names.filter((n) => plain.includes(n.toLowerCase())) : names;
  if (/^(?:get-childitem|gci|dir|ls|get-item|gi)$/.test(head)) {
    const drive = plain.map((w) => /^env:[\\/]?(.*)$/.exec(w)).find(Boolean);
    if (!drive) return null;
    const glob = new RegExp(`^${(drive[1] || "*").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
    return names.filter((n) => glob.test(n));
  }
  return null;
}

/** What is still printed after one more command in the pipe. */
function after(words, lines) {
  const [head = "", ...rest] = words.map(bare);
  const text = rest.join(" ");
  if (/^(?:wc|test|true)$/.test(head)) return [];
  if (head === "cut" && /-d ?=/.test(text) && /-f ?1(?!\d|,|-)/.test(text)) return [];
  if (head === "sed" && /s(.)[^=]*=/.test(text)) return [];
  if (head === "awk" && /-F ?=/.test(text) && /print \$1\b(?!\d)/.test(text)) return [];
  if (/^(?:select-object|select|foreach-object|%)$/i.test(head) && /\bname\b/i.test(text) && !/\bvalue\b/i.test(text)) return [];
  if (!/^(?:grep|egrep|rg|findstr|where-object|where|\?|select-string|sls)$/i.test(head)) return lines;
  const flags = rest.filter((w) => /^-[A-Za-z]+$/.test(w)).join("");
  if (/^(?:e?grep|rg)$/.test(head) && /[cq]/.test(flags)) return [];
  const pattern = rest.filter((w) => !w.startsWith("-") && !/^\d*>/.test(w) && !/^\$_|^name$|^\{|^\}$/i.test(w))[0];
  if (!pattern) return lines;
  try {
    const like = /-like/i.test(flags);
    const re = new RegExp(like ? `^${pattern.replace(/\*/g, ".*")}` : pattern.replace(/\\([|()+?])/g, "$1"), /i/.test(flags) || !/grep|rg/.test(head) ? "i" : "");
    const invert = /^(?:e?grep|rg)$/.test(head) && /v/.test(flags);
    return lines.filter((n) => re.test(like ? n : `${n}=`) !== invert);
  } catch { return lines; }
}

export function envDumpProblem(command, env = process.env) {
  const names = Object.keys(env).filter((n) => SECRET_NAME.test(n) && env[n]);
  if (!names.length || !/\b(?:env|printenv|set|export|declare)\b/i.test(command)) return null;
  for (const line of pipelines(command)) {
    const steps = line.map((s) => splitShellWords(s.replace(/^[\s({]+/, "").replace(/[\s)}]+$/, "")));
    if (!steps.length || steps[0].some((w) => /^1?>(?!&)/.test(w))) continue; // goes to a file, not the session
    let lines = listed(steps[0], names);
    if (!lines) continue;
    for (const step of steps.slice(1)) lines = after(step, lines);
    if (lines.length) return `Blocked: this would print ${lines.slice(0, 3).join(", ")} into the saved session. For git settings use \`env | grep '^GIT_'\` (with the underscore). To see which names are set, end with \`| cut -d= -f1\`. If a key was already printed, tell Mason it needs replacing.`;
  }
  return null;
}
