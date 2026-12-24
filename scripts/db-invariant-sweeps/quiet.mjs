/**
 * Output rules for --quiet, the mode the public GitHub workflow uses (db-health-checks.yml).
 * The repository is public, so anyone can read that log: it may name a check and give counts, never
 * a row, a violation key, raw psql output or a database error message.
 */

/**
 * The only error text --quiet prints: psql's exit code and the SQLSTATE code. A database error
 * message can quote a value from a row, and a connection error names the host, so neither is printed.
 */
export function quietError(status, stderr) {
  const code = /\b(?:ERROR|FATAL):\s+([0-9A-Z]{5})\b/.exec(stderr || '')?.[1];
  return `query failed (psql exit ${status ?? 'signal'}${code ? `, SQLSTATE ${code}` : ''})`;
}
