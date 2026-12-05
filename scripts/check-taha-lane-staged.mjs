#!/usr/bin/env node
// WARN-ONLY commit-time notice (Mason chose warnings over blocks for commit-time checks, #3006): a staged migration
// that creates, replaces, alters, drops or grants on one of Taha's shared invoice writers (TAHA_INVOICE_WRITERS in
// .claude/hooks/taha-lane-lib.mjs) is named here, so nobody plans and reviews it for hours before the staging merge
// gate refuses it (2026-12-04). It never blocks: every outcome, a crash included, exits 0. The merge gates enforce.

import { execFileSync } from "node:child_process";

try {
  const { tahaInvoiceWritersIn } = await import("../.claude/hooks/taha-lane-lib.mjs");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = git("diff", "--cached", "--no-renames", "--name-only", "--diff-filter=ACMR", "-z")
    .split("\0").filter((file) => /^supabase\/migrations\/[^/]+\.sql$/i.test(file));
  for (const file of files) {
    const names = tahaInvoiceWritersIn(git("show", `:${file}`));
    if (names.length) {
      console.log(`⚠️  Taha's lane: ${file} re-emits ${names.join(", ")} (shared invoice writers). ` +
        "Taha's lane until 2026-12-15: ask the orchestrator or Mason before building. " +
        "The staging merge gate refuses this without Taha's Approve or Mason's override.");
    }
  }
} catch (error) {
  console.log(`⚠️  Taha-lane commit notice could not run (${error?.message ?? error}); the merge gates still check.`);
}
