import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('../../lib/db', async () => ({
  supabaseUntyped: { rpc: (...args: unknown[]) => rpc(...args) },
  assertRpcResult: (data: unknown, name: string) => { if (data === null) throw new Error(`${name} returned nothing`); return data; },
  sanitizeError: (await vi.importActual<typeof import('../../lib/errorSanitizer')>('../../lib/errorSanitizer')).sanitizeError,
}));
const captureException = vi.hoisted(() => vi.fn());
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException } }));

import {
  billingProblem, cannotCompareText, gateText, makeFieldJobInvoices, postBlockedText, priceOptions, readFieldJobBilling, readProblem, reasonText,
  noChargeReason, pickChanges, pickFacts, sendBackBlockedText, sendWithRetryKey, typedPrice, type BillPrice,
} from './fieldJobBillingModel';
import { formatCents } from '../../lib/money';
import { billLine, billPreview, billPrice } from './fieldJobBilling.fixtures';

/** A refusal as PostgREST gives it. */
const refusal = (message: string) => ({ code: 'P0001', message, details: null, hint: null });
const migration = (name: string) => readFileSync(`supabase/migrations/${name}.sql`, 'utf8');
const made = { success: true };

beforeEach(() => { rpc.mockReset(); captureException.mockReset(); });

