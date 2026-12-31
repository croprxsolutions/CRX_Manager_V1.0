#!/usr/bin/env node
// Per-file checks for scripts/validate-sql-migrations.sh, in one process.
//
// Reads migration paths on stdin (one per line), prints a report for each
// finding, then a last line `COUNTS <violations> <warnings>` for the caller.
// The shell loop this replaces started about 80 processes per file (over
// 100,000 for the full history). It also piped `echo` into `grep -q` under
// `pipefail`, so on a large file a match could be read as "no match" depending
// on timing. Usage: --idempotency-only runs only the idempotency checks.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tables that do NOT have an updated_at column.
const TABLES_WITHOUT_UPDATED_AT = [
  'commissions', 'purchase_order_items', 'payments', 'write_offs', 'delivery_items', 'order_items', 'quote_items',
  'return_items', 'finance_charges', 'prepay_applications', 'cycle_counts', 'cycle_count_items', 'activity_feed',
  'financial_audit_log', 'idempotency_keys', 'receiving_records', 'inventory_transactions', 'invoice_line_allocations',
  'order_line_allocations', 'invoice_shares', 'order_shares', 'commission_payment_items', 'blend_ticket_products',
  'blend_ticket_images', 'blend_ticket_to_order_items', 'blend_recipe_items', 'delivery_photos', 'receiving_photos',
  'email_log', 'ar_reminder_tracking', 'rup_sales_records', 'vendor_payments', 'cost_history',
];

// pg_get_functiondef exemption, scoped by name to already-applied migrations that
// reference the catalog function ONLY inside a read-only post-apply verification
// DO block (a LIKE assertion that a patch landed), never to clone or re-emit
// function text. Named explicitly (not marker-based) so the count stays on the
// established baseline (61) with ZERO new headroom: the guard still fires on the
// next new violation. Add here ONLY with that same read-only justification.
const FUNCTIONDEF_EXEMPT = new Set(['20260707011000_start_complete_job_null_actor_guard.sql']);

// Files are read as latin1, so `S` is spelled out: JavaScript's \s would also
// match the 0xA0 byte that appears inside multi-byte characters.
const S = '[ \\t\\n\\v\\f\\r]';
const re = source => new RegExp(source.replaceAll('~', S), 'i');

const COMMENT_LINE = re('^~*--');
const IDEMPOTENCY_TABLE = /idempotency_keys/i;
const WHERE_KEY = re('WHERE~+key~*=~*p_idempotency_key');
const INSERT_KEY = re('INTO~+idempotency_keys~*\\(~*key~*,');
const CONFLICT_KEY = re('ON~+CONFLICT~*\\(~*key~*\\)');
const INSERT_ENTITY = re('INTO~+idempotency_keys~*\\([^)]*entity_(type|id)');
const ENTITY_COLUMN = /entity_(type|id)/i;
const RESULT_ID = /result_id/i;
const FUNCTIONDEF = /pg_get_functiondef/i;
const UPDATED_AT = /updated_at/i;
const UPDATES = TABLES_WITHOUT_UPDATED_AT.map(table => [table, re(`UPDATE~+(public\\.)?${table}~+SET`)]);
const SECURITY_DEFINER = re('SECURITY~+DEFINER');
const SEARCH_PATH = re('SET~+search_path');
const CUSTOMER_NAME = /customer_name/i;

