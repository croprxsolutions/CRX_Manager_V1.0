// The confirmation of Make invoices and of Send back. An answer that never came freezes it: the same request can be sent again and
// nothing else, so a retry never becomes a new bill. A refusal closes it. When the job or the invoices move under it, it closes too.
import { useEffect, useRef, type ReactNode } from 'react';
import Button from '../ui/Button';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import { hasWords, REASON_LENGTH } from './fieldJobBillingModel';
import { isProblem, type Refusal } from './useFieldJobBilling';
import type { useWriteDialog } from './useWriteDialog';

/** What the database refused, and what was typed for it, wherever the reload left the panel. */
export function BillingRefusal({ refusal }: { refusal: Refusal | null }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal && typeof box.current?.scrollIntoView === 'function') box.current.scrollIntoView({ block: 'nearest' });
  }, [refusal]);
  if (!refusal) return null;
  return (
    <div ref={box} role="alert" className="scroll-mb-24 space-y-1 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
      <p>{refusal.text}</p>
      {refusal.typed && <p>You typed: {refusal.typed}</p>}
    </div>
  );
}

export default function FieldJobWriteDialog({ dialog, held, title, confirmLabel, waiting, reasonId, onConfirm, children }: {
  dialog: ReturnType<typeof useWriteDialog>;
  /** Unsaved job edits keep it closed. */
  held: boolean; title: string; confirmLabel: string; waiting: boolean;
  /** Set when a reason has to be typed. */
  reasonId: string | null; onConfirm: (reason: string | null) => Promise<unknown>; children: ReactNode;
}) {
  const { reason, tried, lost } = dialog;
  const tryAgain = useRef<HTMLButtonElement>(null);
  // The button that had the focus is gone, or was off while it waited.
  useEffect(() => { if (lost && !waiting) tryAgain.current?.focus(); }, [lost, waiting]);
  const missing = reasonId !== null && !hasWords(reason);
  const run = async (request: () => Promise<unknown>) => {
    const answer = await request();
    if (!isProblem(answer)) dialog.finish();
    else if (answer.unanswered) dialog.keepLost(request);
    else dialog.dismiss();
  };
  const confirm = () => {
    dialog.setTried(true);
    if (!missing) void run(() => onConfirm(reasonId === null ? null : reason.trim()));
  };
  const cancel = () => { if (!waiting) dialog.cancel(); };
  return (
    <Modal open={dialog.open && !held} onClose={cancel} closeDisabled={waiting} title={title}
      footer={(
        <div className="flex justify-end gap-2">
          {lost ? <Button ref={tryAgain} loading={waiting} onClick={() => { void run(lost); }}>Try again</Button> : (
            <>
              <Button variant="secondary" disabled={waiting} onClick={cancel}>Cancel</Button>
              <Button loading={waiting} onClick={confirm}>{confirmLabel}</Button>
            </>
          )}
        </div>
      )}>
      <div className="space-y-4 text-sm text-nav-dark">
        {lost && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3">
            No answer came back, so this may already have gone through. Try again sends exactly the same request, and it is never done twice. Closing this reads the job again.
          </p>
        )}
        {children}
        {reasonId !== null && (
          <Input id={reasonId} label="Reason" value={reason} disabled={waiting || lost !== null} required maxLength={REASON_LENGTH}
            error={tried && missing ? 'Enter a reason.' : undefined} onChange={(e) => dialog.setReason(e.target.value)} />
        )}
      </div>
    </Modal>
  );
}
