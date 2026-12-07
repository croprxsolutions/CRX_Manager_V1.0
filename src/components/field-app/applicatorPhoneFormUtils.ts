import type {
  ApplicatorLoadChoice,
  WorkEntrySegmentDraft,
} from './applicatorPhoneApi';

export interface SegmentInput {
  /** choiceKey() of the picked load, never its list position: a re-read list can reorder. */
  choiceKey: string;
  acres: string;
}

export type ResourceState = 'loading' | 'ready' | 'pending' | 'failed';

export function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function centralSprayDate(dateTimeValue: string): string | null {
  if (!dateTimeValue) return null;
  const instant = new Date(dateTimeValue);
  if (Number.isNaN(instant.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function formatDate(date: string): string {
  const [year, month, day] = date.split('-');
  return year && month && day ? `${month}/${day}/${year}` : date;
}

export function helperFor(state: ResourceState, readyText: string, pendingText: string, failedText: string): string {
  if (state === 'ready') return readyText;
  if (state === 'pending') return pendingText;
  if (state === 'failed') return failedText;
  return 'Loading…';
}

export function choiceKey(choice: ApplicatorLoadChoice): string {
  return [choice.loadId, choice.revisionId, choice.observedRevisionId, choice.vehicleId].join(':');
}

function pickedChoice(segment: SegmentInput, loadChoices: ApplicatorLoadChoice[]): ApplicatorLoadChoice | undefined {
  return segment.choiceKey === '' ? undefined : loadChoices.find((choice) => choiceKey(choice) === segment.choiceKey);
}

// Both are local datetime-input values (same format), so they compare as text.
export function isFinishBeforeStart(startedAt: string, finishedAt: string): boolean {
  return startedAt !== '' && finishedAt !== '' && finishedAt < startedAt;
}

const FUTURE_TIME_MESSAGE = 'The start or finish time is in the future. Enter when you sprayed.';

// Work is logged after it happens; five minutes covers a phone clock running a little fast.
function isFutureTime(value: string, now = new Date()): boolean {
  return value !== '' && value > localDateTimeValue(new Date(now.getTime() + 5 * 60_000));
}

// A pass cannot start before its tank was mixed; its date also sets first-spray pricing.
function isBeforeMixed(startedAt: string, mixedAt: string | null): boolean {
  if (startedAt === '' || mixedAt === null) return false;
  const mixed = new Date(mixedAt);
  mixed.setSeconds(0, 0);
  return !Number.isNaN(mixed.getTime()) && startedAt < localDateTimeValue(mixed);
}

export function timingProblem(startedAt: string, finishedAt: string, mixedAt: string | null = null): string | null {
  if (isFinishBeforeStart(startedAt, finishedAt)) return 'The finish time is before the start time.';
  if (isBeforeMixed(startedAt, mixedAt)) return `This tank was mixed at ${new Date(mixedAt as string).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}. The start time must be after that.`;
  return isFutureTime(startedAt) || isFutureTime(finishedAt) ? FUTURE_TIME_MESSAGE : null;
}

export function areSegmentsReady(segments: SegmentInput[], loadChoices: ApplicatorLoadChoice[]): boolean {
  // One tank per entry (Mason 2026-12-07).
  return segments.length === 1 && segments.every((segment) => {
    const acres = Number(segment.acres);
    return Boolean(pickedChoice(segment, loadChoices))
      && segment.acres.trim() !== '' && Number.isFinite(acres) && acres > 0;
  });
}

export function getSegmentDrafts(segments: SegmentInput[], loadChoices: ApplicatorLoadChoice[]): WorkEntrySegmentDraft[] {
  return segments.flatMap((segment) => {
    const choice = pickedChoice(segment, loadChoices);
    return choice ? [{ loadId: choice.loadId, revisionId: choice.revisionId, observedRevisionId: choice.observedRevisionId,
      vehicleId: choice.vehicleId, acres: segment.acres, tankGallons: choice.tankGallons,
      savedLeftoverGallons: choice.savedLeftoverGallons, tankSizeProblem: choice.tankSizeProblem, mixedAt: choice.mixedAt }] : [];
  });
}
