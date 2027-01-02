import { assertRpcResult, supabase } from './db';

type Discount = {
  invoice_id: string;
  offer_cents: number;
  taken_cents: number;
  blocked: string | null;
  discount_date: string | null;
};

function validDiscount(row: Discount) {
  return row && Number.isSafeInteger(row.offer_cents) && row.offer_cents >= 0
    && Number.isSafeInteger(row.taken_cents) && row.taken_cents >= 0
    && (row.blocked === null || typeof row.blocked === 'string')
    && (row.discount_date === null || typeof row.discount_date === 'string');
}

// Each lookup is limited to 500 invoices. A failed lookup cannot change the saved payment.
export async function readPaymentDiscounts(ids: string[], current: () => boolean) {
  const rows: Discount[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    if (!current()) return null;
    const page = ids.slice(i, i + 500);
    try {
      const { data, error } = await supabase.rpc('get_invoice_early_pay', { p_invoice_ids: page });
      if (error) continue;
      const result = assertRpcResult<Discount[]>(data, 'get_invoice_early_pay');
      if (!Array.isArray(result)) continue;
      const byId = new Map<string, Discount | null>();
      for (const row of result) {
        if (row) byId.set(row.invoice_id, byId.has(row.invoice_id) || !validDiscount(row) ? null : row);
      }
      for (const id of page) {
        const row = byId.get(id);
        if (row) rows.push(row);
      }
    } catch {
      // Keep the other confirmed pages and report the missing details on the receipt.
    }
  }
  return current() ? rows : null;
}
