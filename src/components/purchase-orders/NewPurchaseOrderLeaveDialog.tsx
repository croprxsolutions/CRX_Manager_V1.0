import { createPortal } from 'react-dom';
import { PencilLine } from 'lucide-react';
import { resaveRefusedMessage, submitRefusedMessage } from '../../lib/purchaseOrderWriteResult';
import Button from '../ui/Button';
import Modal, { ALERT_BUTTON } from '../ui/Modal';
import UnsavedChangesModal from '../ui/UnsavedChangesModal';

type WriteStatus = 'draft' | 'submitted';

/** How a save ended while the leave warning was open. A lost reply is the page's `uncertain` state instead. */
export type LeaveOutcome =
  // openOrder: staying opens the saved order, as a finished save normally does.
  | { kind: 'saved'; id: string; number: string; status: WriteStatus; openOrder: boolean }
  | { kind: 'refused'; step: 'draft' | 'submit'; number: string | null; hadEdits: boolean; entriesKept: boolean };

interface NewPurchaseOrderLeaveDialogProps {
  open: boolean;
  /** pending: sent, no reply yet. uncertain: sent, and the reply was lost. */
  write: 'none' | 'pending' | 'uncertain';
  action: WriteStatus;
  canRetry: boolean;
  /** The saved draft this form belongs to, once there is one. */
  orderNumber: string | null;
  isDirty: boolean;
  outcome: LeaveOutcome | null;
  onStay: () => void;
  onLeave: () => void;
}

type Wording = { title: string; message: string; stay?: string };

function pendingWording(action: WriteStatus, orderNumber: string | null, isDirty: boolean): Wording {
  const title = 'Leave while this is being sent?';
  if (!orderNumber) {
    return {
      title,
      message: `This purchase order has already been sent. Leaving will not cancel it: it may still be ${
        action === 'submitted' ? 'saved and submitted' : 'saved'}. Look for it in Purchase Orders before entering it again.`,
    };
  }
  if (isDirty) {
    return {
      title,
      message: `Your changes to ${orderNumber} have already been sent. Leaving will not cancel them: they may still be ${
        action === 'submitted' ? 'saved and the order submitted' : 'saved'}. Check the order in Purchase Orders.`,
    };
  }
  return {
    title,
    message: action === 'submitted'
      ? `${orderNumber} is saved, and its submission has already been sent. Leaving will not cancel it: the order may still be submitted. Check its status in Purchase Orders.`
      : `${orderNumber} has already been sent to be saved again. Leaving will not cancel it. Check the order in Purchase Orders.`,
  };
}

function uncertainResult(action: WriteStatus, orderNumber: string | null, isDirty: boolean): string {
  // The order or its changes are saved before a submission is sent, so here none was.
  const notSubmitted = action === 'submitted' ? ' No submission was sent.' : '';
  if (!orderNumber) return `We could not confirm whether this purchase order was saved. It may already be in Purchase Orders.${notSubmitted}`;
  if (isDirty) return `We could not confirm whether your changes to ${orderNumber} were saved. Check the order in Purchase Orders.${notSubmitted}`;
  return action === 'submitted'
    ? `${orderNumber} was saved, but we could not confirm its submission. It may already be submitted. Check its status in Purchase Orders.`
    : `We could not confirm whether ${orderNumber} was saved again. Check the order in Purchase Orders.`;
}

function uncertainWording(result: string, canRetry: boolean): Wording {
  const next = canRetry
    ? 'Stay here to retry it with the same details. After you leave, check the list before entering it again.'
    : 'Ask an admin to check it before entering it again.';
  return { title: 'Leave before this is confirmed?', message: `${result} ${next}` };
}

function outcomeWording(outcome: LeaveOutcome): Wording {
  if (outcome.kind === 'saved') {
    const submitted = outcome.status === 'submitted';
    return {
      title: submitted ? 'Purchase order submitted' : 'Purchase order saved',
      message: `${outcome.number} was ${submitted ? 'submitted' : 'saved as a draft'}. You can find it in Purchase Orders.`,
      stay: outcome.openOrder ? 'View order' : undefined,
    };
  }
  if (outcome.step === 'submit') {
    return { title: 'Submission refused', message: submitRefusedMessage(outcome.number) };
  }
  const title = 'Save refused';
  if (!outcome.number) return { title, message: 'The save was refused and no order was created.' };
  if (!outcome.hadEdits) return { title, message: resaveRefusedMessage(outcome.number) };
  return { title, message: `Your changes to ${outcome.number} were refused. Check the order in Purchase Orders.` };
}

/** A save ended between the click and this warning, so how it ended is not known here. */
function nothingUnsavedWording(orderNumber: string | null): Wording {
  const check = orderNumber ? ` Check ${orderNumber} in Purchase Orders for its current status.` : '';
  return { title: 'Leave this page?', message: `There are no unsaved changes on this page.${check}` };
}

function sentWording(props: NewPurchaseOrderLeaveDialogProps): Wording | null {
  const { write, action, orderNumber, isDirty, canRetry, outcome } = props;
  if (write === 'pending') return pendingWording(action, orderNumber, isDirty);
  if (write === 'uncertain') return uncertainWording(uncertainResult(action, orderNumber, isDirty), canRetry);
  if (!outcome) return isDirty ? null : nothingUnsavedWording(orderNumber);
  // Refused entries still on the form are ordinary unsaved edits again.
  if (outcome.kind === 'refused' && outcome.step === 'draft' && outcome.hadEdits && outcome.entriesKept) return null;
  return outcomeWording(outcome);
}

/** What leaving discards when the form holds unsaved entries. Undefined keeps the shared wording. */
function unsavedMessage(outcome: LeaveOutcome | null): string | undefined {
  if (outcome?.kind !== 'refused') return undefined;
  return outcome.number
    ? `Your changes to ${outcome.number} were refused. If you leave, they will be lost.`
    : 'The save was refused and no order was created. If you leave, what you entered will be lost.';
}

/**
 * The New PO leave warning. Unsaved edits use the shared "Discard changes" dialog. Once a save has been
 * sent, leaving cannot take it back, so this says what may still happen and where to find the order.
 */
export default function NewPurchaseOrderLeaveDialog(props: NewPurchaseOrderLeaveDialogProps) {
  const { open, outcome, onStay, onLeave } = props;
  if (!open) return null;
  const wording = sentWording(props);
  if (!wording) {
    return <UnsavedChangesModal open message={unsavedMessage(outcome)} onStay={onStay} onLeave={onLeave} />;
  }
  return createPortal((
    // Keyed by title: when the result arrives this is a new question, so it is announced, focus returns to
    // the safe button, and a click begun on the old question does not answer the new one.
    <Modal
      key={wording.title}
      open
      onClose={onStay}
      title={wording.title}
      size="alert"
      icon={PencilLine}
      iconClassName="bg-amber-50 text-amber-700"
      footer={
        <>
          <Button variant="secondary" onClick={onLeave} className={ALERT_BUTTON}>Leave page</Button>
          <Button onClick={onStay} data-autofocus className={ALERT_BUTTON}>{wording.stay ?? 'Stay on this page'}</Button>
        </>
      }
    >
      {wording.message}
    </Modal>
  ), document.body);
}
