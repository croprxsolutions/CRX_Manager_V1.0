import { useCallback, useEffect, useRef, useState } from 'react';
import { assertRpcResult, supabaseUntyped } from './db';
import { sanitizeError } from './errorSanitizer';
import { readRowVersion } from './recordVersionConcurrency';

/** An active sales rep a sale can be recorded under (week 4 item 5). */
export interface SalesRepOption { id: string; full_name: string }

/** The line under the New Order "Sales rep" field: where the rep came from, or a choice to take the customer's. */
export type RepNote =
  | { kind: 'from'; customer: string }
  | { kind: 'none'; customer: string }
  | { kind: 'inactive'; customer: string }
  | { kind: 'kept'; customer: string }
  | { kind: 'offer'; customer: string; repId: string; repName: string }
  | null;

export function repNoteText(note: RepNote): string {
  if (!note) return '';
  if (note.kind === 'from') return `From ${note.customer}'s assigned rep.`;
  if (note.kind === 'none') return `${note.customer} has no assigned rep.`;
  if (note.kind === 'inactive') return `${note.customer}'s assigned rep isn't an active sales rep.`;
  if (note.kind === 'kept') return `${note.customer} has no active assigned rep. Yours is kept.`;
  return `Use the customer's rep, ${note.repName}?`;
}

export type RepsLoad = 'loading' | 'ready' | 'failed';

/**
 * Active sales reps, by name, and whether the list has loaded. A list still loading or that failed to load is never
 * shown as "No sales rep" (Luna, 18 Nov): the screens say so, lock the choice, and offer Retry.
 */
export function useActiveSalesReps(enabled: boolean): { reps: SalesRepOption[]; load: RepsLoad; retry: () => void } {
  const [reps, setReps] = useState<SalesRepOption[]>([]);
  const [load, setLoad] = useState<RepsLoad>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoad('loading');
    void Promise.resolve(supabaseUntyped.from('profile_public_view').select('id, full_name')
      .eq('role', 'sales_rep').eq('is_active', true).order('full_name'))
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !Array.isArray(data)) { setLoad('failed'); return; }
        setReps(data.filter((r) => r.id && r.full_name) as SalesRepOption[]);
        setLoad('ready');
      })
      .catch(() => { if (!cancelled) setLoad('failed'); });
    return () => { cancelled = true; };
  }, [enabled, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { reps, load, retry };
}

/** What the draft keeps as "filled" for a hand pick: never a profile id, so it never equals the pick. */
const HAND = 'hand';

/**
 * The New Order "Sales rep" for an admin or Office. Picking a customer fills its assigned rep (blank when it has none
 * or that person is not an active sales rep). Anything else only offers the customer's rep (Use it / Keep mine), as the
 * quote's commission split does: a rep picked by hand, and the rep already filled for this same customer when its row
 * comes back with another rep or a draft is restored, so the rep in a create that may have committed never changes by
 * itself (Sol screens r1 HIGH 1). State is read through refs, so a restore and a fill in one batch see each other.
 */
