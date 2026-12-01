/**
 * notificationTriggers.ts — Automated notification triggers
 * GAP FIX #17: Automated Notifications
 *
 * This module provides functions that fire notifications when a page
 * completes an action. Time-based checks (low stock, expiring quotes)
 * run in the database's morning cron job, not here.
 *
 * Notifications are created in the `notifications` table and shown
 * on the Notifications page.
 *
 * Failed notifications are logged to `failed_notifications` table
 * for admin visibility and automatic retry.
 */
import { assertRpcResult, supabase } from './db';
import { isNetworkFailure } from './deliveryEvidence';
import type { Json } from '../types/supabase';
import { Sentry } from './sentry';
import { createNotification, notifyAdmins } from './activityLogger';
import { parseLocalDate } from './dateUtils';

async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

/**
 * Log a notification failure to the failed_notifications table.
 * This replaces silent console.error swallowing with persistent tracking.
 */
export async function logNotificationFailure(
  notificationType: string,
  error: unknown,
  entityType?: string,
  entityId?: string,
  payload?: Record<string, unknown>
): Promise<void> {
  const errorMessage = error instanceof Error ? error.message : String(error);

  // Report to Sentry for visibility.
  //
  // This must not be able to reject. Every notify* helper awaits this from its
  // own catch block, and several are awaited by callers AFTER a money/inventory
  // RPC has committed and its idempotency intent has been retired (e.g. the
  // damaged-receiving notification in PurchaseOrderDetail). An exception
  // escaping here would report a committed receive as failed, and the operator's
  // retry would mint a fresh key and receive the same goods twice.
  try {
    Sentry.captureException(error, { tags: { source: 'notification_failure', notification_type: notificationType } });
  } catch {
    // Reporting the reporter is not possible; drop it rather than break the caller.
  }

  try {
    // .throwOnError() matters here: Supabase RESOLVES with { error } rather than
    // rejecting, so a plain await swallowed a failed insert entirely — the alert
    // was lost AND no failure row and no Sentry breadcrumb recorded that it was
    // lost. RETURNS void, so this is the fire-and-forget form; the catch below
    // turns it back into a Sentry report.
    await supabase.rpc('log_failed_notification', {
      p_notification_type: notificationType,
      p_entity_type: entityType ?? undefined,
      p_entity_id: entityId ?? undefined,
      p_error_message: errorMessage,
      p_payload: (payload ?? {}) as Json,
      p_idempotency_key: crypto.randomUUID(),
    }).throwOnError();
  } catch (logErr) {
    // Last-resort: if even logging fails, report to Sentry — and swallow a
    // failure from the reporter itself, for the same reason as above.
    try {
      Sentry.captureException(logErr, { tags: { source: 'notification_failure_log', notification_type: notificationType } });
    } catch {
      // Nothing left to report through.
    }
  }
}

/**
 * Notify an applicator when a job is dispatched/assigned to them — either the
 * whole-job legacy assign (JobDetail assigning jobs.applicator_id) or a
 * per-location dispatch (DispatchWizard / DispatchBoard reassign).
 * U12 (2026-07-06): applicators had NO
 * notification at all before this — verified by grepping JobDetail.tsx/
 * DispatchWizard.tsx/DispatchBoard.tsx for any notify-style/createNotification
 * call around the assign/dispatch RPCs; none existed.
 */
export async function notifyApplicatorDispatched(
  applicatorId: string,
  jobNumber: string,
  customerName: string,
  jobDate: string | null,
  jobId: string
) {
  try {
    // parseLocalDate, not new Date(): jobs.job_date is a bare YYYY-MM-DD, which
    // new Date() parses as UTC midnight → the message names the PREVIOUS day in
    // US timezones (U12 Codex P2).
    const dateLabel = jobDate ? parseLocalDate(jobDate).toLocaleDateString() : 'an upcoming date';
    await createNotification(
      applicatorId,
      'New Job Assigned',
      `You've been assigned job ${jobNumber} for ${customerName} on ${dateLabel}`,
      'job_dispatched',
      'job',
      jobId
    );
  } catch (err) {
    await logNotificationFailure('job_dispatched', err, 'job', jobId, {
      context: 'notifyApplicatorDispatched',
      applicatorId,
      jobNumber,
    });
  }
}

