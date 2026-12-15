import { assertRpcResult, supabase } from './db';
import { logNotificationFailure, notifyCreditLimitExceeded } from './notificationTriggers';
import { Sentry } from './sentry';

interface CreditLimitCheck {
  exceeded?: boolean;
  farm_name?: string;
  outstanding_ar?: number | null;
  credit_limit?: number | null;
}

export async function warnIfOverCreditLimit(
  customerId: string | null | undefined,
  toast: (variant: 'warning', message: string) => void
): Promise<void> {
  if (!customerId) return;

  let cl: CreditLimitCheck | null;
  try {
    const { data: creditCheck, error } = await supabase.rpc('check_customer_credit_limit', {
      p_customer_id: customerId,
    });
    if (error) throw error;
    cl = assertRpcResult<CreditLimitCheck | null>(creditCheck, 'check_customer_credit_limit');
  } catch (err) {
    // Non-blocking — a failed check must never break the calling flow, but it must not
    // look like "under the limit" either.
    Sentry.captureException(err, { tags: { source: 'credit_limit', action: 'check_customer_credit_limit' } });
    toast('warning', "Couldn't check this customer's credit limit. Check their balance before going ahead.");
    return;
  }

  if (cl && cl.exceeded) {
    if (cl.outstanding_ar === null && cl.credit_limit === null) {
      toast('warning', 'Over credit limit, talk to an admin');
      return;
    }
    const fmtUsd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
    toast('warning', `Credit limit warning: ${cl.farm_name} outstanding AR ${fmtUsd(cl.outstanding_ar ?? 0)} exceeds limit ${fmtUsd(cl.credit_limit ?? 0)}`);
    // notifyCreditLimitExceeded catches its own errors, so this cannot reject into the caller.
    void notifyCreditLimitExceeded(cl.farm_name ?? 'Unknown', cl.outstanding_ar ?? 0, cl.credit_limit ?? 0, customerId);
  }
}

export async function warnIfSavedDirectOrderOverCreditLimit(
  customerId: string | null | undefined,
  orderKey: string,
  markerFailed: boolean | undefined,
  toast: (variant: 'warning', message: string) => void,
): Promise<void> {
  if (!customerId) return;
  const reportFailure = (error: unknown) => {
    void logNotificationFailure('credit_limit_exceeded', error, 'customer', customerId);
  };

  // A refused or failed send matters only when an alert was due: Office is refused on role
  // for every order (#2815), so log it once the balance check says the limit is exceeded.
  let noticeError: unknown = null;
  try {
    let credit: CreditLimitCheck | null = null;
    if (!markerFailed) {
      const sendNotice = async () => {
        const result = await supabase.rpc('send_direct_order_credit_notice', { p_idempotency_key: orderKey });
        return result;
      };
      let notice = await sendNotice();
      // PostgREST leaves the code empty if the transport did not return a response.
      if (notice.error?.code === '') notice = await sendNotice();
      if (notice.error) noticeError = notice.error;
      if (!notice.error && notice.data !== null) {
        const checked = assertRpcResult<CreditLimitCheck & { notice_failed?: boolean }>(notice.data, 'send_direct_order_credit_notice');
        credit = checked;
        if (checked.notice_failed) reportFailure(new Error('Saved order credit notice could not be sent'));
      }
    } else {
      reportFailure(new Error('Order saved without credit notice authority'));
    }

    if (!credit) {
      const { data, error } = await supabase.rpc('check_customer_credit_limit', { p_customer_id: customerId });
      if (error) throw error;
      credit = assertRpcResult<CreditLimitCheck | null>(data, 'check_customer_credit_limit');
    }
    if (credit?.exceeded) {
      if (noticeError) reportFailure(noticeError);
      if (credit.outstanding_ar === null && credit.credit_limit === null) {
        toast('warning', 'Over credit limit, talk to an admin');
        return;
      }
      const fmtUsd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
      toast('warning', `Credit limit warning: ${credit.farm_name} outstanding AR ${fmtUsd(credit.outstanding_ar ?? 0)} exceeds limit ${fmtUsd(credit.credit_limit ?? 0)}`);
    }
  } catch (err) {
    // The balance is unknown, so a failed send may have been a lost alert: keep it.
    if (noticeError) reportFailure(noticeError);
    // A credit check never turns a saved order into a failed save, but must not look like "under the limit" either.
    Sentry.captureException(err, { tags: { source: 'credit_limit', action: 'check_customer_credit_limit' } });
    toast('warning', "Couldn't check this customer's credit limit. Check their balance before going ahead.");
  }
}
