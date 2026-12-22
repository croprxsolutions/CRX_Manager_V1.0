/** One invoice still attached to a split's group, as invoices_postable returns it. */
export interface SplitMember {
  id: string;
  customer_id: string;
  invoice_number?: string | null;
  status: string | null;
  deleted_at?: string | null;
  invoice_post_version?: string | null;
}

const REMOVED = new Set(['cancelled', 'voided']);

/** Deleted, cancelled or voided: it will never be posted with this split. */
export const isRemovedMember = (m: SplitMember): boolean => Boolean(m.deleted_at) || REMOVED.has(m.status ?? '');

export const isOpenDraft = (m: SplitMember): boolean => !isRemovedMember(m) && (m.status === 'draft' || m.status === 'unposted');

export interface SplitDraftState {
  /** The drafts Cancel draft acts on; empty once any member is posted. */
  cancellable: SplitMember[];
  /** Every invoice was cancelled or deleted, and none had been posted and voided first. */
  allCancelled: boolean;
  /** The split was posted, voided, and its invoices later deleted. */
  voidedThenDeleted: boolean;
  /** Some were removed and some are still drafts, so posting would leave a customer unbilled. */
  partlyCancelled: boolean;
}

export function splitDraftState(members: SplitMember[]): SplitDraftState {
  const drafts = members.filter(isOpenDraft);
  const removed = members.filter(isRemovedMember);
  const gone = members.length > 0 && members.every((m) => Boolean(m.deleted_at) || m.status === 'cancelled');
  const wasPosted = members.some((m) => m.status === 'voided');
  return {
    cancellable: drafts.length + removed.length === members.length ? drafts : [],
    allCancelled: gone && !wasPosted,
    voidedThenDeleted: gone && wasPosted,
    partlyCancelled: drafts.length > 0 && removed.length > 0,
  };
}
