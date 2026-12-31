import type { BlendOnlyAcres, HeldPass } from './fieldSeasonReportsApi';
import { acresText, exactAcres, fieldText, nameText, reportDate, serviceText, shortId } from './fieldSeasonReportFormatting';

// Words for the acres get_field_season_acres_report keeps out of the totals. The database decides which and why.

export interface LeftOutGroup {
  title: string;
  help: string;
  /** True when acres already in the totals may be the same ones: nothing on the record says. */
  maybeCounted: boolean;
  entries: (HeldPass | BlendOnlyAcres)[];
  lines: { text: string; acres: number }[];
}

const passText = (p: HeldPass) => [
  p.job_number, nameText(p.customer_name), fieldText(p), reportDate(p.application_date), serviceText(p),
  p.may_repeat && 'may repeat another pass',
  p.completed_acres_in_totals > 0 && `${acresText(p.completed_acres_in_totals)} ac from Complete Job in the totals beside it`,
].filter(Boolean).join(' · ');
const passLines = (passes: HeldPass[]) => passes.map((p) => ({ text: passText(p), acres: p.acres }));

const ticketLines = (tickets: BlendOnlyAcres[]) => tickets.map((t) => ({
  text: [t.record_number, t.job_number, nameText(t.customer_name), fieldText(t), reportDate(t.application_date), serviceText(t)].filter(Boolean).join(' · '), acres: t.acres,
}));

/** Held passes and blend ticket acres, by what the office would do about them. */
export function leftOutGroups(held: HeldPass[], blendOnly: BlendOnlyAcres[]): LeftOutGroup[] {
  const passes = (reason: HeldPass['reason']) => held.filter((p) => p.reason === reason && p.completed_acres_in_totals === 0);
  const tickets = (reason: BlendOnlyAcres['reason']) => blendOnly.filter((t) => t.reason === reason);
  const [open, correcting, repeats, unnamed] = [passes('job_open'), passes('being_corrected'), passes('possible_repeat'), passes('no_field')];
  const besideCompleteJob = held.filter((p) => p.completed_acres_in_totals > 0);
  return [
    { title: 'Job not finished', maybeCounted: false, entries: open, lines: passLines(open),
      help: 'Logged on jobs the office has not finished yet. They count once the job is finished.' },
    { title: 'Job being corrected', maybeCounted: false, entries: correcting, lines: passLines(correcting),
      help: 'These jobs were reopened for a correction. They count again once the correction is finished.' },
    { title: 'May repeat another pass', maybeCounted: false, entries: repeats, lines: passLines(repeats),
      help: 'Another pass has the same job, field and day, and the job was finished without anyone saying if both are real. Check these with the crew.' },
    { title: 'No field named', maybeCounted: false, entries: unnamed, lines: passLines(unnamed),
      help: 'The job was finished with its acres by field, and these name none.' },
    { title: 'Filed from a blend ticket', maybeCounted: false, entries: tickets('ticket_only'), lines: ticketLines(tickets('ticket_only')),
      help: 'A ticket says what was mixed, not what was sprayed. Its acres are in no total.' },
    { title: 'Beside Complete Job acres', maybeCounted: true, entries: besideCompleteJob, lines: passLines(besideCompleteJob),
      help: 'The totals use the acres these jobs were finished with. These entries may be the same acres: they name no field, or may be repeats.' },
    { title: 'Blend tickets that may match their job', maybeCounted: true, entries: tickets('may_be_job_acres'), lines: ticketLines(tickets('may_be_job_acres')),
      help: 'The job has acres in the totals. They or the ticket name no field, so these may be the same acres.' },
  ].filter((group) => group.entries.length > 0);
}

export const entriesOf = (groups: LeftOutGroup[], maybeCounted: boolean) => groups.filter((g) => g.maybeCounted === maybeCounted).flatMap((g) => g.entries);

/** One spreadsheet line per pass or ticket. Its exact acres have columns of their own, so no total picks them up. */
export const leftOutCsv = (groups: LeftOutGroup[]): Record<string, string>[] => groups.flatMap((group) => group.entries.map((e) => {
  const pass = 'record_id' in e ? e : null;
  return {
    date: `Not in totals: ${group.title.toLowerCase()}`,
    job: e.job_number ?? '',
    grower: `${e.job_number === null ? 'Ticket' : 'Job'} for ${nameText(e.customer_name)}`,
    field: `${fieldText(e)} · ${reportDate(e.application_date)}`,
    pass: 'record_number' in e ? e.record_number : shortId(e.record_id),
    service: serviceText(e),
    [group.maybeCounted ? 'maybe' : 'missing']: exactAcres(e.acres),
    repeat: pass?.may_repeat ? 'Yes' : '',
    completed: pass && pass.completed_acres_in_totals > 0 ? exactAcres(pass.completed_acres_in_totals) : '',
  };
}));