/**
 * Notify an applicator when a job THEY were assigned to gets rescheduled to a
 * different date (job_date changed while the same applicator stays assigned).
 */
export async function notifyApplicatorRescheduled(
  applicatorId: string,
  jobNumber: string,
  customerName: string,
  newJobDate: string | null,
  jobId: string
) {
  try {
    // parseLocalDate — same UTC-midnight-shift reason as notifyApplicatorDispatched.
    const dateLabel = newJobDate ? parseLocalDate(newJobDate).toLocaleDateString() : 'an unscheduled date';
    await createNotification(
      applicatorId,
      'Job Rescheduled',
      `Job ${jobNumber} for ${customerName} was moved to ${dateLabel}`,
      'job_rescheduled',
      'job',
      jobId
    );
  } catch (err) {
    await logNotificationFailure('job_rescheduled', err, 'job', jobId, {
      context: 'notifyApplicatorRescheduled',
      applicatorId,
      jobNumber,
    });
  }
}

/**
 * Notify an applicator when they're REMOVED from a job — the whole-job
 * applicator was changed/cleared, or their per-location dispatch was
 * undispatched/reassigned to someone else. Lets them know it's off their plate
 * without them discovering it only when the card silently disappears.
 */
export async function notifyApplicatorUndispatched(
  applicatorId: string,
  jobNumber: string,
  customerName: string,
  jobId: string
) {
  try {
    await createNotification(
      applicatorId,
      'Job Removed From Your Schedule',
      `Job ${jobNumber} for ${customerName} is no longer assigned to you`,
      'job_undispatched',
      'job',
      jobId
    );
  } catch (err) {
    await logNotificationFailure('job_undispatched', err, 'job', jobId, {
      context: 'notifyApplicatorUndispatched',
      applicatorId,
      jobNumber,
    });
  }
}

/**
 * Notify relevant people when an order status changes.
 * Call this from OrderDetail when status is updated.
 */
export async function notifyOrderStatusChange(
  orderId: string,
  orderNumber: string,
  customerName: string,
  newStatus: string,
  createdBy?: string
) {
  try {
    const title = `Order ${newStatus.replace('_', ' ')}`;
    const message = `Order ${orderNumber} for ${customerName} is now ${newStatus.replace('_', ' ')}`;

    // Notify admins
    await notifyAdmins(title, message, 'order_status', 'order', orderId);

    // Also notify the creator if different from admins
    // PR-07 follow-up: read role via profile_public_view so non-admin
    // callers can still resolve another user's role (admin-or-self RLS
    // would block this on `from('profiles')`).
    if (createdBy) {
      const { data: profile } = await supabase
        .from('profile_public_view')
        .select('role')
        .eq('id', createdBy)
        .maybeSingle();

      if (profile && profile.role !== 'admin') {
        await createNotification(createdBy, title, message, 'order_status', 'order', orderId);
      }
    }
  } catch (err) {
    await logNotificationFailure('order_status', err, 'order', orderId, {
      context: 'notifyOrderStatusChange',
      orderNumber,
      newStatus,
    });
  }
}

/**
 * Notify admins when a large order is created (above threshold).
 * Call this from QuoteBuilder's handleConvertToOrder.
 */
