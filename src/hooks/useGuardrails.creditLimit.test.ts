/**
 * useGuardrails.creditLimit.test.ts — the credit-limit check compares the customer's whole open
 * exposure with their limit and never passes on a read it could not make.
 *
 * - Goal 4 L17: the balance read stopped at the server's 1,000-row cap; a failed read came back
 *   as "no invoices" and passed.
 * - To-Do 10.5 follow-up: a failed customer read came back as "no credit limit set" and passed,
 *   and a sales rep's own invoices read only sees the invoices they created or sell, so a customer
 *   billed by another rep, or with another rep's draft, looked under the limit (Sol on #1132). The
 *   limit and exposure now come from the server's customer_credit_exposure, which reads every
 *   rep's draft, unposted, posted and overdue invoices.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

type FailMode = 'error' | 'nodata' | 'notlist' | 'throws';

const H = vi.hoisted(() => ({
  // customer_credit_exposure's answer: bigint cents, a null limit meaning "no limit".
  exposure: null as unknown,
  exposureFail: null as FailMode | null,
  rpcCalls: [] as Array<{ name: string; args: unknown }>,
  // The name read for the warning text.
  farmName: 'Big Farm' as string | null,
  nameFail: null as FailMode | null,
}));

function answer(mode: FailMode | null, ok: unknown): Promise<{ data: unknown; error: unknown }> {
  if (mode === 'throws') return Promise.reject(new Error('Failed to fetch'));
  if (mode === 'error') return Promise.resolve({ data: null, error: { message: 'connection reset' } });
  if (mode === 'nodata') return Promise.resolve({ data: null, error: null });
  if (mode === 'notlist') return Promise.resolve({ data: 'not an object', error: null });
  return Promise.resolve({ data: ok, error: null });
}

vi.mock('../lib/db', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq']) chain[m] = () => chain;
  chain.maybeSingle = () => answer(H.nameFail, H.farmName === null ? null : { farm_name: H.farmName });
  const client = {
    from: () => chain,
    rpc: (name: string, args: unknown) => { H.rpcCalls.push({ name, args }); return answer(H.exposureFail, H.exposure); },
  };
  return {
    supabase: client,
    supabaseUntyped: client,
    assertRpcResult: (data: unknown, name: string) => {
      if (data === null || data === undefined) throw new Error(`${name} returned no data`);
      return data;
    },
  };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import { useCreditLimitCheck } from './useGuardrails';
import { creditPayers, creditPostWarning, evaluateCreditLimit } from '../lib/creditLimitGuard';

beforeEach(() => {
  // $1,005.00 open on the server, every rep's invoices, against a $1,002.00 limit.
  H.exposure = { customer_id: 'c1', credit_limit_cents: 100_200, exposure_cents: 100_500 };
  H.exposureFail = null;
  H.rpcCalls = [];
  H.farmName = 'Big Farm';
  H.nameFail = null;
});

async function runHook(newAmountCents: number) {
  const { result } = renderHook(() => useCreditLimitCheck());
  let passed: boolean | undefined;
  await act(async () => { passed = await result.current.check({ customerId: 'c1', newAmountCents }); });
  return { passed, warning: result.current.warning };
}

describe('credit-limit check on the server exposure', () => {
  it('warns when the whole exposure plus the new amount is over the limit', async () => {
    // $1,005.00 open + $1.00 new = $1,006.00 against $1,002.00: over by $4.00.
    const { passed, warning } = await runHook(100);
    expect(passed).toBe(false);
    expect(warning?.id).toBe('credit-limit');
    expect(warning?.message).toBe('This will put Big Farm $4.00 over their $1,002.00 credit limit.');
    expect(H.rpcCalls).toEqual([{ name: 'customer_credit_exposure', args: { p_customer_id: 'c1' } }]);
  });

  it('counts another rep\'s draft: the server total is the whole exposure', async () => {
    // $9,000 draft held by another rep + a $2,000 order against $10,000: over by $1,000.
    H.exposure = { customer_id: 'c1', credit_limit_cents: 1_000_000, exposure_cents: 900_000 };
    const result = await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 200_000 });
    expect(result).toEqual({ status: 'over', message: expect.stringContaining('$1,000.00 over') });
  });

  it('exactly at the limit is not over', async () => {
    H.exposure = { customer_id: 'c1', credit_limit_cents: 100_001, exposure_cents: 99_999 };
    expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 2 })).toEqual({ status: 'ok' });
    expect((await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 3 })).status).toBe('over');
  });

  it('a customer under the limit passes', async () => {
    H.exposure = { customer_id: 'c1', credit_limit_cents: 200_000, exposure_cents: 100_500 };
    const { passed, warning } = await runHook(100);
    expect(passed).toBe(true);
    expect(warning).toBeNull();
  });

  it('a customer with no limit set passes (the server returns a stored 0 as null)', async () => {
    H.exposure = { customer_id: 'c1', credit_limit_cents: null, exposure_cents: 5_000_000 };
    expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 100 })).toEqual({ status: 'ok' });
  });

  it('an over-limit warning still shows when the name read fails', async () => {
    H.nameFail = 'error';
    expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 100 })).toEqual({
      status: 'over', message: 'This will put This customer $4.00 over their $1,002.00 credit limit.',
    });
  });
});

describe('"Continue Anyway" overrides an over-limit warning, never a check that could not run', () => {
  async function checkWith(result: { current: ReturnType<typeof useCreditLimitCheck> }) {
    let passed: boolean | undefined;
    await act(async () => { passed = await result.current.check({ customerId: 'c1', newAmountCents: 100 }); });
    return passed;
  }

  it('over the limit, Continue Anyway lets the next check through once', async () => {
    const { result } = renderHook(() => useCreditLimitCheck());
    expect(await checkWith(result)).toBe(false);
    act(() => result.current.dismiss());
    expect(await checkWith(result)).toBe(true);
    expect(await checkWith(result)).toBe(false);
  });

  it('a check that could not run offers no override and stays stopped', async () => {
    H.exposureFail = 'error';
    const { result } = renderHook(() => useCreditLimitCheck());
    expect(await checkWith(result)).toBe(false);
    expect(result.current.warning).toMatchObject({ id: 'credit-limit-error', dismissible: false });
    act(() => result.current.dismiss());
    expect(result.current.warning?.dismissed).toBe(false);
    expect(await checkWith(result)).toBe(false);
  });

  it('an earlier override does not carry over to a check that could not run', async () => {
    const { result } = renderHook(() => useCreditLimitCheck());
    expect(await checkWith(result)).toBe(false);
    act(() => result.current.dismiss());
    H.exposureFail = 'error';
    expect(await checkWith(result)).toBe(false);
    H.exposureFail = null;
    // The override was spent by the failed check, so over the limit stops again.
    expect(await checkWith(result)).toBe(false);
  });
});

describe('credit-limit check fails closed on every failed read', () => {
  for (const mode of ['error', 'nodata', 'notlist', 'throws'] as const) {
    it(`an exposure read that ${mode === 'notlist' ? 'answers no object' : mode} is unverified, never a pass`, async () => {
      H.exposureFail = mode;
      expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 100 })).toEqual({ status: 'unverified' });
      const { passed, warning } = await runHook(100);
      expect(passed).toBe(false);
      expect(warning?.id).toBe('credit-limit-error');
    });
  }

  for (const [label, exposure] of [['missing', undefined], ['text', '100500'], ['negative', -5], ['fractional cents', 100.5], ['unsafe', 2 ** 60]] as const) {
    it(`an exposure that is ${label} is unverified`, async () => {
      H.exposure = { customer_id: 'c1', credit_limit_cents: 100_200, exposure_cents: exposure };
      expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 100 })).toEqual({ status: 'unverified' });
    });
  }

  it('an answer with no credit limit field is unverified, never "no limit" (Sol on #1132)', async () => {
    H.exposure = { customer_id: 'c1', exposure_cents: 0 };
    expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 100 })).toEqual({ status: 'unverified' });
  });

  for (const limit of ['bad', Number.NaN, 1000.5, 0, -100, undefined]) {
    it(`a credit limit of ${String(limit)} is unverified, never "no limit"`, async () => {
      H.exposure = { customer_id: 'c1', credit_limit_cents: limit, exposure_cents: 0 };
      expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 100 })).toEqual({ status: 'unverified' });
    });
  }

  it('an amount that is not whole cents is unverified, never a pass', async () => {
    expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: Number.NaN })).toEqual({ status: 'unverified' });
    expect(await evaluateCreditLimit({ customerId: 'c1', newAmountCents: 100.25 })).toEqual({ status: 'unverified' });
    expect(H.rpcCalls).toEqual([]);
  });
});

describe('checkPayers: saved invoices about to post, already in the open balance', () => {
  const saved = [{ customerId: 'c1', newAmountCents: 400, alreadyInExposure: true, payerName: 'Farm on the invoice' }];
  async function checkWith(result: { current: ReturnType<typeof useCreditLimitCheck> }, payers = saved) {
    let passed: boolean | undefined;
    await act(async () => { passed = await result.current.checkPayers(payers); });
    return passed;
  }

  it('does not add the amount a second time', async () => {
    H.exposure = { customer_id: 'c1', credit_limit_cents: 100_500, exposure_cents: 100_500 };
    const { result } = renderHook(() => useCreditLimitCheck());
    expect(await checkWith(result)).toBe(true);
  });

  it('warns again when the amount over changed after Continue Anyway', async () => {
    const { result } = renderHook(() => useCreditLimitCheck());
    expect(await checkWith(result)).toBe(false);
    expect(result.current.warning?.message).toBe('Big Farm is $3.00 over their $1,002.00 credit limit, counting this invoice.');
    act(() => result.current.dismiss());
    H.exposure = { customer_id: 'c1', credit_limit_cents: 100_200, exposure_cents: 100_600 };
    expect(await checkWith(result)).toBe(false);
    expect(result.current.warning).toMatchObject({ dismissed: false, message: expect.stringContaining('$4.00 over') });
    act(() => result.current.dismiss());
    expect(await checkWith(result)).toBe(true);
  });

  it('one payer whose limit cannot be read stops it with no override, even when another is over', async () => {
    const { result } = renderHook(() => useCreditLimitCheck());
    expect(await checkWith(result, [...saved, { ...saved[0], customerId: 'c2', newAmountCents: 1.5 }])).toBe(false);
    expect(result.current.warning).toMatchObject({ id: 'credit-limit-error', dismissible: false });
  });

  it('reset: a warning and its Continue Anyway do not carry over to the next record', async () => {
    const { result } = renderHook(() => useCreditLimitCheck());
    await checkWith(result);
    act(() => result.current.dismiss());
    act(() => result.current.reset());
    expect(result.current.warning).toBeNull();
    expect(await checkWith(result)).toBe(false);
    expect(result.current.warning?.dismissed).toBe(false);
  });

  it('reset while a check runs: its late answer shows nothing, and does not let an over-limit post through', async () => {
    const { result } = renderHook(() => useCreditLimitCheck());
    let passed: boolean | undefined;
    await act(async () => {
      const running = result.current.checkPayers(saved);
      result.current.reset();
      passed = await running;
    });
    expect(passed).toBe(false);
    expect(result.current.warning).toBeNull();
  });

  it('names the payer from the invoice when the customer record cannot be read', async () => {
    H.nameFail = 'error';
    const { result } = renderHook(() => useCreditLimitCheck());
    await checkWith(result);
    expect(result.current.warning?.message).toContain('Farm on the invoice is $3.00 over');
  });

  it('adds up several invoices for one payer and checks them once', () => {
    expect(creditPayers([{ customerId: 'a', cents: 100, payerName: 'Farm A' }, { customerId: 'b', cents: 5 }, { customerId: 'a', cents: 30 }]))
      .toEqual([expect.objectContaining({ customerId: 'a', newAmountCents: 130, payerName: 'Farm A' }), expect.objectContaining({ customerId: 'b', newAmountCents: 5 })]);
  });

  it('a negative invoice never cancels out the check of a positive one', () => {
    expect(creditPayers([{ customerId: 'a', cents: 500 }, { customerId: 'a', cents: -500 }, { customerId: 'b', cents: 0 }]))
      .toEqual([expect.objectContaining({ customerId: 'a', newAmountCents: 500 })]);
  });
});

describe('creditPostWarning: what the post question says', () => {
  const invoice = (customerId: string, cents = 50_000) => ({ customerId, cents, payerName: `Farm ${customerId}` });

  it('counts a saved invoice once: exactly at the limit says nothing, one cent over warns', async () => {
    H.exposure = { credit_limit_cents: 100_500, exposure_cents: 100_500 };
    expect(await creditPostWarning([invoice('a')])).toEqual({ ok: true, warning: null });
    H.exposure = { credit_limit_cents: 100_499, exposure_cents: 100_500 };
    expect(await creditPostWarning([invoice('a')])).toEqual({ ok: true, warning: 'Big Farm is $0.01 over their $1,004.99 credit limit, counting this invoice.' });
  });

  it('checks each of many customers once', async () => {
    const many = Array.from({ length: 25 }, (_, n) => invoice(`c${n}`));
    const result = await creditPostWarning([...many, ...many]);
    expect(H.rpcCalls).toHaveLength(25);
    expect(result.ok && result.warning?.match(/counting these invoices/g)).toHaveLength(25);
  });

  it('stops, and says whose limit, when one cannot be read or an amount is not whole cents', async () => {
    expect(await creditPostWarning([invoice('a', 100.5), invoice('a', 99.5)])).toEqual({ ok: false, message: 'The credit limit could not be checked for Farm a, so nothing was posted. Try again.' });
    H.exposureFail = 'error';
    expect((await creditPostWarning([invoice('b')])).ok).toBe(false);
  });

  it('counts a $0 invoice posting beside another one for the same customer', async () => {
    H.exposure = { credit_limit_cents: 100, exposure_cents: 200 };
    const result = await creditPostWarning([invoice('a'), invoice('a', 0)]);
    expect(result.ok && result.warning).toContain('counting these invoices');
  });

  it('names every customer whose limit cannot be read, past the first ten too', async () => {
    H.exposureFail = 'error';
    const result = await creditPostWarning(Array.from({ length: 12 }, (_, n) => invoice(`c${n}`)));
    expect(!result.ok && result.message).toContain('Farm c0, ');
    expect(!result.ok && result.message).toContain('Farm c11, so nothing was posted');
  });

  it('never passes an invoice that came without its customer', async () => {
    expect(await creditPostWarning([{ customerId: undefined as unknown as string, cents: 500 }])).toEqual(expect.objectContaining({ ok: false }));
  });

  it('looks up the name when the screen has none', async () => {
    H.exposureFail = 'error';
    expect(await creditPostWarning([{ customerId: 'a', cents: 500 }])).toEqual({ ok: false, message: 'The credit limit could not be checked for Big Farm, so nothing was posted. Try again.' });
  });

  it('checks nobody when no invoice bills anything', async () => {
    expect(await creditPostWarning([invoice('a', 0), invoice('b', -5)])).toEqual({ ok: true, warning: null });
    expect(H.rpcCalls).toHaveLength(0);
  });
});
