import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { supabase, assertRpcResult } from '../lib/db';
import { pendingVoids } from '../lib/pendingVoids';
import { isPricedAgingRow } from '../lib/arAging';
import type { ARAgingRow } from '../types';
import { formatExactCents, MAX_LOSSLESS_WHOLE_CENT_JSON_DOLLARS } from '../lib/money';
import { todayInBusinessTz } from '../lib/dateUtils';
import { fetchAllRows, pageWithList } from '../lib/pagedRead';
import Card from '../components/ui/Card';
import PageHeader from '../components/ui/PageHeader';
import { LoadFailedState } from '../components/ui/EmptyState';
import ARaging from './ARaging';
import PaymentHistory from './PaymentHistory';
import CustomerTransactionReview from './CustomerTransactionReview';
import { CUSTOMER_PARAM } from '../hooks/useCustomerParam';

// F4: one Accounts Receivable workspace that gathers the previously-separate
// admin-only money screens (Aging / Payment History / Ledger) under one tabbed page, with a "Net Money Position" summary strip on top. This v1
// renders each existing page as-is in a tab (only the active tab mounts) — it does
// NOT change any page's logic or roles. The old routes still work; converting them
// to redirects is a follow-up. Every tab picks its customer with the same box, kept in
// ?customer=, and switching tabs keeps it, so the customer carries from tab to tab.
// NOTE: /payments (PaymentAllocation) is intentionally NOT merged here — it is
// admin+sales_rep and must stay its own page (AGENTS.md CRX Hard Rule).

const TABS = [
  { key: 'aging', label: 'AR Aging' },
  { key: 'payments', label: 'Payment History' },
  { key: 'ledger', label: 'Transactions' },
] as const;

// Aging returns decimal dollars. The other two reads already return integer cents.
function owedCents(value: unknown): bigint {
  if (typeof value !== 'string' &&
    (typeof value !== 'number' || Math.abs(value) >= MAX_LOSSLESS_WHOLE_CENT_JSON_DOLLARS)) {
    throw new Error('Inexact aging amount');
  }
  const parts = /^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value));
  if (!parts) throw new Error('Invalid aging amount');
  return BigInt(parts[1] + parts[2] + (parts[3] ?? '').padEnd(2, '0'));
}

function balanceCents(value: number | string | null): bigint {
  if (value === null) return 0n;
  if (typeof value === 'string' ? !/^-?\d+$/.test(value) : !Number.isSafeInteger(value)) {
    throw new Error('Invalid credit balance');
  }
  return BigInt(value);
}

function SummaryLoading({ waitingForVoid }: { waitingForVoid: boolean }) {
  return (
    <p className="text-sm text-secondary">
      {waitingForVoid ? 'Waiting for the void to finish before loading the money summary…' : 'Loading the money summary…'}
    </p>
  );
}