export async function notifyLargeOrder(
  orderId: string,
  orderNumber: string,
  customerName: string,
  totalPrice: number,
  threshold: number = 50000
) {
  if (totalPrice < threshold) return;

  try {
    await notifyAdmins(
      'Large Order Created',
      `Order ${orderNumber} for ${customerName} — $${totalPrice.toLocaleString()} (above $${threshold.toLocaleString()} threshold)`,
      'large_order',
      'order',
      orderId
    );
  } catch (err) {
    await logNotificationFailure('large_order', err, 'order', orderId, {
      context: 'notifyLargeOrder',
      orderNumber,
      totalPrice,
    });
  }
}

/**
 * Notify admins when PO items are received in damaged/wrong condition.
 * Call this from PurchaseOrderDetail after receive_po_items() completes.
 */
export async function notifyDamagedReceiving(
  poNumber: string,
  damagedItems: Array<{ productName: string; quantity: number; condition: string }>,
  poId: string,
  receiptIntentIds: string[],
) {
  if (!damagedItems || damagedItems.length === 0) return;
  if (receiptIntentIds.length === 0) return;

  try {
    const receiptIntentDigest = await sha256Hex(
      JSON.stringify([...receiptIntentIds].sort()),
    );
    const summary = damagedItems
      .map((i) => `${i.productName} (${i.quantity} — ${i.condition})`)
      .join(', ');

    // RETURNS void — use .throwOnError() so the regex coverage check sees
    // this as fire-and-forget (no `=` capture). Errors funnel through the
    // outer catch and into logNotificationFailure with the same shape.
    await supabase.rpc('notify_damaged_receiving', {
      p_po_number: poNumber,
      p_items_summary: summary,
      p_po_id: poId,
      // The receive RPC returns immutable receiving-record IDs. Binding the
      // notification to that set makes a lost-response retry replay safely
      // instead of emitting a second damaged-receipt alert.
      p_idempotency_key: `damaged-receiving:${poId}:${receiptIntentDigest}`,
    }).throwOnError();
  } catch (err) {
    await logNotificationFailure('damaged_receiving', err, 'purchase_order', poId, {
      context: 'notifyDamagedReceiving',
      poNumber,
    });
  }
}

/**
 * Notify admins when a customer's credit limit is exceeded by a new order.
 * Call this from NewOrder after order creation.
 */
export async function notifyCreditLimitExceeded(
  customerName: string,
  outstandingAR: number,
  creditLimit: number,
  customerId: string
) {
  if (outstandingAR <= creditLimit) return;

  try {
    await notifyAdmins(
      'Credit Limit Exceeded',
      `${customerName} outstanding AR $${outstandingAR.toLocaleString()} exceeds credit limit $${creditLimit.toLocaleString()}`,
      'credit_limit_exceeded',
      'customer',
      customerId
    );
  } catch (err) {
    await logNotificationFailure('credit_limit_exceeded', err, 'customer', customerId, {
      context: 'notifyCreditLimitExceeded',
      customerName,
      outstandingAR,
      creditLimit,
    });
  }
}

/** Send ordinary completion and remainder notices from the original saved interactive receipt. */
export async function notifySavedDeliveryCompletion(deliveryId: string, completionKey: string, noticeKey: string) {
  const operation = 'notify_saved_delivery_completion';
  const args = {
    p_delivery_id: deliveryId,
    p_completion_key: completionKey,
    p_idempotency_key: noticeKey,
  };

  try {
    for (const attempt of [1, 2]) {
      let result: { status?: string };
      try {
        const { data, error } = await supabase.rpc('notify_saved_delivery_completion', args);
        if (error) throw new Error(error.message);
        result = assertRpcResult<{ status?: string }>(data, 'notify_saved_delivery_completion');
      } catch (error) {
        if (attempt === 1 && isNetworkFailure(error)) continue;
        throw error;
      }

      if (result.status === 'sent') return;
      if (result.status !== 'pending') throw new Error('Unexpected saved delivery notice result');
    }
    throw new Error('Saved delivery notices remain pending after retry');
  } catch (error) {
    await logNotificationFailure('delivery_completed', error, 'delivery', deliveryId, { context: operation });
  }
}
