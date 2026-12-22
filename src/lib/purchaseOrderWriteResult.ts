import { isDefinitiveRpcRejection } from './idempotency';

// The browser may already be at a different entry with the same URL before React catches up.
export function browserEntry() {
  return JSON.stringify([window.location.href, window.history.state?.key, window.history.state?.idx]);
}

export function earlierDraft(id: string | null, number: string | null) {
  return id && number ? { id, number, status: 'unchanged' as const } : null;
}

export function verifySubmission(receipt: { po_id: string; status: string }, poId: string) {
  if (receipt.po_id !== poId || receipt.status !== 'submitted') {
    throw new Error('Submission did not confirm this purchase order.');
  }
}

export function isDefinitiveNewWriteRejection(error: unknown, retryingUncertainWrite: boolean) {
  return !retryingUncertainWrite && isDefinitiveRpcRejection(error);
}
