/**
 * What get_payments_received returns for allocation-set fixtures: one counted row per active, dated Record Payment
 * (the database list's payment branch). Tests add Prepay Credits checks or returns themselves.
 */
type Row = Record<string, unknown>;

export function receivedFromSets(sets: ReadonlyArray<Row>): Row[] {
  return sets.filter((s) => s.entity_type === 'payment' && s.is_active && s.payment_date).map((s) => ({
    kind: 'payment', day: s.payment_date, customer_id: s.customer_id,
    farm_name: (s.customers as { farm_name?: string } | null)?.farm_name ?? null, reference: s.check_number ?? s.reference_number,
    cents: s.total_payment_cents ?? s.total_allocated_cents ?? 0, counts: true, payment_id: s.id, credit_id: null,
    paid_on: s.payment_date, bank_returned_on: null,
  }));
}
