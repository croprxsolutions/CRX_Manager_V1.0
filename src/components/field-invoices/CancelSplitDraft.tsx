import { useEffect, useRef, useState } from 'react';
import { Ban } from 'lucide-react';
import Button from '../ui/Button';
import ReasonModal from '../ui/ReasonModal';
import { useToast } from '../ui/Toast';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { assertRpcResult, hasRpcCode, RpcErrorCodes, sanitizeError, supabaseUntyped } from '../../lib/db';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import type { SplitMember } from './splitDraftMembers';
import { memberNames } from './splitMembersRead';
import { watchSignOut } from './watchSignOut';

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
const TIMEOUT_MS = 30_000;
/** The server's answers about the split itself: what it found, then what to do while the split is still on screen. */
const REFUSED = [
  [RpcErrorCodes.SPLIT_CANCEL_POSTED, 'was posted after you opened it. Nothing was cancelled.', ''],
  [RpcErrorCodes.SPLIT_CANCEL_NOTHING_LEFT, 'has no open draft left: it was already cancelled, deleted or voided.', ''],
  [RpcErrorCodes.INVOICE_CHANGED_SINCE_LOADED, 'changed after you opened it. Nothing was cancelled.', ' Check it, then cancel again.'],
] as const;

/**
 * Admin only: cancels every open draft of one saved split invoice (#4430).
 *
 * The server does all of it in one step or none: it checks the split is still exactly what this page shows, removes the
 * drafts, and puts the reason on each customer's Timeline, naming only that customer's invoice.
 */
export default function CancelSplitDraft({ setId, actorId, drafts, hasSourceJob, disabled, onReload, onBusyChange }: CancelSplitDraftProps) {
  const { toast: showToast } = useToast();
  const versions = Object.fromEntries(drafts.map((d) => [d.id, d.invoice_post_version ?? null]));
  // One key for these invoices as shown, kept until the server answers, so a retry gets the first answer back.
  const { getKey, resetKey } = useIdempotencyKey('cancel_field_app_split_draft', actorId, `${setId}:${JSON.stringify(versions)}`);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** A request was sent and its answer never arrived: until one does, never say that nothing was cancelled. */
  const [unanswered, setUnanswered] = useState(false);
  /** False once the user has left this split, when a message can no longer point at this page or its button. */
  const shownRef = useRef(true);
  /** The admin who pressed the button has signed out: these messages name invoices, so none is shown after that. */
  const signedOutRef = useRef<() => boolean>(() => false);
  const toast: typeof showToast = (...args) => { if (!signedOutRef.current()) showToast(...args); };
  useEffect(() => {
    shownRef.current = true;
    return () => { shownRef.current = false; };
  }, []);
  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);

  const one = drafts.length === 1;
  const names = memberNames(drafts);
  const unknown = `No answer came back, so we don’t know yet if ${names} ${one ? 'was' : 'were'} cancelled.`;

  /** Ends this attempt. `next` is advice that only makes sense while this split is still on screen. */
  const finish = (type: 'success' | 'error', message: string, next = '') => {
    toast(type, message + (shownRef.current ? next : LOOK));
    if (!shownRef.current) return;
    setOpen(false);
    onReload();
  };

  const cancelDrafts = async (reason: string) => {
    try {
      const { data, error } = await supabaseUntyped.rpc('cancel_field_app_split_draft', {
        p_billing_set_id: setId,
        p_expected_versions: versions,
        p_reason: reason,
        p_performed_by: actorId,
        p_idempotency_key: getKey(),
      }).abortSignal(AbortSignal.timeout(TIMEOUT_MS)); // a stalled connection becomes "we don't know yet", which can be pressed again
      if (error) throw error;
      const saved = assertRpcResult<{ reason: string }>(data, 'cancel_field_app_split_draft').reason;
      resetKey();
      setUnanswered(false);
      // A repeat of a request that went through returns the first answer, with the reason typed then.
      finish('success', `Split draft cancelled (${names}).${saved === reason ? '' : ` The reason saved is the first one you entered: “${saved}”.`}`);
    } catch (err) {
      const found = REFUSED.find(([code]) => hasRpcCode(err, code));
      if (found) {
        // The server looked at the split after checking for an earlier answer, so this also settles a lost reply.
        resetKey();
        setUnanswered(false);
        finish('error', `Split ${names} ${found[1]}`, found[2]);
        return;
      }
      Sentry.captureException(toSentryError(err), { tags: { action: 'cancel_split_draft' } });
      const why = isDefinitiveRpcRejection(err) ? sanitizeError(err).replace(/^[A-Z_]+:\s*/, '').replace(/[^.!?]$/, '$&.').replace(/^[a-z]/, (c) => c.toUpperCase()) : '';
      if (why && !unanswered) {
        toast('error', `Split ${names} was not cancelled. ${why}${shownRef.current ? '' : LOOK}`);
        return;
      }
      setUnanswered(true);
      // While this split is on screen the dialog keeps the full warning, so a passing note is enough.
      const message = `${why} ${unknown}`.trim();
      if (shownRef.current) toast('error', message);
      else toast('error', message + LOOK, { sticky: true });
    }
  };

  const confirm = async (reason: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const watch = watchSignOut(actorId);
    signedOutRef.current = watch.signedOut;
    try {
      await cancelDrafts(reason);
    } finally {
      watch.stop();
      busyRef.current = false;
      setBusy(false);
    }
  };

  const scope = one ? 'the invoice' : drafts.length === 2 ? 'both invoices' : `all ${drafts.length} invoices`;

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
          : `This cancels ${scope} in this split and takes ${one ? 'it' : 'them'} off the invoice lists. It cannot be undone. Your reason will show on ${one ? 'the' : 'each'} customer’s Timeline${one ? '' : ', so leave out anything private about another customer'}.${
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
