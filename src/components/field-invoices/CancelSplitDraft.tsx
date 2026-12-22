import { useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import Button from '../ui/Button';
import ReasonModal from '../ui/ReasonModal';
import { useToast } from '../ui/Toast';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { logActivity } from '../../lib/activityLogger';
import { assertRpcResult, sanitizeError, supabase, supabaseUntyped } from '../../lib/db';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { isOpenDraft, isRemovedMember, type SplitMember } from './splitDraftMembers';
import { memberNames, readSplitMembers } from './splitMembersRead';

interface CancelSplitDraftProps {
  setId: string;
  actorId: string;
  /** The open drafts this page has read and shown, with the version of each. */
  drafts: SplitMember[];
  hasSourceJob: boolean;
  disabled: boolean;
  /** Read the split again and show what is there now. */
  onReload: () => void;
  /** True while a cancel is running, so the page can hold its other buttons. */
  onBusyChange: (busy: boolean) => void;
}

const LOOK = ' Look on Field Invoices: cancelled drafts are no longer listed there.';
const invoiceCount = (n: number) => `${n} invoice${n === 1 ? '' : 's'}`;

/**
 * Admin only: cancels every open draft of one saved split invoice (#4430).
 *
 * It calls delete_invoices, not void_invoice: that function takes every draft in one transaction and leaves a posted
 * invoice alone, so one posted a moment earlier in another window can never be voided from here.
 */
export default function CancelSplitDraft({ setId, actorId, drafts, hasSourceJob, disabled, onReload, onBusyChange }: CancelSplitDraftProps) {
  const { toast: showToast } = useToast();
  const ids = drafts.map((d) => d.id).sort();
  // One key for this exact list of invoices, kept until the server answers, so a retry gets the first answer back.
  const { getKey, resetKey } = useIdempotencyKey('delete_invoices', actorId, `${setId}:${ids.join(',')}`);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** A request was sent and its answer never arrived: until one does, never say that nothing was cancelled. */
  const [unanswered, setUnanswered] = useState(false);
  /** False once the user has left this split, when a message can no longer point at this page or its button. */
  const shownRef = useRef(true);
  /** The admin who pressed the button has signed out: these messages name invoices, so none is shown after that. */
  const signedOutRef = useRef(false);
  const toast: typeof showToast = (...args) => { if (!signedOutRef.current) showToast(...args); };
  useEffect(() => {
    shownRef.current = true;
    return () => { shownRef.current = false; };
  }, []);
  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);

  const one = ids.length === 1;
  const names = memberNames(drafts);
  const unknown = `No answer came back, so we don’t know yet if ${names} ${one ? 'was' : 'were'} cancelled.`;
  const nothing = unanswered ? unknown : 'Nothing was cancelled.';

  /** For someone who has left this split: the dialog is gone, so the note stays until dismissed. */
  const leaveNote = (message: string) => toast('error', message + LOOK, { sticky: true });

  /** Ends this attempt. `next` is advice that only makes sense while this split is still on screen. */
  const finish = (type: 'success' | 'error', message: string, next = '') => {
    toast(type, message + (shownRef.current ? next : LOOK));
    if (!shownRef.current) return;
    setOpen(false);
    onReload();
  };

  /** What stops the cancel (and what to do next), or null when the drafts are still exactly what this page shows. */
  const findChange = async (): Promise<[string, string?] | null> => {
    const members = await readSplitMembers(setId);
    const live = members.filter((m) => !isRemovedMember(m));
    // After a lost reply with every one of these deleted, the first request may have done it: the same key gets its
    // answer. In any other state a repeat could delete something new, even a voided invoice, so the check goes on.
    if (unanswered && drafts.every((d) => members.some((m) => m.id === d.id && m.deleted_at))) return null;
    if (live.some((m) => !isOpenDraft(m))) return [`Split ${names} was posted after you opened it. ${nothing}`];
    if (members.some((m) => m.status === 'voided' && ids.includes(m.id))) return [`Split ${names} was posted and voided after you opened it. ${nothing}`];
    if (live.length === 0) return [`Split ${names} was already cancelled.`];
    const shown = new Map(drafts.map((d) => [d.id, d.invoice_post_version]));
    const same = live.length === shown.size
      && live.every((m) => Boolean(m.invoice_post_version) && shown.get(m.id) === m.invoice_post_version);
    return same ? null : [`Split ${names} changed after you opened it. ${nothing}`, ' Check it, then cancel again.'];
  };

  const cancelDrafts = async (reason: string) => {
    let sent = false;
    try {
      const change = await findChange();
      if (change) {
        if (unanswered && !shownRef.current) leaveNote(change[0]);
        else finish('error', ...change);
        return;
      }
      sent = true;
      const { data, error } = await supabaseUntyped.rpc('delete_invoices', {
        p_invoice_ids: ids,
        p_performed_by: actorId,
        p_idempotency_key: getKey(),
      });
      if (error) throw error;
      const count = assertRpcResult<number>(data, 'delete_invoices');
      resetKey();
      setUnanswered(false);
      if (count < 1) { finish('error', `This request cancelled nothing: ${names} had already been cancelled, posted or removed.`); return; }
      if (count !== ids.length) {
        // The answer does not say which ones, so no customer gets an entry that may be wrong.
        finish('error', `Only ${count} of ${invoiceCount(ids.length)} (${names}) could be cancelled, and your reason was not saved.`, ' Check the rest below.');
        return;
      }
      // The server's own record has who, when and how much. The reason goes on each customer's Timeline, naming only
      // that customer's invoice.
      const saved = await Promise.all(drafts.map((d) => logActivity({
        event: 'field_app_split_draft_cancelled',
        description: `Split draft ${d.invoice_number || 'with no number'} cancelled. Reason: ${reason}`,
        performedBy: actorId,
        entityType: 'invoice',
        entityId: d.id,
        customerId: d.customer_id,
      })));
      const unsaved = drafts.filter((_, i) => !saved[i]).map((d) => d.invoice_number || 'a draft with no number');
      // A payer added in the last moment was not in the request. If this read fails, the page's own reload shows it.
      const left = (await readSplitMembers(setId).catch(() => [])).filter((m) => !isRemovedMember(m) && !ids.includes(m.id));
      if (left.length > 0) finish('error', `${names} cancelled, but this split still has ${memberNames(left)}.`, ' Check it below.');
      else if (unsaved.length > 0) finish('error', `Split draft cancelled (${names}), but your reason could not be saved for ${unsaved.join(', ')}.`);
      else finish('success', `Split draft cancelled (${names}).`);
    } catch (err) {
      Sentry.captureException(toSentryError(err), { tags: { action: 'cancel_split_draft' } });
      const refusal = sent && isDefinitiveRpcRejection(err) ? sanitizeError(err).replace(/^[A-Z_]+:\s*/, '').replace(/[^.!?]$/, '$&.') : '';
      const why = refusal || (sent ? '' : 'The split could not be checked.');
      if (why && !unanswered) {
        toast('error', `Split ${names} was not cancelled. ${why}${!sent && shownRef.current ? ' Try again.' : ''}`);
        return;
      }
      setUnanswered(true);
      // While this split is on screen the dialog keeps the full warning, so a passing note is enough.
      const message = `${why} ${unknown}`.trim();
      if (shownRef.current) toast('error', message);
      else leaveNote(message);
    }
  };

  const confirm = async (reason: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    signedOutRef.current = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event !== 'INITIAL_SESSION' && session?.user.id !== actorId) signedOutRef.current = true;
    });
    try {
      await cancelDrafts(reason);
    } finally {
      subscription.unsubscribe();
      busyRef.current = false;
      setBusy(false);
    }
  };

  const scope = one ? 'the invoice' : ids.length === 2 ? 'both invoices' : `all ${ids.length} invoices`;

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
        message={unanswered
          ? `${unknown} Press Cancel draft again to finish; nothing is cancelled twice. Or reload this page: its heading says Cancelled if it went through.`
          : `This cancels ${scope} in this split and takes ${one ? 'it' : 'them'} off the invoice lists. It cannot be undone. Your reason will show on ${one ? 'the' : 'each'} customer’s Timeline.${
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