describe('field billing refusals', () => {
  it('shows the sentence the database wrote, without its code', () => {
    expect(billingProblem(refusal('FIELD_BILLING_BELOW_COST: Weedout is priced below cost.')))
      .toEqual({ code: 'FIELD_BILLING_BELOW_COST', text: 'Weedout is priced below cost.', unanswered: false });
  });

  it('uses its own words where the database text names a code or a key', () => {
    expect(billingProblem(refusal('FIELD_BILLING_NOT_READY: Not ready: PRICE_PICK_NEEDED')).text).not.toMatch(/[A-Z]_[A-Z]/);
    expect(billingProblem(refusal('JOB_HAS_BATCHED_COMMISSIONS')).text).toMatch(/payout that is still open/);
  });

  it('has words for every refusal these five calls raise themselves', () => {
    const bodies = [['20270504080000_field_billing_preview', 'choose_field_job_billing'], ['20270505030000_field_billing_before_invoices', 'choose_field_job_billing'],
      ['20270507023000_field_job_invoices', 'invoice_field_job'], ['20270507023000_field_job_invoices', 'return_field_job_invoices'],
      ['20270507023000_field_job_invoices', 'get_field_job_invoices'], ['20270507023000_field_job_invoices', 'set_field_billing_start_date']]
      .map(([file, name]) => new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\([\\s\\S]*?AS \\$(\\w*)\\$([\\s\\S]*?)\\$\\1\\$`).exec(migration(file))?.[2] ?? '');
    const raised = new Set(bodies.flatMap((body) => [...body.matchAll(/RAISE EXCEPTION\s+'([A-Z]+(?:_[A-Z0-9]+)+)/g)].map((m) => m[1])));
    expect(raised.size).toBeGreaterThan(20);
    for (const code of raised) expect(billingProblem(refusal(`${code}: A sentence.`)).text).not.toContain(code);
    // The two of them that are a fault, not something a person did: no screen can send a request the second one refuses.
    expect(captureException.mock.calls.map(([error]) => (error as Error).message).sort())
      .toEqual(['FIELD_BILLING_TOTAL_MISMATCH: A sentence.', 'Field billing has no words for a refusal FIELD_BILLING_READ_COMMITTED']);
  });

  it("uses the shared words for another guard's refusal", () => {
    expect(billingProblem(refusal('INVOICE_GROUP_BUSY')).text).toMatch(/being posted or saved right now/);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('never shows an unknown code, and reports it once', () => {
    const problem = billingProblem(refusal('FIELD_BILLING_SOMETHING_NEW: internal words'));
    expect(problem.text).toBe('This did not go through. Refresh the job and try again. If it stays, tell the office.');
    billingProblem(refusal('FIELD_BILLING_SOMETHING_NEW: internal words'));
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it('never shows database text without a code of ours, and reports each such fault once', () => {
    const problem = () => billingProblem({ code: '22023', message: 'argument p_state of row 7 is not usable' });
    expect(problem().text).toBe('This did not go through. Refresh the job and try again. If it stays, tell the office.');
    problem();
    expect(captureException).toHaveBeenCalledTimes(1);
    // One with no database code at all: its wording tells it from others.
    for (const message of ['Unexpected answer 12', 'Unexpected answer 13', 'Another answer']) billingProblem(new Error(message));
    expect(captureException).toHaveBeenCalledTimes(3);
    // Two faults can share a database code.
    billingProblem({ code: '22023', message: 'argument p_kind is not usable' });
    expect(captureException).toHaveBeenCalledTimes(4);
  });

  it('reports a code that is never a person’s doing, also one that has words', () => {
    for (const code of ['FIELD_BILLING_TOTAL_MISMATCH: The invoices do not add up.', 'IDEMPOTENCY_RESULT_INVALID', 'IDEMPOTENCY_RECEIPT_MISSING', 'IDEMPOTENCY_INTENT_MISMATCH']) billingProblem(refusal(code));
    expect(captureException).toHaveBeenCalledTimes(4);
  });

  it('says what changed under a price dialog, and that something did when it is neither amount nor price', () => {
    const seen = { state: 's1', id: 'P1', name: 'Weedout', amount: '2 gal', price: '$1.00 per gal' };
    expect(pickChanges(seen, { ...seen, state: 's2', amount: '4 gal', price: '$2.00 per gal' }))
      .toBe('The job changed while this was open: the amount went from 2 gal to 4 gal, and the price went from $1.00 per gal to $2.00 per gal.');
    expect(pickChanges(seen, { ...seen, state: 's2' })).toMatch(/^Something else on the job changed/);
    expect(pickChanges({ ...seen, price: "Each payer's own" }, { ...seen, state: 's2', price: "Each payer's own" })).toMatch(/one of those may be what changed/);
  });

  it('still says each payer has their own spray rate while one farm has none', () => {
    const service = { service_id: 'S1', name: 'Ground', billed: true, acres: 40, stored_rate_cents: 800, rate_cents: 800, source: 'spray_day' as const, pick: null, pick_lapsed: false };
    const spraying = (over = {}) => billPreview({ service, lines: [billLine({ kind: 'service', product_id: null, unit_price_cents: null, amount_cents: null, ...over })] });
    expect(pickFacts(spraying({ one_price: false }), null)?.price).toBe("Each payer's own");
    expect(pickFacts(spraying({ one_price: true }), null)?.price).toBe('$8.00 per acre');
  });

  it('prints every total exactly up to $70 trillion, far past what one line can hold ($10 trillion)', () => {
    for (const cents of [1, 1e15 - 1, 7_036_874_417_766_399]) expect(formatCents(cents).replace(/[$,.]/g, '')).toBe(String(cents).padStart(3, '0'));
  });

  it('tells a lost reply from a refusal', () => {
    expect(billingProblem(new TypeError('Failed to fetch'))).toMatchObject({ unanswered: true, code: null });
    expect(readProblem(new TypeError('Failed to fetch'))).toBe('No answer came back.');
  });
});

describe('sendWithRetryKey', () => {
  it('sends the same key after a lost reply, and a new one once it is confirmed', async () => {
    const keys: string[] = [];
    const call = (answer: () => Promise<typeof made>) => (key: string) => { keys.push(key); return answer(); };
    const lost = await sendWithRetryKey('u1', 'invoice_field_job', ['J1', 0, 's1'], call(() => Promise.reject(new TypeError('Failed to fetch'))));
    expect(lost).toMatchObject({ ok: false, problem: { unanswered: true } });
    expect(await sendWithRetryKey('u1', 'invoice_field_job', ['J1', 0, 's1'], call(async () => made))).toEqual({ ok: true, result: made });
    expect(keys[1]).toBe(keys[0]);
    await sendWithRetryKey('u1', 'invoice_field_job', ['J1', 0, 's1'], call(async () => made));
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('gives another person, job state or number of earlier sets its own key', async () => {
    const keys: string[] = [];
    const lose = (key: string) => { keys.push(key); return Promise.reject(new TypeError('Failed to fetch')); };
    await sendWithRetryKey('u1', 'invoice_field_job', ['J2', 0, 's1'], lose);
    await sendWithRetryKey('u2', 'invoice_field_job', ['J2', 0, 's1'], lose);
    await sendWithRetryKey('u1', 'invoice_field_job', ['J2', 0, 's2'], lose);
    await sendWithRetryKey('u1', 'invoice_field_job', ['J2', 1, 's1'], lose);
    expect(new Set(keys).size).toBe(4);
  });

  it('drops a key that belongs to something else', async () => {
    const keys: string[] = [];
    const taken = (key: string) => { keys.push(key); return Promise.reject(refusal('IDEMPOTENCY_KEY_REUSED: That key was used.')); };
    expect(await sendWithRetryKey('u1', 'x', ['J3'], taken)).toMatchObject({ problem: { text: 'This was not sent. Press the button again.' } });
    await sendWithRetryKey('u1', 'x', ['J3'], taken);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('an answer without a confirmation is not a success', async () => {
    expect(await sendWithRetryKey('u1', 'y', ['J4'], async () => ({ success: false }))).toMatchObject({ ok: false, problem: { unanswered: true } });
  });
});

describe('field billing calls', () => {
  it('asks what the job would bill only when it has no invoices', async () => {
    rpc.mockResolvedValueOnce({ data: { set: { invoice_group_id: 'G1' } }, error: null });
    expect((await readFieldJobBilling('J1')).preview).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
    rpc.mockResolvedValueOnce({ data: { set: null }, error: null }).mockResolvedValueOnce({ data: { state: 's1' }, error: null });
    expect((await readFieldJobBilling('J1')).preview).toEqual({ state: 's1' });
  });

  it('makes invoices from the state shown, and sends no amount', async () => {
    rpc.mockResolvedValueOnce({ data: made, error: null });
    await makeFieldJobInvoices('J1', 's1', null, 'k1');
    expect(rpc).toHaveBeenCalledWith('invoice_field_job', { p_job_id: 'J1', p_state: 's1', p_below_cost_reason: null, p_idempotency_key: 'k1' });
  });
});

describe('field billing words', () => {
  const codesOf = (constant: RegExp) => [...migration('20270504080000_field_billing_preview').matchAll(constant)].map((m) => m[1]);

  it('names the product or field and never a code, for each question', () => {
    const codes = ['ALREADY_INVOICED', 'NOT_CLOSED', 'ENDED_UNSPRAYED', 'CORRECTION_OPEN', 'DECISION_NEEDED', 'ZERO_PRICE', 'UNIT_CHANGED', 'PRICE_PICK_NEEDED',
      'COST_MISSING', 'SERVICE_RATE_NEEDED', 'FIELD_PAYER_MISSING', 'AMOUNT_NOT_SETTLED', 'NOTHING_TO_BILL'];
    for (const code of codes) {
      expect(reasonText({ code, product_name: 'Weedout', field_name: 'North', service_name: 'Ground', why: ['quote'] })).not.toMatch(/[A-Z]_[A-Z]|undefined|null/);
    }
    expect(reasonText({ code: 'PRICE_PICK_NEEDED', product_name: 'Weedout', why: ['quote', 'job_unit'] }))
      .toBe("Weedout: choose one price for everyone on the job, because the customer was quoted a different price; the job's price does not come to whole cents in the unit it is stocked in.");
    expect(reasonText({ code: 'PRICE_PICK_NEEDED', product_name: 'Weedout', why: ['payer_quotes'], payers: ['Lake Farm'] }))
      .toBe('Weedout: fix or resend the quote, or choose one price for everyone on the job, because the Firm quotes of Lake Farm do not give one price.');
    expect(reasonText({ code: 'PRICE_PICK_NEEDED', product_name: 'Weedout', why: ['payer_no_price'], payers: ['Lake Farm'] }))
      .toBe('Weedout: choose one price for everyone on the job, because there is no price for Lake Farm.');
    // Every reason the preview can give is one of these.
    const sent = new Set(codesOf(/'code',\s*'([A-Z_]+)'/g));
    expect([...sent].filter((code) => !codes.includes(code))).toEqual([]);
    expect(captureException).not.toHaveBeenCalled();
    expect(reasonText({ code: 'BRAND_NEW' })).not.toContain('BRAND_NEW');
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it('says plainly what stops billing, posting and sending back', () => {
    for (const text of [gateText('NO_START_DATE'), gateText('NEW_ONE'), postBlockedText('MEMBER_VOIDED')!, postBlockedText('NEW_ONE')!,
      sendBackBlockedText('POSTED_MEMBER_VOIDED'), sendBackBlockedText('NEW_ONE')]) expect(text).not.toMatch(/[A-Z]_[A-Z]/);
    expect(postBlockedText('POSTED')).toBeNull();
    expect(postBlockedText(null)).toBeNull();
  });

  it('says of every unknown amount that it cannot be compared, with its product', () => {
    for (const why of ['amount', 'price', 'too_large', 'unit', 'shared_differently'] as const) {
      expect(cannotCompareText({ product_id: 'P1', name: 'Weedout', customer_supplied: false, why })).toMatch(/^Weedout cannot be compared: .+\.$/);
    }
    expect(cannotCompareText({ product_id: 'P1', name: 'Weedout', customer_supplied: true, why: 'amount' })).toMatch(/^Weedout \(customer's own\) cannot/);
  });

  it('takes a typed price only as exact cents', () => {
    expect(typedPrice('$1,234.50')).toEqual({ cents: 123450 });
    expect(typedPrice('.5')).toEqual({ cents: 50 });
    expect(typedPrice('0')).toEqual({ cents: 0 });
    for (const bad of ['', 'abc', '-5', '1e3', '12.345', '.', '1.2.3']) expect(typedPrice(bad)).toHaveProperty('problem');
  });

  it('reads a comma only between thousands, and never guesses at another', () => {
    expect(typedPrice('1,234,567')).toEqual({ cents: 123456700 });
    expect(typedPrice('$12,345.5')).toEqual({ cents: 1234550 });
    for (const unclear of ['$1,23', '1,23', '12,50', '1,2345', '1234,567', ',500', '1,,234', '1,234,5', '12.3,4', '100,']) {
      expect(typedPrice(unclear), unclear).toEqual({ problem: 'This price is not clear. Enter it such as 1234.50.' });
    }
    expect(typedPrice('123,456,789')).toHaveProperty('problem');
  });

  it('starts the below-cost reason from the reasons given for no charge', () => {
    const pick = (reason: string | null) => ({ id: 'K', reason, by: 'u', by_name: 'Olive', at: '2026-12-02T15:00:00Z' });
    const free = (id: string, name: string, reason: string | null) => ({
      line: billLine({ product_id: id, name, unit_price_cents: 0, amount_cents: 0, below_cost: true }),
      price: billPrice({ product_id: id, product_name: name, price_cents: 0, source: 'typed', pick: pick(reason) }) });
    const preview = (...all: ReturnType<typeof free>[]) => billPreview({ lines: all.map((a) => a.line), prices: all.map((a) => a.price) });
    const wetter = free('P1', 'Wetter', ' In the spray price ');
    const foamer = free('P2', 'Foamer', 'Sample');
    expect(noChargeReason(preview(wetter))).toBe('In the spray price');
    expect(noChargeReason(preview(wetter, foamer))).toBe('Wetter: In the spray price; Foamer: Sample');
    // A line that is below cost but not free is not explained by the free one's reason, so that one is named.
    const cheap = { ...free('P2', 'Weedout', 'Matched a price'), line: billLine({ product_id: 'P2', name: 'Weedout', below_cost: true }) };
    expect(noChargeReason(preview(wetter, cheap))).toBe('Wetter: In the spray price');
    expect(noChargeReason(preview(cheap))).toBe('');
    expect(noChargeReason(preview(free('P1', 'Wetter', null)))).toBe('');
    expect(noChargeReason(preview(free('P1', 'Wetter', 'x'.repeat(400)), free('P2', 'Foamer', 'y'.repeat(400))))).toHaveLength(500);
  });

  it('offers each listed price once, and only names one that is not whole cents', () => {
    const option = (over: Partial<BillPrice['options'][number]>) => ({
      source: 'quote' as const, quote_id: 'Q1', quote_number: 'Q-1', quote_was_sent: true, listed_cents: 4137, listed_unit: 'gal', price_cents: 4137, ...over });
    const price: BillPrice = { product_id: 'P1', product_name: 'Weedout', status: 'pick_needed', price_cents: null, source: null, source_quote_number: null,
      pick_why: ['quote'], price_day: '2026-12-01', unit: 'gal', pick: null, pick_lapsed: false, options: [
        option({ source: 'job', quote_id: null, quote_number: null, quote_was_sent: null, listed_cents: 4000, price_cents: 4000 }),
        option({}), option({}), option({ quote_id: 'Q4', quote_number: 'Q-4', customer_name: 'Lake Farm' }), option({ quote_id: 'Q2', quote_number: 'Q-2', customer_name: 'Hill Farm', quote_was_sent: false, listed_cents: 33.3333, listed_unit: 'fl oz', price_cents: null }),
        option({ source: 'job', quote_id: null, listed_cents: 0, price_cents: 0 }), option({ quote_id: 'Q3', quote_number: 'Q-3', listed_cents: 0, price_cents: 0 }),
      ] };
    const { options, unusable } = priceOptions(price);
    expect(options.map((o) => [o.source, o.cents, o.label])).toEqual([
      ['job', 4000, "$40.00 per gal: Job's price"], ['Q1', 4137, '$41.37 per gal: Quote Q-1'], ['Q4', 4137, '$41.37 per gal: Quote Q-4 for Lake Farm'], ['Q3', 0, '$0.00 per gal: Quote Q-3'],
    ]);
    expect(unusable).toEqual(['Quote Q-2 for Hill Farm, never sent (listed $0.3333 per fl oz)']);
  });
});