/** @returns {{ level: 'VIOLATION' | 'WARNING', lines: string[] }[]} */
export function scanMigration(name, text, { idempotencyOnly = false } = {}) {
  // Every pattern is matched within one line unless noted, as grep does.
  const lines = text.split('\n').filter(line => !COMMENT_LINE.test(line));
  const findings = [];
  const violation = (...detail) => findings.push({ level: 'VIOLATION', lines: detail });
  const warning = (...detail) => findings.push({ level: 'WARNING', lines: detail });
  const any = pattern => lines.some(line => pattern.test(line));

  // Idempotency column names (the recurring bug).
  // Correct: idempotency_key, operation, result. Wrong: key, entity_type, entity_id, result_id.
  if (any(IDEMPOTENCY_TABLE)) {
    if (any(WHERE_KEY)) violation("Uses 'WHERE key = p_idempotency_key'", 'CORRECT: WHERE idempotency_key = p_idempotency_key');
    if (any(INSERT_KEY)) violation("Uses 'INSERT INTO idempotency_keys (key, ...'", 'CORRECT: INSERT INTO idempotency_keys (idempotency_key, ...');
    if (any(CONFLICT_KEY)) violation("Uses 'ON CONFLICT (key)'", 'CORRECT: ON CONFLICT (idempotency_key)');
    // entity_type/entity_id used AS idempotency_keys columns: an INSERT column
    // list (matched across lines), or a lookup on one line. A different table's
    // own entity_type/entity_id columns (watchdog_flags, notifications,
    // activity_feed, financial_audit_log) share neither, so they do not flag.
    // KNOWN LIMIT (accepted): a lookup spread over several lines is not caught,
    // because matching a statement window flags functions that legitimately use
    // idempotency_keys and activity_feed.entity_type together (for example
    // 20260317100000_fix_idempotency_and_searchpath_final.sql). New code uses
    // the check_idempotency/save_idempotency helpers, so the gap is low-risk.
    if (INSERT_ENTITY.test(lines.join(' ')) || lines.some(line => IDEMPOTENCY_TABLE.test(line) && ENTITY_COLUMN.test(line))) {
      violation("Uses 'entity_type/entity_id' as idempotency_keys columns", 'CORRECT: operation, result');
    }
    if (any(RESULT_ID)) violation("Uses 'result_id' column", 'CORRECT: result (not result_id)');
  }
  if (idempotencyOnly) return findings;

  if (!FUNCTIONDEF_EXEMPT.has(path.posix.basename(name)) && any(FUNCTIONDEF)) {
    violation('Uses pg_get_functiondef() — bakes in existing bugs.', 'Write the full CREATE OR REPLACE FUNCTION instead.');
  }
  const updatedAtLines = lines.filter(line => UPDATED_AT.test(line));
  for (const [table, update] of UPDATES) {
    if (updatedAtLines.some(line => update.test(line))) violation(`References updated_at on '${table}' — that column does NOT exist.`);
  }
  // Strip string literals so SECURITY DEFINER inside a COMMENT ON does not flag.
  if (lines.some(line => SECURITY_DEFINER.test(line.replace(/'[^']*'/g, ''))) && !any(SEARCH_PATH)) {
    warning('Has SECURITY DEFINER without SET search_path.');
  }
  if (any(CUSTOMER_NAME)) warning("References 'customer_name' — verify this is a joined alias, not a direct column.");
  return findings;
}

function main() {
  const idempotencyOnly = process.argv.includes('--idempotency-only');
  const files = readFileSync(0, 'utf8').split(/\r?\n/).filter(Boolean);
  if (files.length === 0) throw new Error('no migration files were given to scan');
  const counts = { VIOLATION: 0, WARNING: 0 };
  const report = [];
  for (const file of files) {
    for (const { level, lines } of scanMigration(file, readFileSync(file, 'latin1'), { idempotencyOnly })) {
      counts[level] += 1;
      report.push(`${level}: ${file}`, ...lines.map(line => `  ${line}`), '');
    }
  }
  report.push(`COUNTS ${counts.VIOLATION} ${counts.WARNING}`);
  process.stdout.write(`${report.join('\n')}\n`);
}

// Node 24 says whether this file is the command; an older Node does not, so there the real paths are compared.
const isCommand = import.meta.main ?? Boolean(process.argv[1] && existsSync(process.argv[1]) && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(process.argv[1]));
if (isCommand) main();
