import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/db';
import { fetchAllRows, pageWithList } from '../lib/pagedRead';
import { Sentry } from '../lib/sentry';
import { toSentryError } from '../lib/sentryError';
import { isUnderOwnName } from '../lib/myRecords';

/** One customer's open credit memos. `customerId` says whose they are, so a screen never shows them for another. */
export interface OpenCredits {
  customerId: string | null;
  status: 'loading' | 'ready' | 'failed';
  cents: number;
}

const NONE: OpenCredits = { customerId: null, status: 'loading', cents: 0 };

/**
 * The open credit memos the signed-in person may read, as Invoice Detail's Apply Credit and the Accounts Receivable
 * strip read them: posted credit memos with something left. A failed read is 'failed', never $0.
 *
 * onlyUnderNameOf: a sales rep's id. Apply Credit lets a rep use only the memos under their own name, so only those count.
 */
export function useOpenCredits(onlyUnderNameOf: string | null = null) {
  const [credits, setCredits] = useState<OpenCredits>(NONE);
  // Only the newest read may set the amount; leaving the page or the customer drops any still running.
  const seq = useRef(0);
  useEffect(() => () => { seq.current += 1; }, []);

  const loadCredits = useCallback(async (customerId: string) => {
    const mine = ++seq.current;
    setCredits({ customerId, status: 'loading', cents: 0 });
    try {
      const { data, error } = await fetchAllRows<{ id: string; balance_cents: number | null; salesman_id: string | null; created_by: string | null }>((from, to) => pageWithList(supabase
        .from('invoices')
        .select('id, balance_cents, salesman_id, created_by', { count: 'exact' })
        .eq('customer_id', customerId)
        .eq('invoice_type', 'credit_memo')
        .eq('status', 'posted')
        .lt('balance_cents', 0)
        .is('deleted_at', null)
        .order('id')
        .range(from, to)));
      if (mine !== seq.current) return;
      if (error || !data) throw error ?? new Error('The open credit memo read returned no list');
      const usable = onlyUnderNameOf ? data.filter((memo) => isUnderOwnName(memo, onlyUnderNameOf)) : data;
      const cents = usable.reduce((sum, memo) => sum - Number(memo.balance_cents), 0);
      if (!Number.isSafeInteger(cents)) throw new Error('The open credit memo total is not whole cents');
      setCredits({ customerId, status: 'ready', cents });
    } catch (err) {
      if (mine !== seq.current) return;
      Sentry.captureException(toSentryError(err), { extra: { context: 'open_credit_memos' } });
      setCredits({ customerId, status: 'failed', cents: 0 });
    }
  }, [onlyUnderNameOf]);

  const clearCredits = useCallback(() => {
    seq.current += 1;
    setCredits(NONE);
  }, []);

  return { credits, loadCredits, clearCredits };
}
