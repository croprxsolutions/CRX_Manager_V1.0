import { useRef } from 'react';
import { fingerprintIntentPayload, generateIdempotencyKey, getIdempotencyBindingRejection, isDefinitiveRpcRejection } from '../lib/idempotency';
import { clearPendingRetryIfMatching, createPendingRetryIfAbsent, hasPendingRetry, inspectPendingRetry } from '../lib/pendingRetry';
import { readDuplicateOutcome } from '../lib/paymentDuplicate';

type Confirmation = { token: string; paymentDate?: string };
type Save = { actorId: string; args: object; confirmation?: Confirmation };

function isSave(value: unknown): value is Save {
  const save = value as Partial<Save> | null;
  return typeof save?.actorId === 'string' && !!save.args && typeof save.args === 'object'
    && (save.confirmation === undefined || (typeof save.confirmation?.token === 'string'
      && (save.confirmation.paymentDate === undefined || typeof save.confirmation.paymentDate === 'string')));
}

const cannotRetry = 'Cannot safely retry this payment. Check Payment History or Prepay Credits before entering it again.';

function keptPayment(name: string, actorId: string, args: object) {
  const inspected = inspectPendingRetry(name, isSave, actorId);
  if (inspected.kind === 'absent') return null;
  if (inspected.kind !== 'valid' || inspected.pending.expired) throw new Error(cannotRetry);
  // The hash only locates the entry. Never trade one unresolved save for another.
  if (JSON.stringify(inspected.pending.request.args) !== JSON.stringify(args)) throw new Error(cannotRetry);
  return inspected.pending;
}

function paymentRefused(error: { message: string; code?: string }, retry: boolean) {
  const binding = getIdempotencyBindingRejection(error);
  if (binding === 'actor' || binding === 'intent') return true;
  if (!isDefinitiveRpcRejection(error) || error.message.startsWith('IDEMPOTENCY_')) return false;
  // A timeout or authorization failure can happen before replay and cannot settle an earlier send.
  return !retry || (error.code === 'P0001' && !/^(Not auth|AUTH_REQUIRED|ACTOR_MISMATCH|NOT_AUTHORIZED)/.test(error.message));
}

export function usePaymentRetry(operation: 'allocate_payment' | 'create_prepay_check_splits', actorId: string, invoiceId = '') {
  const prefix = `${operation}:${actorId}:${invoiceId}:`;
  const warning = useRef<{ name: string; key: string } | null>(null);
  const nameFor = (args: object) => prefix + fingerprintIntentPayload(args);

  function begin(args: object, confirmation?: Confirmation) {
    if (!actorId) throw new Error(cannotRetry);
    const name = nameFor(args);
    const kept = keptPayment(name, actorId, args);
    const reviewed = confirmation && warning.current?.name === name ? warning.current.key : undefined;
    if (confirmation && !reviewed) throw new Error(cannotRetry);
    const key = kept?.key ?? reviewed ?? generateIdempotencyKey(operation, actorId);
    const request = kept?.request ?? { actorId, args, confirmation };
    if (!kept && !createPendingRetryIfAbsent(name, { key, request, sentAt: Date.now() })) {
      throw new Error('Payment not sent. This tab could not keep a recovery copy. Check browser storage before retrying.');
    }
    const clear = () => clearPendingRetryIfMatching({ name, actorId, key, request, isValidRequest: isSave });
    return {
      key,
      confirmation: request.confirmation,
      success: clear,
      refused(error: { message: string; code?: string }) {
        if (readDuplicateOutcome(error)) {
          // The refusal rolled back. Only the open Record Anyway warning still needs this key.
          warning.current = { name, key };
          clear();
        } else if (paymentRefused(error, !!kept)) {
          clear();
        }
      },
    };
  }

  return {
    begin,
    pending: (args: object) => inspectPendingRetry(nameFor(args), isSave, actorId).kind === 'valid',
    notice: hasPendingRetry(prefix)
      ? 'An earlier payment is unconfirmed. Check the receipt before retrying. Changing the details starts a separate payment.'
      : null,
  };
}
