import type { WorkEntryWeatherDraft } from './applicatorPhoneApi';
import type { SegmentInput, TappedTime } from './applicatorPhoneFormUtils';

/** The unsaved work entry kept on the phone (useFormDraft), restored when the applicator reopens the field. */
export interface WorkEntrySnapshot {
  startedAt: string;
  finishedAt: string;
  startedNow: TappedTime | null;
  finishedNow: TappedTime | null;
  weather: WorkEntryWeatherDraft;
  notes: string;
  pauseField: boolean;
  acresLeft: string;
  resumeNote: string;
  restrictedUseValues: Record<string, string>;
  crewMemberIds: string[];
  noCrew: boolean;
  segments: SegmentInput[];
  gaugeOutcome: string;
  gallonsLeft: string;
  carrierRateGpa: string;
}

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

function tapped(value: unknown): TappedTime | null {
  return isRow(value) && typeof value.local === 'string' && typeof value.iso === 'string' && !Number.isNaN(Date.parse(value.iso))
    ? { local: value.local, iso: value.iso } : null;
}

function texts(value: unknown): Record<string, string> {
  return isRow(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
}

/** Storage is outside the app's control (an older build, a hand edit), so every field is checked; anything unusable is dropped. */
export function readWorkEntrySnapshot(stored: unknown): WorkEntrySnapshot | null {
  if (!isRow(stored)) return null;
  const weather = texts(stored.weather);
  // One tank per entry (Mason 2026-12-07).
  const segment = Array.isArray(stored.segments) && isRow(stored.segments[0]) ? stored.segments[0] : {};
  return {
    startedAt: text(stored.startedAt),
    finishedAt: text(stored.finishedAt),
    startedNow: tapped(stored.startedNow),
    finishedNow: tapped(stored.finishedNow),
    weather: { windSpeedMph: weather.windSpeedMph ?? '', windDirection: weather.windDirection ?? '', temperatureF: weather.temperatureF ?? '', humidityPercent: weather.humidityPercent ?? '' },
    notes: text(stored.notes),
    pauseField: stored.pauseField === true,
    acresLeft: text(stored.acresLeft),
    resumeNote: text(stored.resumeNote),
    restrictedUseValues: texts(stored.restrictedUseValues),
    crewMemberIds: Array.isArray(stored.crewMemberIds) ? stored.crewMemberIds.filter((id): id is string => typeof id === 'string') : [],
    noCrew: stored.noCrew === true,
    segments: [{ choiceKey: text(segment.choiceKey), acres: text(segment.acres) }],
    gaugeOutcome: text(stored.gaugeOutcome),
    gallonsLeft: text(stored.gallonsLeft),
    carrierRateGpa: text(stored.carrierRateGpa),
  };
}

/** Nothing typed or picked yet (the planned rate prefill does not count), so there is nothing to keep. */
export function isBlankSnapshot(snapshot: WorkEntrySnapshot, plannedRate: number | null): boolean {
  const texts = [
    snapshot.startedAt, snapshot.finishedAt, snapshot.notes, snapshot.acresLeft, snapshot.resumeNote, snapshot.gaugeOutcome,
    snapshot.gallonsLeft, ...Object.values(snapshot.weather), ...Object.values(snapshot.restrictedUseValues),
    ...snapshot.segments.flatMap((segment) => [segment.choiceKey, segment.acres]),
  ];
  return texts.every((value) => value.trim() === '') && !snapshot.pauseField && !snapshot.noCrew
    && snapshot.crewMemberIds.length === 0 && snapshot.carrierRateGpa === (plannedRate === null ? '' : String(plannedRate));
}

/**
 * A save that went out and was not confirmed: its receipt key and the exact payload sent. Kept on the phone so a
 * reload retries with the same key and the server returns the first save instead of filing a second pass.
 */
export interface PendingWorkEntrySave<D> {
  scope: string;
  key: string;
  draft: D;
}

const pendingStorageKey = (draftKey: string) => `crx_form_draft_${draftKey}:pending-save`;

export function readPendingSave<D>(draftKey: string, ttlMs: number, now = Date.now()): PendingWorkEntrySave<D> | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(pendingStorageKey(draftKey)) ?? 'null');
    if (!isRow(stored) || typeof stored.savedAt !== 'number' || now - stored.savedAt > ttlMs) return null;
    if (typeof stored.scope !== 'string' || typeof stored.key !== 'string' || !isRow(stored.draft)) return null;
    return { scope: stored.scope, key: stored.key, draft: stored.draft as D };
  } catch {
    return null;
  }
}

export function writePendingSave<D>(draftKey: string, pending: PendingWorkEntrySave<D>): void {
  try {
    localStorage.setItem(pendingStorageKey(draftKey), JSON.stringify({ ...pending, savedAt: Date.now() }));
  } catch {
    // Storage full or blocked: the in-memory retry still covers a retry without a reload.
  }
}

export function clearPendingSave(draftKey: string): void {
  try {
    localStorage.removeItem(pendingStorageKey(draftKey));
  } catch {
    // Nothing kept to clear.
  }
}
