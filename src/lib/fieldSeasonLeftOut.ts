import type { BlendOnlyAcres, HeldPass } from './fieldSeasonReportsApi';
import { acresText, exactAcres, exactTotalAcres, fieldText, groupAcres, reportDate, serviceText } from './fieldSeasonReportFormatting';

// Words for the acres get_field_season_acres_report keeps out of the totals. The database decides which and why.

export interface LeftOutGroup {
  title: string;
  /** What the office can do about it, or why nothing is needed. */
  help: string;
  /** False when the same acres are already in the totals another way. */
  missing: boolean;
  entries: (HeldPass | BlendOnlyAcres)[];
  lines: { text: string; acres: number }[];
}

const passLines = (passes: HeldPass[]) => passes.map((p) => ({
  text: `${p.job_number} · ${fieldText(p)} · ${reportDate(p.application_date)} · ${serviceText(p)}`, acres: p.acres,
}));

/** Open work can be a long list, so it is one line per job. The spreadsheet has every pass. */
const jobLines = (passes: HeldPass[]) => groupAcres(passes, (p) => p.job_id, (p) => `${p.job_number} · ${p.customer_name}`)
  .map(({ label, rows }) => ({
    text: `${label} · ${rows.length} ${rows.length === 1 ? 'pass' : 'passes'}${rows.some((p) => p.may_repeat) ? ', some may be repeats' : ''}`,
    acres: Number(exactTotalAcres(rows)),
  }));

const ticketLines = (tickets: BlendOnlyAcres[]) => tickets.map((t) => ({
  text: [t.record_number, t.job_number, t.customer_name, fieldText(t), reportDate(t.application_date), serviceText(t)].filter(Boolean).join(' · '), acres: t.acres,
}));

/** Held passes and blend ticket acres, by what the office would do about them. */
export function leftOutGroups(held: HeldPass[], blendOnly: BlendOnlyAcres[]): LeftOutGroup[] {
  const open = held.filter((p) => p.reason === 'job_open');
  const correcting = held.filter((p) => p.reason === 'being_corrected');
  const doubtful = held.filter((p) => (p.reason === 'possible_repeat' || p.reason === 'no_field') && !p.completed_acres_counted);
  const repeats = doubtful.filter((p) => p.reason === 'possible_repeat');
  const unnamed = doubtful.filter((p) => p.reason === 'no_field');
  const counted = held.filter((p) => p.completed_acres_counted);
  return [
    { title: 'Job not finished', missing: true, entries: open, lines: jobLines(open),
      help: 'Logged on jobs the office has not finished yet. They count once the job is finished.' },
    { title: 'Job being corrected', missing: true, entries: correcting, lines: jobLines(correcting),
      help: 'These jobs were reopened for a correction. They count again once the correction is finished.' },
    { title: 'May repeat another pass', missing: true, entries: repeats, lines: passLines(repeats),
      help: 'Another pass has the same job, field and day, and the job was finished without anyone saying if both are real. Check these with the crew.' },
    { title: 'No field named', missing: true, entries: unnamed, lines: passLines(unnamed),
      help: 'The job was finished with its acres by field, and these name none, so they may be the same acres or more.' },
    { title: 'Filed only from a blend ticket', missing: true, entries: blendOnly, lines: ticketLines(blendOnly),
      help: 'A ticket says what was mixed for the field. No crew entry or finished job shows that field was sprayed.' },
    { title: 'Already counted from Complete Job', missing: false, entries: counted, lines: passLines(counted),
      help: 'These entries name no field or may be repeats, so the totals use the acres the job was finished with instead.' },
  ].filter((group) => group.entries.length > 0);
}

/** The acres still to settle, apart from those already in the totals another way. */
export const missingAcres = (groups: LeftOutGroup[]) => groups.filter((g) => g.missing).flatMap((g) => g.entries);

/** One spreadsheet line per pass or ticket, its acres in a column of their own so no total picks them up. */
export const leftOutCsv = (groups: LeftOutGroup[]): Record<string, string>[] => groups.flatMap((group) => group.entries.map((e) => ({
  date: `Not in totals: ${group.title.toLowerCase()}`,
  job: e.job_number ?? '',
  grower: `Job for ${e.customer_name}`,
  field: [fieldText(e), reportDate(e.application_date), ...(group.missing ? [] : [`${acresText(e.acres)} ac`])].join(' · '),
  service: serviceText(e),
  missing: group.missing ? exactAcres(e.acres) : '',
})));
