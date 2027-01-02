export interface PaymentReceipt {
  success: boolean;
  allocation_set_id: string;
  total_allocated_cents: number;
  prepay_created_cents: number;
  invoices_paid: number;
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

// The reply must describe the payment that was sent. allocate_payment pays each invoice exactly what was asked and
// puts the rest in prepay, and a replay returns the first reply to the same request, so an honest reply always matches.
// Anything else is unconfirmed.
export function requireConfirmedReceipt(result: PaymentReceipt, sent: { cents: number; allocatedCents: number }) {
  if (result?.success !== true || typeof result.allocation_set_id !== 'string'
    || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(result.allocation_set_id)
    || !count(result.total_allocated_cents) || !count(result.prepay_created_cents) || !count(result.invoices_paid)
    || result.total_allocated_cents !== sent.allocatedCents || result.prepay_created_cents !== sent.cents - sent.allocatedCents) {
    throw new Error('Payment was not confirmed. Check Payment History or ask the office before entering it again.');
  }
}
