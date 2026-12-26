// Every migration from this date on must have exactly one record keyed by its version,
// counted across the frozen migration-history.md and docs/reference/migrations.d/ (joined
// by readCombinedMigrationHistory): none means it was never indexed (a mention in capture
// prose does not count), two means two records exist and someone must reconcile them.
// Older rows predate the rule and hold known gaps and duplicates.
export const STRICT_INDEX_FROM = '20260915';

// migration-history.md is frozen so PRs stop colliding in it. From this date a migration's
// record may only live in docs/reference/migrations.d/, and new live captures go there too.
export const RECORDS_FROM = '20261031';
export const FROZEN_LIVE_CAPTURES = 60;

function rowVersions(history) {
  const versions = [];
  for (const raw of history.split('\n')) {
    const line = raw.replace(/\r/g, '').trim();
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length >= 3 && /^\d{8,14}$/.test(cells[1])) versions.push(cells[1]);
  }
  return versions;
}

export function frozenHistoryProblems(frozenHistory) {
  const captures = (frozenHistory.match(/^\*\*Live capture/gm) || []).length;
  return [
    ...rowVersions(frozenHistory).filter((version) => version >= RECORDS_FROM)
      .map((version) => `${version} has a row in the frozen file; move it to docs/reference/migrations.d/<migration name>.md`),
    captures > FROZEN_LIVE_CAPTURES ? `${captures - FROZEN_LIVE_CAPTURES} new live capture(s) in the frozen file; put each in its migration's record` : '',
  ].filter(Boolean);
}

// Records match migration files by exact name in both directions: a renamed migration
// cannot leave a record that vouches for nothing, and two files sharing a version cannot
// share one record.
export function recordFileProblems(recordNames, migrationFiles) {
  const stems = new Set(migrationFiles.map((name) => name.replace(/\.sql$/, '')));
  const records = new Set(recordNames.map((name) => name.replace(/\.md$/, '')));
  return {
    orphans: recordNames.filter((name) => !stems.has(name.replace(/\.md$/, ''))),
    unrecorded: migrationFiles.filter((name) => name >= RECORDS_FROM && !records.has(name.replace(/\.sql$/, ''))),
  };
}

export function migrationIndexProblems(history, migrationVersions) {
  const rowCounts = new Map();
  for (const version of rowVersions(history)) rowCounts.set(version, (rowCounts.get(version) || 0) + 1);
  const strict = migrationVersions.filter((version) => version >= STRICT_INDEX_FROM);
  return {
    checked: strict.length,
    missing: strict.filter((version) => !rowCounts.has(version)),
    duplicated: strict.filter((version) => rowCounts.get(version) > 1),
  };
}

// Migration files the history never mentions, by version or by name. The history is about
// 2 MB, so its digit runs are collected once: a version that is a whole run is certainly in
// the text. Anything else (a version inside a longer number, a legacy row that has only the
// name, a file with no version) still gets the full text search.
export function unindexedMigrations(history, migrationFiles) {
  const digitRuns = new Set(history.match(/\d{8,}/g));
  return migrationFiles.filter((filename) => {
    const base = filename.replace(/\.sql$/, '');
    const match = base.match(/^(\d{8,14})_(.+)$/);
    if (!match) return !history.includes(base);
    if (digitRuns.has(match[1])) return false;
    return !history.includes(match[1]) && !history.includes(match[2]);
  });
}

// A manual doc carries one short "Last verified" line: every re-check used to rewrite a
// long evidence paragraph there, so every PR collided on it (2026-10-29). Evidence
// goes in the PR's changelog note; a second stamp line is a merge that kept both.
export const MAX_STAMP_LINE = 200;

export function manualStampProblems(text) {
  const stamps = text.split(/\r?\n/).filter((line) => /^\*{0,2}Last verified/.test(line));
  return [
    stamps.length > 1 ? `${stamps.length} "Last verified" lines; keep one` : '',
    ...stamps.filter((line) => line.length > MAX_STAMP_LINE)
      .map((line) => `"Last verified" line is ${line.length} characters (limit ${MAX_STAMP_LINE}); move the evidence to the PR's docs/changelog.d note`),
  ].filter(Boolean);
}

export function chicagoCalendarStamp(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return `${value('year')}${value('month')}${value('day')}`;
}

// A stale stamp fails only a change whose OWN migration makes it stale: one dated after the
// stamp (any it adds or edits counts, whatever its filename date) and already due (on or before Chicago today). A bar set by the base branch's
// migrations, a future-dated migration or a docs-only change only warns (2026-11-03 and
// 2026-11-29 retros; base-set bar since Mason's 2026-12-03 retro: the PR that brought the
// due migration owns the re-stamp). CI and pre-push --freshness-only both use this.
export function freshnessEnforcedFor(changedFiles, _stampDate, todayChicago) {
  return changedFiles.some((file) => {
    const date = /^supabase\/migrations\/(\d{8})/.exec(file)?.[1];
    // A filename date is not the edit date: any due migration the change adds or edits counts as newer than the stamp.
    return date !== undefined && date <= todayChicago;
  });
}

// Files the change itself touches, from `git` (args => trimmed stdout) and the base sha CI
// passes (the PR base or push-before sha). A pull_request run checks out GitHub's merge into
// the CURRENT base tip (its first parent), while the event's base sha can be older: diffing
// from it charged #2661 with a migration another PR merged meanwhile (2026-11-29).
export function freshnessChangedFiles(git, base, eventName) {
  const pullMerge = eventName === 'pull_request' && git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length === 3;
  const from = pullMerge ? git('rev-parse', 'HEAD^1') : git('merge-base', base, 'HEAD');
  return git('diff', '--name-only', '--no-renames', from, 'HEAD').split(/\r?\n/).filter(Boolean);
}

// The bar is the newest migration that is already due (dated today or earlier, Chicago).
// Future-dated migrations do not count, and "today" alone is never the bar: otherwise
// every open PR went red at midnight Central while one sat on main (Mason, 2026-11-09).
export function manualFreshnessBoundary(migrationDates, todayChicago) {
  return migrationDates.filter((date) => date <= todayChicago).sort().at(-1);
}
