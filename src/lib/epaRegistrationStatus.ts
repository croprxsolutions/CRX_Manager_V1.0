import { useEffect, useState } from 'react';
import { assertRpcResult, supabaseUntyped } from './db';
import { parseLocalDate } from './dateUtils';
import { EPA_REGISTRATION_PATTERN } from './productBrands';
import { Sentry } from './sentry';
import { toSentryError } from './sentryError';
import type { ClearedProductLabelField } from '../types';

export const PRODUCT_LABEL_FIELD_NAMES = {
  rei_hours: 'REI hours',
  phi_days: 'PHI days',
  max_label_rate: 'maximum label rate and unit',
} satisfies Record<ClearedProductLabelField, string>;

/** Same key the database stores registrations under (`_normalize_epa_registration`). */
export function normalizeEpaRegistration(value: string | null | undefined): string | null {
  return (value ?? '').replace(/\s/g, '').toUpperCase() || null;
}

/** Legacy placeholders do not identify a label. Formatting around a valid number is immaterial. */
export function validEpaRegistration(value: string | null | undefined): string | null {
  const normalized = normalizeEpaRegistration(value);
  return normalized !== null && EPA_REGISTRATION_PATTERN.test(normalized) ? normalized : null;
}

export function replacesEpaRegistration(before: string | null | undefined, after: string | null | undefined): boolean {
  const previous = validEpaRegistration(before);
  const next = validEpaRegistration(after);
  return previous !== null && next !== null && previous !== next;
}

/** "cancelled 3/1/2025", or says the date was not recorded. */
export function cancelledOnText(cancelledOn: string | null | undefined): string {
  return cancelledOn ? `cancelled ${parseLocalDate(cancelledOn).toLocaleDateString()}` : 'cancelled (date not recorded)';
}

/** Registration number (normalized) → the date EPA cancelled it (`YYYY-MM-DD`), or null when not recorded. */
export type CancelledRegistrations = Map<string, string | null>;

/** One statement on a label about adjuvants (USE-2). Several types mean "any one of" ("none of" for do_not_use). */
export interface LabelAdjuvant {
  kind: 'required' | 'recommended' | 'do_not_use';
  adjuvant_types: string[];
  preferred?: string | null;
  when?: string | null;
  note?: string | null;
}

/** A stored registration, as `get_epa_registrations` returns it (only the fields the screens use). */
export interface RegistrationRow {
  epa_registration: string;
  registration_status: string;
  cancelled_on: string | null;
  label_url: string | null;
  /** NULL = not reviewed; [] = none on the label. */
  label_adjuvants: LabelAdjuvant[] | null;
  registration_version: number;
}

/** Registration number (normalized) → its stored row. A number with no row is absent. */
export type RegistrationRows = Map<string, RegistrationRow>;

/** The stored rows for these numbers (REG-1). Only reads. */
export async function getRegistrations(numbers: (string | null | undefined)[]): Promise<RegistrationRows> {
  const wanted = [...new Set(numbers.map(normalizeEpaRegistration).filter((n): n is string => n !== null))];
  // An empty or NULL list would ask for every registration.
  if (wanted.length === 0) return new Map();
  const { data, error } = await supabaseUntyped.rpc('get_epa_registrations', { p_numbers: wanted });
  if (error) throw error;
  const rows = assertRpcResult<RegistrationRow[]>(data, 'get_epa_registrations');
  return new Map(rows.map((r) => [r.epa_registration, r.label_adjuvants ? { ...r, label_adjuvants: r.label_adjuvants.map(asStatement) } : r]));
}

// The editor types "Other" one per line, so a stored type holding a line break must read as one line.
const oneLine = (type: string) => type.trim().replace(/\s+/g, ' ');

/** REG-1's one-type entry (`{kind, adjuvant_type, note}`, still valid in the database) read as a one-type statement; every type and the preferred one read on one line. */
function asStatement(entry: LabelAdjuvant & { adjuvant_type?: string }): LabelAdjuvant {
  if (!entry.adjuvant_types && typeof entry.adjuvant_type === 'string') {
    return { kind: entry.kind, adjuvant_types: [oneLine(entry.adjuvant_type)], note: entry.note ?? null };
  }
  if (!Array.isArray(entry.adjuvant_types) || !entry.adjuvant_types.some((t) => typeof t === 'string' && oneLine(t) !== t)) return entry;
  return {
    ...entry,
    adjuvant_types: [...new Set(entry.adjuvant_types.map(oneLine))],
    ...(typeof entry.preferred === 'string' ? { preferred: oneLine(entry.preferred) } : {}),
  };
}

const cancelledOf = (rows: RegistrationRows): CancelledRegistrations => new Map(
  [...rows.values()].filter((r) => r.registration_status === 'cancelled').map((r) => [r.epa_registration, r.cancelled_on]),
);

/** Which of these numbers are stored as cancelled (REG-1). Only reads; nothing here ever blocks a sale. */
export async function getCancelledRegistrations(numbers: (string | null | undefined)[]): Promise<CancelledRegistrations> {
  return cancelledOf(await getRegistrations(numbers));
}

export const CHECK_TIMEOUT_MS = 15_000;

