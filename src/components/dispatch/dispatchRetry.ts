import { hasRpcCode, RpcErrorCodes, supabase } from '../../lib/db';
import { chunkIds } from '../../lib/dispatchDisplay';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import type { DispatchAssignmentPayload } from '../../lib/dispatchWizard';

export function dispatchExpired(sentAt: number, started: number) {
  // Stay well inside the 24-hour receipt lifetime even after sleep, clock changes or transit delays.
  return Math.max(Date.now() - sentAt, performance.now() - started) >= 12 * 60 * 60 * 1000;
}

// A replay confirms the earlier save. Another dispatcher may have moved a location since.
export async function stillAssigned(payload: DispatchAssignmentPayload[]) {
  const signal = AbortSignal.timeout(15_000);
  const sent = new Map(payload.map((row) => [row.job_field_id, row]));
  for (const ids of chunkIds([...sent.keys()])) {
    const { data, error } = await supabase.from('job_location_dispatches')
      .select('job_field_id, applicator_id, crew_id').eq('dispatch_status', 'dispatched')
      .in('job_field_id', ids).abortSignal(signal);
    if (error) throw error;
    if (data.length !== ids.length || data.some((row) => {
      const wanted = sent.get(row.job_field_id);
      return !wanted || wanted.applicator_id !== row.applicator_id || wanted.crew_id !== row.crew_id;
    })) return false;
  }
  return true;
}

// Only a refusal after the receipt lookup rules out a prior save on retry.
// The function checks identity, role and page access before consulting the receipt.
export function rejectedBeforeSave(error: unknown, retry: boolean) {
  if (!isDefinitiveRpcRejection(error)) return false;
  if (!retry) return true;
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'P0001'
    && !hasRpcCode(error, RpcErrorCodes.AUTH_REQUIRED)
    && !hasRpcCode(error, RpcErrorCodes.INSUFFICIENT_ROLE)
    && !hasRpcCode(error, RpcErrorCodes.OVERRIDE_REQUIRES_ADMIN);
}

// The warning names every expired applicator as "Name (expired 2026-01-31); ...". An older database sends an id instead.
export function expiredLicenseList(error: unknown) {
  const text = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
  const list = text.replace(/^LICENSE_EXPIRED:\s*/, '');
  return /\(expired \d{4}-\d{2}-\d{2}\)$/.test(list) ? list : null;
}

/** The rep's Dispatch Board page was turned off, maybe while this screen was open (#3544). */
export function dispatchAccessRemoved(error: unknown) {
  return !!error && typeof error === 'object' && 'message' in error && /^PAGE_ACCESS_DENIED\b/.test(String(error.message));
}
export const DISPATCH_ACCESS_MESSAGE = 'You do not have access to the Dispatch Board. Ask an administrator if you need access.';

export function replayMessage(current: false | null) {
  return current === null
    ? 'Dispatch was saved. Current assignments could not be checked. Check the dispatched list before sending again.'
    : 'The earlier dispatch was saved, but the assignments have changed. Check the dispatched list.';
}
