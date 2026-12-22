import { useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import Button from '../ui/Button';
import ReasonModal from '../ui/ReasonModal';
import { useToast } from '../ui/Toast';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { logActivity } from '../../lib/activityLogger';
import { INVOICES_POSTABLE } from '../../lib/costFields';
import { assertRpcResult, sanitizeError, supabaseUntyped } from '../../lib/db';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { isOpenDraft, isRemovedMember, type SplitMember } from './splitDraftMembers';

interface CancelSplitDraftProps {
  setId: string;
  actorId: string;
  /** The open drafts this page has read and shown, with the version of each. */
  drafts: SplitMember[];
  hasSourceJob: boolean;
  disabled: boolean;
  /** Read the split again and show what is there now. */
  onReload: () => void;
}

const invoiceCount = (n: number) => `${n} invoice${n === 1 ? '' : 's'}`;

/**
 * Admin only: cancels every open draft of one saved split invoice (#4430).
 *
 * It calls delete_invoices, not void_invoice: that function takes every draft in one transaction and leaves a posted
 * invoice alone, so one posted a moment earlier in another window can never be voided from here.
 */
export default function CancelSplitDraft({ setId, actorId, drafts, hasSourceJob, disabled, onReload }: CancelSplitDraftProps) {
  const { toast } = useToast();
  const ids = drafts.map((d) => d.id).sort();
  // One key for this exact list of invoices, kept until the server answers, so a retry gets the first answer back.
  const { getKey, resetKey } = useIdempotencyKey('delete_invoices', actorId, `${setId}:${ids.join(',')}`);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** A request was sent and its answer never arrived, so finding no drafts left may be our own doing. */
  const unansweredRef = useRef(false);

  const finish = (type: 'success' | 'error' | 'info', message: string) => {
    toast(type, message);
    setOpen(false);
    onReload();
  };

  /** What stops the cancel, or null when the drafts are still exactly what this page shows. */
  const findChange = async (): Promise<string | null> => {
    const { data, error } = await supabaseUntyped
      .from(INVOICES_POSTABLE)
      .select('id, status, deleted_at, invoice_post_version:invoice_postable_version')
      .eq('field_app_billing_set_id', setId)
      .not('invoice_group_id', 'is', null);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('The split invoice read returned no list');
    const live = (data as SplitMember[]).filter((m) => !isRemovedMember(m));
    if (live.some((m) => !isOpenDraft(m))) return 'This split was posted after you opened it, so nothing was cancelled.';
    if (live.length === 0) return unansweredRef.current ? null : 'This split was already cancelled.';
    const shown = new Map(drafts.map((d) => [d.id, d.invoice_post_version]));
    const same = live.length === shown.size
      && live.every((m) => Boolean(m.invoice_post_version) && shown.get(m.id) === m.invoice_post_version);
    return same ? null : 'This split changed after you opened it, so nothing was cancelled. Check it, then cancel again.';
  };

  const cancelDrafts = async (reason: string) => {
    let sent = false;
    try {
      const change = await findChange();
      if (change) { finish('error', change); return; }
      sent = true;
      const { data, error } = await supabaseUntyped.rpc('delete_invoices', {
        p_invoice_ids: ids,
        p_performed_by: actorId,
        p_idempotency_key: getKey(),
      });
      if (error) throw error;
      const count = assertRpcResult<number>(data, 'delete_invoices');
      resetKey();
      unansweredRef.current = false;
      if (count < 1) { finish('error', 'Nothing was cancelled. These invoices were posted or removed in another window.'); return; }
      // The server's own record has who, when and how much; the reason is kept beside it.
      const logged = await logActivity({
        event: 'field_app_split_draft_cancelled',
        description: `Cancelled split draft ${drafts.map((d) => d.invoice_number || 'no number').join(', ')} (${count} of ${invoiceCount(ids.length)}). Reason: ${reason}`,
        performedBy: actorId,
        entityType: 'invoice',
        entityId: ids[0],
      });
      if (count !== ids.length) finish('error', `Only ${count} of ${invoiceCount(ids.length)} could be cancelled. Check the rest below.`);
      else if (!logged) finish('error', 'The split draft was cancelled, but your reason could not be saved.');
      else finish('success', `Split draft cancelled (${invoiceCount(count)}).`);
    } catch (err) {
      Sentry.captureException(toSentryError(err), { tags: { action: 'cancel_split_draft' } });
      if (!sent) toast('error', 'The split could not be checked, so nothing was cancelled. Try again.');
      else if (isDefinitiveRpcRejection(err)) toast('error', `Nothing was cancelled. ${sanitizeError(err).replace(/^[A-Z_]+:\s*/, '')}`);
      else {
        unansweredRef.current = true;
        toast('error', 'No answer came back, so the cancel may have gone through. Press Cancel draft again to finish. It will not cancel twice.');
      }
    }
  };

  const confirm = async (reason: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await cancelDrafts(reason);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const scope = ids.length === 1 ? 'the invoice' : ids.length === 2 ? 'both invoices' : `all ${ids.length} invoices`;

  return (
    <>
      <Button
        variant="secondary"
        icon={<Ban className="w-4 h-4" />}
        showChevron={false}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        Cancel draft
      </Button>
      <ReasonModal
        open={open}
        onClose={() => { if (!busyRef.current) setOpen(false); }}
        onConfirm={(reason) => { void confirm(reason); }}
        title="Cancel this split draft?"
        message={`This cancels ${scope} in this split and takes ${ids.length === 1 ? 'it' : 'them'} off the invoice lists. It cannot be undone.${
          hasSourceJob ? ' The job goes back to completed. You can bill it as a regular field invoice, but it can never go on a split again.' : ''}`}
        confirmLabel="Cancel draft"
        variant="danger"
        icon={Ban}
        loading={busy}
        placeholder="Why is this draft being cancelled?"
      />
    </>
  );
}
