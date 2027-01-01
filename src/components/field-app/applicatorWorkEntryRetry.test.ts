import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOT_SAVED_REFUSALS, provesNotSaved, readUnansweredSave } from './applicatorWorkEntryRetry';

const tank = {
  loadId: 'load-1', revisionId: 'rev-1', observedRevisionId: 'rev-1', vehicleId: null, acres: '18',
  tankGallons: 400, savedLeftoverGallons: null, mixedAt: null,
};
const sent = {
  jobId: 'job-1', fieldId: 'field-1', applicatorId: 'applicator-1', startedAt: '2026-11-25T10:00', finishedAt: '',
  startedNow: { local: '2026-11-25T10:00', iso: '2026-11-25T16:00:00.000Z' }, finishedNow: null, segments: [tank], gauge: null,
  weather: { windSpeedMph: '', windDirection: '', temperatureF: '', humidityPercent: '' }, restrictedUseValues: {}, notes: '',
  pause: null, carrierRateGpa: '10', crewMemberIds: ['member-1'],
};
const form = {
  startedAt: sent.startedAt, finishedAt: '', startedNow: sent.startedNow, finishedNow: null, weather: sent.weather, notes: '', pauseField: false,
  acresLeft: '', resumeNote: '', restrictedUseValues: {}, crewMemberIds: ['member-1'], noCrew: false,
  segments: [{ choiceKey: 'load-1:rev-1:rev-1:', acres: '18' }], gaugeOutcome: 'not_finished', gallonsLeft: '', carrierRateGpa: '10', timeZone: 'America/Chicago',
};
const save = {
  key: 'field_app_work_entry:applicator-1:uuid', sentAt: Date.parse('2026-11-25T18:00:00.000Z'), sent, form, names: { 'load-1': 'Load 1' },
};

describe('readUnansweredSave', () => {
  const read = (value: unknown) => readUnansweredSave(JSON.stringify(value), 'applicator-1:job-1:field-1');

  it('keeps a whole request, with or without the optional tank and finish details', () => {
    const full = {
      ...save,
      sent: {
        ...sent,
        finishedAt: '2026-11-25T11:00', finishedNow: { local: '2026-11-25T11:00', iso: '2026-11-25T17:00:00.000Z' },
        segments: [{ ...tank, savedLeftoverGallons: 50, savedFinish: { current: false, words: 'ran dry' } }],
        gauge: { disposition: 'to_tote', gallonsLeft: '20' },
        pause: { acresLeft: '4', resumeNote: '' },
      },
    };
    expect(read(save)).toEqual(save);
    expect(read(full)).toEqual(full);
  });

  it('judges the times by when it was sent, so a phone clock set back later does not drop it', () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-24T00:00:00.000Z') });
    try {
      expect(read(save)).toEqual(save);
    } finally {
      vi.useRealTimers();
    }
  });

  const withSent = (patch: object) => ({ ...save, sent: { ...sent, ...patch } });
  const withTank = (patch: object) => withSent({ segments: [{ ...tank, ...patch }] });
  it.each([
    ['nothing in it', null],
    ['a list', [save]],
    ['a blank key', { ...save, key: ' ' }],
    ['no time sent', { ...save, sentAt: 'today' }],
    ['no names', { ...save, names: undefined }],
    ['no request', { ...save, sent: undefined }],
    ['another field', withSent({ fieldId: 'field-9' })],
    ['two tanks', withSent({ segments: [tank, tank] })],
    ['no tank', withSent({ segments: [] })],
    ['no tank size', withTank({ tankGallons: null })],
    ['gallons as text', withTank({ tankGallons: '400' })],
    ['a blank load', withTank({ loadId: '' })],
    ['no acres', withTank({ acres: '' })],
    ['more than the tank held', withTank({ acres: '90' })],
    ['an unknown finish', withSent({ gauge: { disposition: 'poured_out', gallonsLeft: '1' } })],
    ['no gallons left on a carried tank', withSent({ gauge: { disposition: 'carried', gallonsLeft: '' } })],
    ['no gallons left in a tote', withSent({ gauge: { disposition: 'to_tote', gallonsLeft: '0' } })],
    ['no acres left on a paused field', withSent({ pause: { acresLeft: ' ', resumeNote: '' } })],
    ['no exact start time', withSent({ startedNow: null })],
    ['a start time that is not the one shown', withSent({ startedAt: '2026-11-25T09:00' })],
    ['no start time', withSent({ startedAt: '', startedNow: { local: '', iso: 'x' } })],
    ['a broken time', withSent({ startedNow: { local: '2026-11-25T10:00', iso: 'x' } })],
    ['no exact finish time', withSent({ finishedAt: '2026-11-25T11:00' })],
    ['a rate of zero', withSent({ carrierRateGpa: '0' })],
    ['no weather', withSent({ weather: null })],
    ['a crew id that is not text', withSent({ crewMemberIds: [1] })],
    ['crew that is not a list', withSent({ crewMemberIds: 'member-1' })],
    ['a restricted-use answer that is not text', withSent({ restrictedUseValues: { a: 1 } })],
  ])('drops a request with %s', (_what, broken) => {
    expect(read(broken)).toBeNull();
  });

  it.each([['missing', undefined], ['empty', {}], ['a list', [form]], ['misshapen', { ...form, startedAt: 5 }]])('keeps the request without a form that is %s', (_what, broken) => {
    expect(read({ ...save, form: broken })).toEqual({ ...save, form: null });
  });

  it('drops what is not JSON', () => {
    expect(readUnansweredSave('{', 'applicator-1:job-1:field-1')).toBeNull();
  });
});