export default function AccountsReceivable() {
  const operator = useAuth().profile?.id || '';
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get('tab');
  const tab = TABS.some((t) => t.key === raw) ? (raw as (typeof TABS)[number]['key']) : 'aging';
  const customerId = searchParams.get(CUSTOMER_PARAM);

  // Net Money Position: total owed (get_ar_aging, dollars) minus unused customer
  // prepay credits (prepay_credits.balance_cents) and open credit memos
  // (Option B, 2026-07-11: credit shows separately, never silently netted
  // per-invoice). Read-only summary, zero DB.
  const [owed, setOwed] = useState<bigint | null>(null);
  const [prepay, setPrepay] = useState(0n);
  const [openCredit, setOpenCredit] = useState(0n);
  // Customers get_ar_aging could not rebuild for today (KI-95): left out of Total Owed, and said so.
  const [owedExcluded, setOwedExcluded] = useState(0);
  // The strip's last read failed: it says so instead of silently disappearing.
  const [summaryFailed, setSummaryFailed] = useState(false);
  // Bumped to read the strip again: Try again, a Payment History refresh, a void or a returned check.
  const [summaryAttempt, setSummaryAttempt] = useState(0);
  const [waitingForVoid, setWaitingForVoid] = useState(false);
  // Only the latest read may set the strip; asking for a new one drops any still running.
  const summarySeq = useRef(0);

  // Stable, so Payment History can call it from an effect.
  const refreshSummary = useCallback(() => {
    summarySeq.current += 1;
    setOwed(null);
    setSummaryFailed(false);
    setSummaryAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    const seq = ++summarySeq.current;
    (async () => {
      try {
        // A void still running would make these totals old as soon as it finished.
        const pending = pendingVoids.get(operator);
        setWaitingForVoid(!!pending);
        if (pending) {
          await pending;
          if (seq !== summarySeq.current) return;
          setWaitingForVoid(false);
        }
        // Chicago's date, not UTC's: from about 7pm Central, UTC is already tomorrow,
        // and the strip would ask for tomorrow's aging above today's AR Aging table.
        const today = todayInBusinessTz();
        // Every read below is paged: one request stops at the server's row cap,
        // which would drop customers, credits or memos from these totals silently.
        // Any failed read throws, so the whole strip is hidden (catch sets
        // owed=null) rather than showing a wrong number (Codex P2).
        const { data: arData, error: arErr } = await fetchAllRows((from, to) => pageWithList(supabase
          .rpc('get_ar_aging', { p_as_of_date: today }, { count: 'exact' })
          // The function's own order (largest balance first), then the unique customer id.
          .order('total_outstanding', { ascending: false })
          .order('customer_id')
          .range(from, to)));
        if (arErr) throw arErr;
        const arRows = assertRpcResult<ARAgingRow[]>(arData, 'get_ar_aging') || [];
        const pricedRows = arRows.filter(isPricedAgingRow);
        const owedSum = pricedRows.reduce((s, r) => s + owedCents(r.total_outstanding), 0n);
        const excluded = arRows.length - pricedRows.length;
        const { data: prepayRows, error: prepayErr } = await fetchAllRows<{ id: string; balance_cents: number | null }>((from, to) => pageWithList(supabase
          .from('prepay_credits')
          .select('id, balance_cents', { count: 'exact' })
          .order('id')
          .range(from, to)));
        if (prepayErr) throw prepayErr;
        const prepaySum = (prepayRows || []).reduce((s, r) => s + balanceCents(r.balance_cents), 0n);
        // Open credit memos: posted credit_memo invoices whose (negative)
        // balance hasn't been fully applied.
        const { data: creditRows, error: creditErr } = await fetchAllRows<{ id: string; balance_cents: number | null }>((from, to) => pageWithList(supabase
          .from('invoices')
          .select('id, balance_cents', { count: 'exact' })
          .eq('invoice_type', 'credit_memo')
          .eq('status', 'posted')
          .lt('balance_cents', 0)
          .is('deleted_at', null)
          .order('id')
          .range(from, to)));
        if (creditErr) throw creditErr;
        const creditSum = (creditRows || []).reduce((s, r) => s - balanceCents(r.balance_cents), 0n);
        if (seq === summarySeq.current) {
          setOwed(owedSum);
          setOwedExcluded(excluded);
          setPrepay(prepaySum);
          setOpenCredit(creditSum);
        }
      } catch {
        if (seq === summarySeq.current) {
          setOwed(null);
          setSummaryFailed(true);
        }
      }
    })();
    return () => {
      summarySeq.current += 1;
    };
  }, [operator, summaryAttempt]);

  // Prepayments has one home, the Prepayments page (/prepay); its old tab here,
  // which showed the same screen, now sends old links and bookmarks there.
  if (raw === 'prepayments') return <Navigate to="/prepay?tab=manager" replace />;

  // A Total Owed that leaves customers out cannot give a true net position (KI-95).
  const net = owed !== null && owedExcluded === 0 ? owed - prepay - openCredit : null;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Accounts"
        accent="Receivable"
        subtitle="Aging, payment history, and the customer ledger — in one place."
      />

      {owed === null && !summaryFailed && (
        <SummaryLoading waitingForVoid={waitingForVoid} />
      )}

      {summaryFailed && (
        <Card>
          <LoadFailedState title="The money summary could not be loaded" onRetry={refreshSummary} />
        </Card>
      )}

      {owed !== null && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card>
            <p className="text-[11px] font-medium text-secondary uppercase tracking-wide">Total Owed</p>
            <p className={`text-2xl font-semibold font-heading mt-1 ${owed > 0 ? 'text-red-600' : 'text-crx-green'}`}>
              {formatExactCents(owed)}
            </p>
            <p className="text-xs text-secondary mt-1">outstanding on open invoices</p>
            {owedExcluded > 0 && (
              <p className="text-xs text-amber-700 mt-1">
                Excludes {owedExcluded} customer{owedExcluded === 1 ? '' : 's'} that can't be shown for today — see the Aging tab
              </p>
            )}
          </Card>
          <Card>
            <p className="text-[11px] font-medium text-secondary uppercase tracking-wide">Unused Prepay</p>
            <p className="text-2xl font-semibold font-heading mt-1 text-crx-green">{formatExactCents(prepay)}</p>
            <p className="text-xs text-secondary mt-1">customer credits not yet applied</p>
          </Card>
          <Card>
            <p className="text-[11px] font-medium text-secondary uppercase tracking-wide">Credit Memos</p>
            <p className="text-2xl font-semibold font-heading mt-1 text-amber-600">{formatExactCents(openCredit)}</p>
            <p className="text-xs text-secondary mt-1">open credit memos not yet applied</p>
          </Card>
          <Card>
            <p className="text-[11px] font-medium text-secondary uppercase tracking-wide">Net Position</p>
            {net === null ? (
              <>
                <p className="text-2xl font-semibold font-heading mt-1 text-secondary">Not available</p>
                <p className="text-xs text-amber-700 mt-1">Total Owed leaves out {owedExcluded} customer{owedExcluded === 1 ? '' : 's'}, so the net can't be worked out</p>
              </>
            ) : (
              <>
                <p className={`text-2xl font-semibold font-heading mt-1 ${net > 0 ? 'text-red-600' : 'text-crx-green'}`}>
                  {formatExactCents(net)}
                </p>
                <p className="text-xs text-secondary mt-1">true exposure = owed minus unused prepay & credit</p>
              </>
            )}
          </Card>
        </div>
      )}

      <div className="flex gap-1 border-b border-gray-200 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setSearchParams(customerId ? { tab: t.key, [CUSTOMER_PARAM]: customerId } : { tab: t.key })}
            className={`px-4 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${
              tab === t.key
                ? 'border-crx-green text-crx-green'
                : 'border-transparent text-secondary hover:text-nav-dark'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div>
        {tab === 'aging' && <ARaging />}
        {tab === 'payments' && <PaymentHistory onRefresh={refreshSummary} />}
        {tab === 'ledger' && <CustomerTransactionReview />}
      </div>
    </div>
  );
}
