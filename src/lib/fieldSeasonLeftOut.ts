import type { BlendOnlyAcres, HeldPass } from './fieldSeasonReportsApi';
import { acresText, exactAcres, fieldText, nameText, reportDate, serviceText, shortId } from './fieldSeasonReportFormatting';

// Words for the acres get_field_season_acres_report keeps out of the totals. The database decides which and why.

export interface LeftOutGroup {
  title: string;
  help: string;
  /**
   * waiting: in no total yet. maybe: acres already in the totals may be the same ones, and nothing on the record says. replaced: the
   * job was finished with fewer acres, and those are in the totals.
   */
  state: 'waiting' | 'maybe' | 'replaced';
  entries: (HeldPass | BlendOnlyAcres)[];
  lines: { text: string; acres: number }[];
}

const passText = (p: HeldPass) => [
  p.record_number, p.job_number, nameText(p.customer_name), fieldText(p), reportDate(p.application_date), serviceText(p),
  p.may_repeat && 'may repeat another pass',
  p.reason === 'office_filed_less' ? `finished with ${acresText(p.completed_acres_in_totals)} ac`
    : p.completed_acres_in_totals > 0 && `${acresText(p.completed_acres_in_totals)} ac from Complete Job in the totals beside it`,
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
  const filedLess = held.filter((p) => p.reason === 'office_filed_less');
  const besideCompleteJob = held.filter((p) => p.completed_acres_in_totals > 0 && p.reason !== 'office_filed_less');
  const groups: LeftOutGroup[] = [
    { title: 'Job not finished', state: 'waiting', entries: open, lines: passLines(open),
      help: 'Logged on jobs the office has not finished yet. They count once the job is finished, unless they may repeat another pass.' },
    { title: 'Job being corrected', state: 'waiting', entries: correcting, lines: passLines(correcting),
      help: 'These jobs were reopened for a correction. They count again once the correction is finished.' },
    { title: 'May repeat another pass', state: 'waiting', entries: repeats, lines: passLines(repeats),
      help: 'Another pass has the same job, field and day, and the job was finished without anyone saying if both are real. Check these with the crew.' },
    { title: 'No field named', state: 'waiting', entries: unnamed, lines: passLines(unnamed),
      help: 'The job was finished with its acres by field, and these name none.' },
    { title: 'Filed from a blend ticket', state: 'waiting', entries: tickets('ticket_only'), lines: ticketLines(tickets('ticket_only')),
      help: 'A ticket says what was mixed, not what was sprayed. Its acres are in no total.' },
    { title: 'Beside Complete Job acres', state: 'maybe', entries: besideCompleteJob, lines: passLines(besideCompleteJob),
      help: 'The totals use the acres these jobs were finished with. These entries may be the same acres: they name no field, or may be repeats.' },
    { title: 'Blend tickets that may match their job', state: 'maybe', entries: tickets('may_be_job_acres'), lines: ticketLines(tickets('may_be_job_acres')),
      help: 'The job has acres in the totals. They or the ticket name no field, so these may be the same acres.' },
    { title: 'Finished with fewer acres', state: 'replaced', entries: filedLess, lines: passLines(filedLess),
      help: 'The crew logged more acres on these fields than the job was finished with. The totals use the acres the job was finished with, like the spray record and the bill.' },
  ];
  return groups.filter((group) => group.entries.length > 0);
}

export const entriesOf = (groups: LeftOutGroup[], state: LeftOutGroup['state']) => groups.filter((g) => g.state === state).flatMap((g) => g.entries);

/** One spreadsheet line per pass or ticket. Its exact acres have columns of their own, so no total picks them up. */
export const leftOutCsv = (groups: LeftOutGroup[]): Record<string, string>[] => groups.flatMap((group) => group.entries.map((e) => {
  const pass = 'record_id' in e ? e : null;
  return {
    date: `Not in totals: ${group.title.toLowerCase()}`,
    job: e.job_number ?? '',
    grower: `${e.job_number === null ? 'Ticket' : 'Job'} for ${nameText(e.customer_name)}`,
    field: `${fieldText(e)} · ${reportDate(e.application_date)}`,
    pass: 'record_id' in e ? e.record_number ?? shortId(e.record_id) : e.record_number,
    service: serviceText(e),
    [group.state]: exactAcres(e.acres),
    repeat: pass?.may_repeat ? 'Yes' : '',
    completed: pass && (pass.completed_acres_in_totals > 0 || pass.reason === 'office_filed_less') ? exactAcres(pass.completed_acres_in_totals) : '',
  };
}));