describe('provesNotSaved', () => {
  const refusal = (message: string, code = 'P0001') => ({ code, message });

  // These are raised before the database looks for the first try's receipt, or both before and after it.
  it.each([
    'FIELD_PASS_APPLICATOR_SCOPE', 'FIELD_PASS_APPLICATOR_INVALID', 'FIELD_PASS_RUP_INVALID', 'FIELD_PASS_CHANGED',
    'FIELD_PASS_INVALID', 'FIELD_PASS_TIME_INVALID', 'FIELD_PASS_ACRES_INVALID', 'FIELD_PASS_RATE_INVALID',
    'FIELD_PASS_SEGMENTS_INVALID', 'FIELD_WORK_ACCESS', 'FIELD_WORK_SCOPE', 'FIELD_WORK_SCOPE_EXPIRED', 'FIELD_WORK_JOB_NOT_FOUND',
    'FIELD_WORK_IDEMPOTENCY_REUSED', 'FIELD_WORK_NUMBER_INVALID',
  ])('keeps the request after %s', (code) => {
    expect(provesNotSaved(refusal(`${code}: words`))).toBe(false);
  });

  it('keeps it for anything that is not a database refusal', () => {
    expect(provesNotSaved(new Error('FIELD_LOAD_CHANGED: words'))).toBe(false);
    expect(provesNotSaved(refusal('FIELD_LOAD_CHANGED: words', '42501'))).toBe(false);
    expect(provesNotSaved(null)).toBe(false);
  });

  it.each(NOT_SAVED_REFUSALS)('drops it after %s', (code) => {
    expect(provesNotSaved(refusal(`${code}: words`))).toBe(true);
  });

  /** SQL is read in lower case, so neither a function nor a refusal is missed for its letter case. */
  const refusals = NOT_SAVED_REFUSALS.map((code) => code.toLowerCase());
  const JOB_CLOSED = 'field_work_job_closed';

  /** The body of a function in the newest of these migrations that writes it. */
  function newestBody(migrations: string[], name: string): string {
    const start = new RegExp(`create\\s+(or\\s+replace\\s+)?function\\s+public\\.${name}\\s*\\(`);
    const newest = migrations.map((sql) => sql.toLowerCase()).filter((sql) => start.test(sql)).pop()!;
    return newest.slice(newest.search(start)).split('$function$')[1];
  }
  const folder = 'supabase/migrations';
  const migrations = readdirSync(folder).filter((file) => file.endsWith('.sql')).sort().map((file) => readFileSync(`${folder}/${file}`, 'utf8'));

  /** The listed refusals a save raises before its last receipt lookup, so also without having looked. */
  function raisedEarly(body: string): string[] {
    const beforeLookup = body.slice(0, body.lastIndexOf('public._field_work_receipt('));
    return refusals.filter((code) => beforeLookup.includes(`'${code}:`));
  }

  it('lists only refusals the newest save raises solely after its last receipt lookup', () => {
    const body = newestBody(migrations, 'save_field_work_pass');
    const lastLookup = body.lastIndexOf('public._field_work_receipt(');
    expect(lastLookup).toBeGreaterThan(0);
    expect(raisedEarly(body)).toEqual([]);
    // Each is really raised there, or for a closed job by _field_work_assert_access, checked below.
    expect(refusals.filter((code) => code !== JOB_CLOSED && !body.includes(`'${code}:`))).toEqual([]);
    // And none is missing: every other refusal raised only after that lookup is about editing a saved pass, which the phone never does.
    const codes = (sql: string) => new Set([...sql.matchAll(/'(field_[a-z_]+):/g)].map(([, code]) => code));
    const before = codes(body.slice(0, lastLookup));
    expect([...codes(body.slice(lastLookup))].filter((code) => !before.has(code) && !refusals.includes(code)).sort())
      .toEqual(['field_pass_editor', 'field_pass_not_found', 'field_pass_removed']);
    // Before the lookup the save asks that helper only for read access.
    const early = [...body.slice(0, lastLookup).matchAll(/_field_work_assert_access\(([^)]*)\)/g)].map(([, given]) => given.split(',').pop()!.trim());
    expect(early.length).toBeGreaterThan(0);
    expect(new Set(early)).toEqual(new Set(['false']));
  });

  it('would notice a job-closed refusal raised before the lookup, also in a migration written in lower case', () => {
    const older = "CREATE OR REPLACE FUNCTION public.save_field_work_pass() AS $function$ x := public._field_work_receipt(k); $function$";
    const newer = "create or replace function public.save_field_work_pass() as $function$ raise exception 'FIELD_WORK_JOB_CLOSED: x'; x := public._field_work_receipt(k); $function$";
    expect(raisedEarly(newestBody([older], 'save_field_work_pass'))).toEqual([]);
    expect(raisedEarly(newestBody([older, newer], 'save_field_work_pass'))).toEqual([JOB_CLOSED]);
  });

  /** The IF conditions around each raise of a refusal, outermost first. */
  function conditionsAround(body: string, code: string): string[][] {
    const found: string[][] = [];
    const open: string[] = [];
    const tokens = new RegExp(`--[^\\n]*|\\bend if\\b|\\b(els)?if\\b([\\s\\S]*?)\\bthen\\b|\\belse\\b|'${code}:`, 'g');
    for (const [token, elsif, condition] of body.matchAll(tokens)) {
      if (token.startsWith('--')) continue;
      if (token === 'end if') open.pop();
      else if (token === 'else') open[open.length - 1] = 'else';
      else if (condition === undefined) found.push([...open]);
      else if (elsif) open[open.length - 1] = condition.trim();
      else open.push(condition.trim());
    }
    return found;
  }
  // The helper's write-only branches read "p_write" or "p_write AND (...)"; anything else could also run for a read.
  const isWriteOnly = (condition: string) => /^p_write( and \([\s\S]*\))?$/.test(condition);

  it('has the access check raise the job-closed refusal only for a write', () => {
    const body = newestBody(migrations, '_field_work_assert_access');
    const raises = conditionsAround(body, JOB_CLOSED);
    expect(raises.length).toBeGreaterThan(0);
    expect(raises.filter((conditions) => !conditions.some(isWriteOnly))).toEqual([]);
    // No other listed refusal comes from it.
    expect(refusals.filter((code) => code !== JOB_CLOSED && body.includes(`'${code}:`))).toEqual([]);
  });

  it('would notice the job-closed refusal moving to a read', () => {
    const raise = "if v_job.status = 'completed' then raise exception 'field_work_job_closed: x'; end if;";
    const writeOnly = (body: string) => conditionsAround(body, JOB_CLOSED).every((conditions) => conditions.some(isWriteOnly));
    expect(writeOnly(`if p_write then ${raise} end if;`)).toBe(true);
    expect(writeOnly(`if p_write then null; end if; ${raise}`)).toBe(false);
    expect(writeOnly(`if p_write then null; else ${raise} end if;`)).toBe(false);
    expect(writeOnly(`if not p_write then ${raise} end if;`)).toBe(false);
  });
});