/** Where the registration lookup stands for the current numbers. */
export type LookupState = 'checking' | 'done' | 'failed';
/** Where the product's brand list stands: `slow` is still loading after CHECK_TIMEOUT_MS. */
export type BrandListState = 'loading' | 'slow' | 'loaded' | 'failed';
/** What the page can say: still checking, every number checked, or some could not be checked. */
export type RegistrationCheck = 'checking' | 'complete' | 'incomplete';

/**
 * The one place that decides what the page may claim. "Complete" (so "none cancelled" when nothing
 * was found) only when the product, its whole brand list and the lookup for exactly those numbers
 * have all answered; any failure or timeout is "incomplete", never "complete".
 */
export function registrationCheck(productLoaded: boolean, brands: BrandListState, lookup: LookupState): RegistrationCheck {
  if (!productLoaded) return 'checking';
  if (lookup === 'failed' || brands === 'failed' || brands === 'slow') return 'incomplete';
  if (lookup === 'checking' || brands === 'loading') return 'checking';
  return 'complete';
}

/**
 * Loads the cancelled set for these numbers. A failed read, or none within CHECK_TIMEOUT_MS, is
 * `failed`, never "none cancelled"; a late reply still lands. An answer for other numbers is never used.
 */
export function useCancelledRegistrations(numbers: (string | null | undefined)[], refresh = ''): { cancelled: CancelledRegistrations; rows: RegistrationRows; lookup: LookupState } {
  const wanted = [...new Set(numbers.map(normalizeEpaRegistration).filter(Boolean))].sort().join('|');
  // A new `refresh` value asks again for the same numbers (a screen reload).
  const key = refresh ? `${wanted}#${refresh}` : wanted;
  const [state, setState] = useState<{ key: string; cancelled: CancelledRegistrations; rows: RegistrationRows; lookup: LookupState }>(
    { key: '', cancelled: new Map(), rows: new Map(), lookup: 'done' },
  );
  useEffect(() => {
    let active = true;
    // Each request starts as "checking", so an earlier answer for the same numbers is never reused.
    setState({ key, cancelled: new Map(), rows: new Map(), lookup: 'checking' });
    getRegistrations(wanted ? wanted.split('|') : [])
      .then((rows) => { if (active) setState({ key, cancelled: cancelledOf(rows), rows, lookup: 'done' }); })
      .catch((err: unknown) => {
        if (!active) return;
        Sentry.captureException(toSentryError(err), { extra: { context: 'get_epa_registrations' } });
        setState({ key, cancelled: new Map(), rows: new Map(), lookup: 'failed' });
      });
    const timer = setTimeout(() => {
      if (active) setState((prev) => (prev.key === key && prev.lookup !== 'checking' ? prev : { key, cancelled: new Map(), rows: new Map(), lookup: 'failed' }));
    }, CHECK_TIMEOUT_MS);
    return () => { active = false; clearTimeout(timer); };
  }, [key, wanted]);
  return state.key === key ? state : { cancelled: new Map(), rows: new Map(), lookup: 'checking' };
}

/** Who carries a number: "This product" or a brand. */
export interface RegistrationSource {
  label: string;
  epaRegistration: string | null | undefined;
}

interface Hit { source: RegistrationSource; key: string; cancelledOn: string | null }
const hitId = (hit: Hit) => `${hit.source.label}|${hit.key}`;

/**
 * Once a cancellation has shown for `scope` (the product), it keeps showing until the page reloads or the
 * product changes, even if a later check fails or no longer covers that number (Mason, 2026-11-12).
 */
export function useStickyCancellations(scope: string, sources: RegistrationSource[], cancelled: CancelledRegistrations) {
  const [seen, setSeen] = useState<{ scope: string; hits: Hit[] }>({ scope, hits: [] });
  const current = sources.flatMap((source): Hit[] => {
    const key = normalizeEpaRegistration(source.epaRegistration);
    return key && cancelled.has(key) ? [{ source, key, cancelledOn: cancelled.get(key) ?? null }] : [];
  });
  const kept = seen.scope === scope ? seen.hits : [];
  const keptOnly = kept.filter((hit) => !current.some((c) => hitId(c) === hitId(hit)));
  const all = [...keptOnly, ...current];
  // The date is in the signature, so a date that arrives later is kept too.
  const withDate = (hit: Hit) => `${hitId(hit)}|${hit.cancelledOn}`;
  const signature = all.map(withDate).sort().join('\n');
  const seenSignature = kept.map(withDate).sort().join('\n');
  useEffect(() => {
    if (seen.scope !== scope || signature !== seenSignature) setSeen({ scope, hits: all });
    // `all` is fully described by `signature`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, signature, seenSignature, seen.scope]);
  return {
    // A kept warning whose source is still listed already shows through it; add only the ones that left.
    sources: [...sources, ...keptOnly.filter((hit) => !sources.some((s) => s.label === hit.source.label
      && normalizeEpaRegistration(s.epaRegistration) === hit.key)).map((hit) => hit.source)],
    cancelled: new Map([...keptOnly.map((hit): [string, string | null] => [hit.key, hit.cancelledOn]), ...cancelled]) as CancelledRegistrations,
  };
}
