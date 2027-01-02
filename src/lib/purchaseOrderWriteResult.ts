import { isDefinitiveRpcRejection } from './idempotency';

// The browser may already be at a different entry with the same URL before React catches up.
export function browserEntry() {
  return JSON.stringify([window.location.href, window.history.state?.key, window.history.state?.idx]);
}

export interface SavedOrderNotice {
  id: string;
  number: string;
  /** unchanged: the refused save held edits. */
  status: 'draft' | 'submitted' | 'unchanged' | 'resaveRefused' | 'submitRefused';
}

export function earlierDraft(id: string | null, number: string | null): SavedOrderNotice | null {
  return id && number ? { id, number, status: 'unchanged' } : null;
}

/** Says what was refused. A draft saved by this same action keeps its own notice. */
export function withRefusal(notice: SavedOrderNotice | null, submitting: boolean, hadEdits: boolean): SavedOrderNotice | null {
  if (notice?.status !== 'unchanged' || (hadEdits && !submitting)) return notice;
  return { ...notice, status: submitting ? 'submitRefused' : 'resaveRefused' };
}

export const submitRefusedMessage = (number: string | null) =>
  `${number} was saved, but submitting it was refused. Check its status in Purchase Orders.`;
export const resaveRefusedMessage = (number: string) =>
  `Saving ${number} again was refused. Check the order in Purchase Orders.`;

export function savedOrderNoticeText({ number, status }: SavedOrderNotice) {
  switch (status) {
    case 'unchanged': return `Changes to ${number} were refused. Check the existing draft.`;
    case 'resaveRefused': return resaveRefusedMessage(number);
    case 'submitRefused': return submitRefusedMessage(number);
    default: return `${number} was ${status === 'submitted' ? 'submitted' : 'saved as a draft'} while you opened another reorder.`;
  }
}

export function verifySubmission(receipt: { po_id: string; status: string }, poId: string) {
  if (receipt.po_id !== poId || receipt.status !== 'submitted') {
    throw new Error('Submission did not confirm this purchase order.');
  }
}

export function isDefinitiveNewWriteRejection(error: unknown, retryingUncertainWrite: boolean) {
  return !retryingUncertainWrite && isDefinitiveRpcRejection(error);
}
