#!/usr/bin/env node
/**
 * Send the full detail of every failing health check to Sentry, the private place for it
 * (Mason, 2026-12-24). The public GitHub log shows counts only (run-sweeps --quiet); this sends
 * the rows, violation keys and error text, which only the Sentry team can read.
 *
 * One Sentry event per failing check, grouped by target and check name, so a check that keeps
 * failing stays one issue with a history. The full result of that check rides along as an
 * attachment; the event's extra data holds the first EXTRA_ROWS violations.
 *
 * Usage: SENTRY_DSN=... node sentry-report.mjs <report.json> --target live|staging [--run-url <url>]
 * With no report file (the run stopped early), it sends one event saying so.
 * Prints only how many events were sent, never the DSN or the data. Exit 0 sent (or nothing to
 * send), 1 a send failed, 2 bad input.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXTRA_ROWS = 25;
const TARGETS = new Set(['live', 'staging']);

/** The envelope URL and auth header from a DSN (https://<key>@<host>/<project id>). */
export function parseDsn(dsn) {
  let url;
  try { url = new URL(dsn); } catch { throw new TypeError('SENTRY_DSN is not a valid URL.'); }
  const projectId = url.pathname.replace(/^\/+|\/+$/g, '');
  if (url.protocol !== 'https:' || !url.username || !/^\d+$/.test(projectId)) {
    throw new TypeError('SENTRY_DSN is not a Sentry DSN.');
  }
  return {
    endpoint: `https://${url.host}/api/${projectId}/envelope/`,
    auth: `Sentry sentry_version=7, sentry_key=${url.username}, sentry_client=crx-db-health/1.0`,
  };
}

/** The Sentry events for a report: one per check that did not pass. */
export function eventsFor(report, target, runUrl) {
  const base = { level: 'error', platform: 'other', logger: 'db-health-checks', environment: `db-health-${target}` };
  if (!report) {
    return [{ ...base, message: { formatted: `Health checks on ${target} stopped before finishing` },
      fingerprint: ['db-health-check', target, 'run-stopped'], tags: { target, check: 'run-stopped' },
      extra: { run_url: runUrl ?? null }, attachment: null }];
  }
  return (report.summary ?? []).filter((item) => item.status !== 'PASS').map((item) => ({
    ...base,
    message: { formatted: `Health check ${item.status === 'ERROR' ? 'errored' : 'failed'} on ${target}: ${item.predicate}` },
    fingerprint: ['db-health-check', target, item.predicate],
    tags: { target, check: item.predicate, status: item.status },
    extra: {
      run_url: runUrl ?? null,
      unallowlisted: item.violations?.length ?? null,
      total_rows: item.total_rows ?? null,
      allowlisted: item.allowlisted ?? null,
      error: item.error ?? null,
      first_violations: (item.violations ?? []).slice(0, EXTRA_ROWS),
      complete_run: report.complete ?? null,
    },
    attachment: { filename: `${item.predicate}.json`, data: JSON.stringify(item) },
  }));
}

/** A Sentry envelope: the event, then its attachment when there is one. */
export function envelopeFor(event, now = new Date()) {
  const { attachment, ...body } = event;
  const payload = { ...body, event_id: randomUUID().replace(/-/g, ''), timestamp: now.getTime() / 1000 };
  const lines = [JSON.stringify({ event_id: payload.event_id, sent_at: now.toISOString() }),
    JSON.stringify({ type: 'event' }), JSON.stringify(payload)];
  if (attachment) {
    const bytes = Buffer.byteLength(attachment.data);
    lines.push(JSON.stringify({ type: 'attachment', length: bytes, filename: attachment.filename,
      content_type: 'application/json' }), attachment.data);
  }
  return `${lines.join('\n')}\n`;
}

async function main(argv) {
  const file = argv[0];
  const target = argv.includes('--target') ? argv[argv.indexOf('--target') + 1] : null;
  const runUrl = argv.includes('--run-url') ? argv[argv.indexOf('--run-url') + 1] : null;
  if (!file || file.startsWith('--') || !TARGETS.has(target)) {
    console.error('Usage: sentry-report.mjs <report.json> --target live|staging [--run-url <url>]');
    return 2;
  }
  if (!process.env.SENTRY_DSN) {
    console.error('sentry-report: SENTRY_DSN is not set, so the details were not sent.');
    return 1;
  }
  let dsn;
  try { dsn = parseDsn(process.env.SENTRY_DSN); } catch (error) {
    console.error(`sentry-report: ${error.message}`);
    return 1;
  }
  let report = null;
  if (existsSync(file)) {
    try { report = JSON.parse(readFileSync(file, 'utf8')); } catch {
      console.error('sentry-report: the report file could not be read.');
      return 2;
    }
  }
  const events = eventsFor(report, target, runUrl);
  let failedSends = 0;
  for (const event of events) {
    try {
      const res = await fetch(dsn.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-sentry-envelope', 'X-Sentry-Auth': dsn.auth },
        body: envelopeFor(event),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) failedSends += 1;
    } catch {
      failedSends += 1;
    }
  }
  console.log(`Sent ${events.length - failedSends} of ${events.length} failing-check event(s) to Sentry (environment db-health-${target}).`);
  return failedSends === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
