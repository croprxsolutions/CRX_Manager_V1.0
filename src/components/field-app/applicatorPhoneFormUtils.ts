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

export function formatSegmentAcres(segments: SegmentInput[]): string | null {
  const values = segments.map((segment) => Number(segment.acres)).filter((value) => Number.isFinite(value));
  if (values.length === 0 || values.length !== segments.length || segments.some((segment) => segment.acres.trim() === '')) return null;
  return values.reduce((sum, value) => sum + value, 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** Names one exact load choice (load, revision, observed revision, rig); a changed choice no longer matches. */
export function choiceKey(choice: ApplicatorLoadChoice): string {
  return [choice.loadId, choice.revisionId, choice.observedRevisionId, choice.vehicleId].join(':');
}

function pickedChoice(segment: SegmentInput, loadChoices: ApplicatorLoadChoice[]): ApplicatorLoadChoice | undefined {
  return segment.choiceKey === '' ? undefined : loadChoices.find((choice) => choiceKey(choice) === segment.choiceKey);
}

/** One tank can appear only once per entry, or its gallons and mix could be filed for another tank's acres. */
export function hasRepeatedLoad(segments: SegmentInput[]): boolean {
  // choiceKey starts with the load id, so two revisions of one physical load also count as a repeat.
  const picked = segments.map((segment) => segment.choiceKey.split(':')[0]).filter((loadId) => loadId !== '');
  return new Set(picked).size !== picked.length;
}

/** One work entry is one rig (the save refuses a mix), so the form says so before Save. */
export function hasMixedRigs(segments: SegmentInput[], loadChoices: ApplicatorLoadChoice[]): boolean {
  const rigs = segments.flatMap((segment) => {
    const choice = pickedChoice(segment, loadChoices);
    return choice ? [choice.vehicleId] : [];
  });
  return new Set(rigs).size > 1;
}

// Both are local datetime-input values (same format), so they compare as text.
export function isFinishBeforeStart(startedAt: string, finishedAt: string): boolean {
  return startedAt !== '' && finishedAt !== '' && finishedAt <= startedAt;
}

export function areSegmentsReady(segments: SegmentInput[], loadChoices: ApplicatorLoadChoice[]): boolean {
  return segments.length > 0 && !hasRepeatedLoad(segments) && !hasMixedRigs(segments, loadChoices) && segments.every((segment) => {
    const acres = Number(segment.acres);
    return Boolean(pickedChoice(segment, loadChoices))
      && segment.acres.trim() !== '' && Number.isFinite(acres) && acres > 0;
  });
}

export function getSegmentDrafts(segments: SegmentInput[], loadChoices: ApplicatorLoadChoice[]): WorkEntrySegmentDraft[] {
  return segments.flatMap((segment) => {
    const choice = pickedChoice(segment, loadChoices);
    return choice ? [{ loadId: choice.loadId, revisionId: choice.revisionId, observedRevisionId: choice.observedRevisionId,
      vehicleId: choice.vehicleId, acres: segment.acres }] : [];
  });
}
