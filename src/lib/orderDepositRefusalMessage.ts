/**
 * T1.3 order deposits (20270505020000): the database's refusals in plain words. sanitizeError calls this; null when
 * the message is not one of them. The amounts and the order number come from the server sentence as written.
 */
const PLAIN: Array<[RegExp, string]> = [
  [/^NOT_AUTHORIZED: only an active admin or Office user can (?:take a payment|use prepay) on an order/,
    'Nothing was saved. Only an admin or Office user can take a payment or use prepay on an order.'],
  [/^NOT_AUTHORIZED: you cannot read this (?:order|customer)'s (?:order )?deposits/, "You can't see the payments on this order. Ask the office."],
  [/^INVALID_AMOUNT: the (?:payment|amount) must be more than \$0\.00/, 'Nothing was saved. Enter an amount above $0.00.'],
  [/^ORDER_PAYMENT_CHECK_TODAY_ONLY\b/,
    'Nothing was saved. A payment taken on an order is a check dated today. Record any other payment under Payments, then use customer prepay on the order.'],
  [/^CHECK_NUMBER_REQUIRED: enter the check number \(letters or digits\)/, 'Nothing was saved. Enter the check number (letters or digits).'],
  [/^CHECK_NUMBER_REQUIRED\b/, 'Nothing was saved. Enter the check number.'],
  // The raw text is only the order's id.
  [/^ORDER_NOT_FOUND: [0-9a-f-]{36}$/, 'Nothing was saved. This order could not be found. Reload the page.'],
  // Use prepay does not wait while someone else is saving this customer. As a deadlock is said (orderPaymentRefusal).
  [/^ORDER_DEPOSIT_CUSTOMER_BUSY\b/, 'Someone else was saving this customer at the same moment. Nothing was saved. Try again.'],
  [/^ORDER_CHANGED\b/, 'Nothing was saved. The order changed while this was saving. Reload the order and try again.'],
  // The state is the database's own word (order_state), as the status chip says it. Closed: payments go on its invoice.
  [/^ORDER_NOT_OPEN: order \S+ is closed\b/, 'This order is closed. Record payments on its invoice. Nothing was saved.'],
  [/^ORDER_NOT_OPEN\b/, "This order was cancelled, voided or deleted a moment ago. It can't take a payment. Nothing was saved."],
  [/^NOTE_REQUIRED: say why this payment is being released/, 'Nothing was saved. Say why, in a few words.'],
  // Trigger zz_order_deposit_keep_customer: an order with deposit entries keeps its customer (no screen changes it today).
  [/^ORDER_HAS_DEPOSITS\b/,
    'Nothing was saved. This order has payments recorded for its customer. Its customer cannot be changed. Release what is held, then make a new order for the other customer.'],
];

export function orderDepositRefusalMessage(message: string): string | null {
  // Raised when any screen tries to spend, refund, edit down or delete prepay that an order holds.
  // Every order that holds part of the credit, each with its own amount, as the database lists them.
  const held = /^ORDER_DEPOSIT_HELD: this prepay is held for (order .+?); \$[\d,.]+ would be left/.exec(message);
  // Nothing applies held money by itself: it is released on its order, then applied like any prepay.
  // The database ends it "Release it on the order first, or pick another credit."; said once, as the database says it.
  if (held) return `Nothing was saved. This prepay is held for ${held[1]}. Release it on the order first, or pick another credit.`;
  // For a caller who may not read the deposits (no orders named): as the database says it, nothing added they cannot do.
  if (/^ORDER_DEPOSIT_HELD: Some of this prepay is held for orders\. Ask the office\./.test(message)) return 'Nothing was saved. Some of this prepay is held for orders. Ask the office.';
  const notEnough = /^PREPAY_NOT_ENOUGH: this customer has \$([\d,.]+) of prepay free to use;/.exec(message);
  if (notEnough) return `Nothing was saved. Only $${notEnough[1]} of customer prepay is available. Enter $${notEnough[1]} or less.`;
  const paid = /^ORDER_ALREADY_PAID: order \S+ needs only \$([\d,.]+) more;/.exec(message);
  if (paid) return `Nothing was saved. This order only needs $${paid[1]}. Enter $${paid[1]} or less.`;
  const overHeld = /^RELEASE_MORE_THAN_HELD: \$([\d,.]+) of this payment is held for order/.exec(message);
  if (overHeld) return `Nothing was saved. Only $${overHeld[1]} is still held on this payment. Enter $${overHeld[1]} or less.`;
  return PLAIN.find(([pattern]) => pattern.test(message))?.[1] ?? null;
}