export function useOrderSalesRep(reps: SalesRepOption[]) {
  const [repId, setRepIdState] = useState<string | null>(null);
  const [note, setNote] = useState<RepNote>(null);
  const repRef = useRef<string | null>(null);
  // What the app last filled (HAND after a hand pick) and for which customer; the customer's own rep, if active.
  const filledRef = useRef<string | null>(null);
  const filledForRef = useRef<string | null>(null);
  // The same as state, for the draft: a draft saved before any fill records none, so a restore still fills (screens r2 HIGH 1).
  const [filledFor, setFilledForState] = useState<string | null>(null);
  const setFilledFor = useCallback((id: string | null) => { filledForRef.current = id; setFilledForState(id); }, []);
  const customerRef = useRef<{ id: string; name: string; repId: string | null } | null>(null);
  // The same value as state, for the New Order draft (a ref can't be read while rendering).
  const [filledId, setFilledId] = useState<string | null>(null);
  const setRep = useCallback((id: string | null) => { repRef.current = id; setRepIdState(id); }, []);
  const markFilled = useCallback((id: string | null) => { filledRef.current = id; setFilledId(id); }, []);

  const applyCustomer = useCallback((customer: { id: string; farm_name: string; assigned_sales_rep?: string | null }) => {
    const theirs = reps.find((r) => r.id === customer.assigned_sales_rep) ?? null;
    customerRef.current = { id: customer.id, name: customer.farm_name, repId: theirs?.id ?? null };
    const current = repRef.current;
    const filled = current === filledRef.current;
    if (!filled || filledForRef.current === customer.id) {
      // A hand-picked "No sales rep" kept for a customer with no active rep is just that customer's note (Luna).
      const plain = { kind: customer.assigned_sales_rep ? 'inactive' : 'none', customer: customer.farm_name } as const;
      if (!theirs) setNote(current ? { kind: 'kept', customer: customer.farm_name } : plain);
      else if (theirs.id === current) setNote(filled ? { kind: 'from', customer: customer.farm_name } : null);
      else setNote({ kind: 'offer', customer: customer.farm_name, repId: theirs.id, repName: theirs.full_name });
      return;
    }
    setRep(theirs?.id ?? null);
    markFilled(theirs?.id ?? null);
    setFilledFor(customer.id);
    // An assigned person who isn't an active sales rep is said so, not shown as "no assigned rep" (Luna).
    setNote({ kind: theirs ? 'from' : customer.assigned_sales_rep ? 'inactive' : 'none', customer: customer.farm_name });
  }, [reps, setRep, markFilled, setFilledFor]);

  const pick = useCallback((id: string | null) => {
    setRep(id);
    const customer = customerRef.current;
    // Picking the offered rep, or back the customer's own rep, is taking it (Sol r1 LOW; screens r1 LOW 12).
    if (customer && ((note?.kind === 'offer' && note.repId === id) || (id !== null && id === customer.repId))) {
      markFilled(id);
      setFilledFor(customer.id);
      setNote({ kind: 'from', customer: customer.name });
      return;
    }
    // Any other pick is a hand pick, even one equal to an earlier customer's rep (Sol screens r1 MED 6).
    markFilled(HAND);
    setNote((n) => (n?.kind === 'offer' ? n : null));
  }, [note, setRep, markFilled, setFilledFor]);

  const takeOffer = useCallback(() => {
    if (note?.kind !== 'offer') return;
    setRep(note.repId);
    markFilled(note.repId);
    // The offer's customer is now the source (Sol screens r2 MED 3).
    setFilledFor(customerRef.current?.id ?? null);
    setNote({ kind: 'from', customer: note.customer });
  }, [note, setRep, markFilled, setFilledFor]);

  const keep = useCallback(() => setNote(null), []);
  // With no customer there is nothing to offer. The rep stays: New Order calls this in the same commit as a draft
  // restore, before the restored customer is selected, so clearing it here would undo the restore.
  const clearCustomer = useCallback(() => { setNote(null); customerRef.current = null; }, []);

  // A New Order draft brings back the pick, what the app had filled and for which customer, so a hand pick stays a hand
  // pick (Sol MED) and the same customer never silently replaces the restored rep (screens r1 HIGH 1).
  const restore = useCallback((id: string | null, filled: string | null, forCustomer: string | null) => {
    setRep(id);
    markFilled(filled);
    setFilledFor(forCustomer);
    setNote(null);
  }, [setRep, markFilled, setFilledFor]);

  return { repId, note, filledId, filledFor, applyCustomer, pick, takeOffer, keep, clearCustomer, restore };
}

/**
 * Sets (or, with null, clears) a sale's rep: set_order_salesman(order, rep, expected row_version, key), admin only,
 * logged (#2771). The row_version is the one the screen loaded; the database refuses a stale screen
 * (ORDER_REP_STALE), a sale with an open draft (ORDER_REP_DRAFTS_OPEN), a billed one (ORDER_REP_BILLED) and a
 * cancelled or voided one, and each refusal comes back as a plain problem. On success, the sale's new row_version.
 */
/** The retry key holder (useIdempotencyKey('set_order_salesman', …)): retired here only once the reply is confirmed. */
export interface RepKeys { getKeyFor: (scope: string) => string; resetKeyFor: (scope: string) => void }

export async function setOrderRep(orderId: string, repId: string | null, rowVersion: number | null, keys: RepKeys): Promise<{ problem: string | null; rowVersion: number | null }> {
  if (rowVersion === null) return { problem: sanitizeError(new Error('ORDER_REP_STALE')), rowVersion: null };
  // The version is part of the request (and of its replay fingerprint): a retry after a reload gets its own key.
  const scope = `${orderId}:${repId ?? ''}:${rowVersion}`;
  try {
    const { data, error } = await supabaseUntyped.rpc('set_order_salesman', { p_order_id: orderId, p_salesman_id: repId, p_expected_row_version: rowVersion, p_idempotency_key: keys.getKeyFor(scope) });
    if (error) return { problem: sanitizeError(error), rowVersion: null };
    const reply = assertRpcResult<{ order_id?: unknown; salesman_id?: unknown; row_version?: unknown }>(data, 'set_order_salesman');
    // A reply without the sale's new version, or naming another sale or rep, isn't a confirmed change (Sol r1 MED;
    // screens r1 MED 8).
    // The rep must be named (null for a clear), and the version must have moved on (screens r2 MED 9).
    const named = reply.order_id === orderId && reply.salesman_id !== undefined && reply.salesman_id === repId;
    const version = named ? readRowVersion(reply.row_version) : null;
    const next = version !== null && version > rowVersion ? version : null;
    if (next === null) return { problem: "The rep change couldn't be confirmed. Reload the sale to check its rep.", rowVersion: null };
    keys.resetKeyFor(scope);
    return { problem: null, rowVersion: next };
  } catch (e) {
    return { problem: sanitizeError(e), rowVersion: null };
  }
}

/** The sale page's message after a rep change. */
export function repChangeToast(name: string | null, repId: string | null): string {
  return repId ? `Sales rep changed to ${name ?? 'the new rep'}.` : 'Sales rep cleared.';
}
