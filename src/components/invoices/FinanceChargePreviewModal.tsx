/**
 * FinanceChargePreviewModal — Preview & selectively generate finance charges
 *
 * Sprint 13: Finance Charge Intelligence
 *
 * Shows a DataTable of preview results from preview_finance_charges() RPC,
 * with per-customer checkbox selection. Users can generate charges for
 * selected customers or all at once.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { parseLocalDate, todayInBusinessTz } from '../../lib/dateUtils';
import { Zap, CheckSquare, Square } from 'lucide-react';
import { logActivity } from '../../lib/activityLogger';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { useToast } from '../ui/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { sanitizeError, supabase, assertRpcResult } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { fetchAllRows, pageWithList } from '../../lib/pagedRead';
import { LoadFailedState } from '../ui/EmptyState';
import type { FinanceChargePreview } from '../../types';
import { formatCents as fmtCents } from '../../lib/money';
import { toSentryError } from '../../lib/sentryError';
import { financeRateLabel } from '../../lib/financeChargeLabel';

interface GenerateFinanceChargesResult {
  charges_generated: number;
  already_charged?: number;
  skipped_already_charged?: number;
  total_charged_cents?: number;
  details: unknown[];
}

// What the run did, in one toast.
function generatedMessage(result: GenerateFinanceChargesResult, asOfDate: string): ['info' | 'success', string] {
  // A replayed older result carries only the old key, with the same number.
  const alreadyCount = result.already_charged ?? result.skipped_already_charged ?? 0;
  if (result.charges_generated === 0) {
    if (alreadyCount === 0) return ['info', 'No finance charges were generated'];
    const month = parseLocalDate(asOfDate).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return ['info', `Finance charges for ${month} were already generated for ${alreadyCount} customer${alreadyCount === 1 ? '' : 's'}`];
  }
  // The server's own total (it re-works the figures at Generate), not the preview's.
  const total = typeof result.total_charged_cents === 'number' ? `, ${fmtCents(result.total_charged_cents)} total` : '';
  const already = alreadyCount > 0 ? `. ${alreadyCount} already charged this month.` : '';
  return ['success', `Generated ${result.charges_generated} finance charge invoice(s)${total}${already}`];
}

interface FinanceChargePreviewModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}


export default function FinanceChargePreviewModal({
  open,
  onClose,
  onSuccess,
}: FinanceChargePreviewModalProps) {
  // Finance charges run as of today only (America/Chicago); the server refuses any other date. The date the shown
  // preview is for: Generate checks it against today at the click (a modal left open past midnight previews again).
  const [asOfDate, setAsOfDate] = useState(todayInBusinessTz);
  const { profile } = useAuth();
  const { toast } = useToast();
  const financeChargeIdem = useIdempotencyKey('generate_finance_charges', profile?.id || '');
  // A stable callback (useCallback in the hook), so the preview loader does not change on every render.
  const { resetKey: retireFinanceChargeKey } = financeChargeIdem;
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [previews, setPreviews] = useState<FinanceChargePreview[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // The last preview failed (its message): an error shows instead of "no charges to generate".
  const [previewFailed, setPreviewFailed] = useState<string | null>(null);
  // Only the newest preview may set state; one for an older date finishing late is ignored.
  const previewLoadSeq = useRef(0);
  // Each opening of the modal is a new session: a Generate reply from an earlier one is ignored.
  const session = useRef(0);
  // The customers the admin deselected stay deselected when the preview reloads (a changed-preview refusal).
  const deselected = useRef<Set<string>>(new Set());
  // Set when the business date changed since the preview: the next preview that loads retires the Generate key.
  const freshKeyOnLoad = useRef(false);

  const fetchPreview = useCallback(async () => {
    const seq = ++previewLoadSeq.current;
    const asOfDate = todayInBusinessTz();
    setAsOfDate(asOfDate);
    setLoading(true);
    try {
      // Read every page: the server cuts a function's rows off at 1,000, and
      // "Generate" charges only the customers previewed here. A page with no list
      // fails the preview rather than reading as "No finance charges to generate".
      const { data, error } = await fetchAllRows<FinanceChargePreview>((from, to) => pageWithList(supabase
        .rpc('preview_finance_charges', { p_as_of_date: asOfDate }, { count: 'exact' })
        // The function's own order (customer name), then the unique customer id.
        .order('customer_name')
        .order('customer_id')
        .range(from, to)));
      if (error) throw error;
      const rows = assertRpcResult<FinanceChargePreview[]>(data, 'preview_finance_charges');
      if (seq !== previewLoadSeq.current) return;
      if (freshKeyOnLoad.current) {
        // A new day is a new run: a key held for yesterday's request would be refused as a mismatch.
        freshKeyOnLoad.current = false;
        retireFinanceChargeKey();
      }
      // The database is older or newer than this screen (no netted base): never show $NaN or offer Generate.
      if (rows.some((r) => r.base_amount_cents === undefined || r.base_amount_cents === null)) {
        setPreviews([]);
        setSelected(new Set());
        setPreviewFailed('Finance charges are being updated. Try again in a minute.');
        setLoading(false);
        return;
      }
      setPreviews(rows);
      setPreviewFailed(null);
      // Select every previewed customer the admin has not deselected
      setSelected(new Set(rows.filter((r) => !deselected.current.has(r.customer_id)).map((r) => r.customer_id)));
    } catch (err: unknown) {
      if (seq !== previewLoadSeq.current) return;
      Sentry.captureException(toSentryError(err), { extra: { context: 'FinanceChargePreviewModal.fetchPreview' } });
      toast('error', sanitizeError(err));
      // Nothing to generate from a failed preview, so no stale or partial list stays selectable.
      setPreviews([]);
      setSelected(new Set());
      setPreviewFailed('The finance charge preview could not be loaded');
    }
    if (seq === previewLoadSeq.current) setLoading(false);
  }, [toast, retireFinanceChargeKey]);

  useEffect(() => {
    session.current += 1;
    deselected.current = new Set();
    if (open) {
      // Each opening is its own run: a key left by an earlier opening (a reply that never came back, or one that came
      // back after a close) is not carried in.
      retireFinanceChargeKey();
      fetchPreview();
    } else {
      // A preview still loading when the modal closed must not fill it later.
      previewLoadSeq.current += 1;
      setLoading(false);
      setGenerating(false);
      setPreviews([]);
      setSelected(new Set());
      setPreviewFailed(null);
    }
  }, [open, fetchPreview, retireFinanceChargeKey]);

  const toggleSelect = (customerId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(customerId)) {
        next.delete(customerId);
        deselected.current.add(customerId);
      } else {
        next.add(customerId);
        deselected.current.delete(customerId);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selected.size === previews.length) {
      previews.forEach((r) => deselected.current.add(r.customer_id));
      setSelected(new Set());
    } else {
      previews.forEach((r) => deselected.current.delete(r.customer_id));
      setSelected(new Set(previews.map((r) => r.customer_id)));
    }
  };

  const totalSelectedCharge = previews
    .filter((p) => selected.has(p.customer_id))
    .reduce((sum, p) => sum + p.charge_amount_cents, 0);

  const handleGenerate = async (customerIds?: string[]) => {
    if (!profile) {
      toast('error', 'Cannot generate finance charges — profile not loaded. Please refresh.');
      return;
    }
    if (todayInBusinessTz() !== asOfDate) {
      // Past midnight: the preview is for yesterday. Never send it; preview today with a fresh key.
      freshKeyOnLoad.current = true;
      toast('info', 'The date changed. Check the charges and generate again.');
      void fetchPreview();
      return;
    }
    const mine = session.current;
    setGenerating(true);
    try {
      // One key for this run until it is confirmed: the server refuses a retry whose arguments changed.
      // Each amount shown for the customers sent, as text (no arithmetic on cents here): the server creates nothing
      // if any customer's figure for today differs.
      const sent = new Set(customerIds ?? previews.map((p) => p.customer_id));
      const params = {
        p_as_of_date: asOfDate,
        p_performed_by: profile.id,
        p_idempotency_key: financeChargeIdem.getKey(),
        ...(customerIds ? { p_customer_ids: customerIds } : {}),
        p_expected_charges: Object.fromEntries(previews.filter((p) => sent.has(p.customer_id))
          .map((p) => [p.customer_id, String(p.charge_amount_cents)])),
      };
      const { data, error } = await supabase.rpc('generate_finance_charges', params);
      // A reply for an earlier opening of the screen (closed and reopened meanwhile): the reopened screen has its own
      // key, rows, selection and open state, so a refusal is dropped and a success only reports and reloads Aging.
      const stale = mine !== session.current;
      if (stale && error) return;
      if (error) throw error;
      const result = assertRpcResult<GenerateFinanceChargesResult>(data, 'generate_finance_charges');
      if (!stale) financeChargeIdem.resetKey();
      if (result.charges_generated > 0) {
        logActivity({ event: 'generate_finance_charges', description: `Generated ${result.charges_generated} finance charge invoice(s) as of ${asOfDate}`, performedBy: profile.id });
      }
      toast(...generatedMessage(result, asOfDate));
      if (stale) {
        onSuccess();
        return;
      }
      onClose();
      onSuccess();
    } catch (err: unknown) {
      if (mine !== session.current) return;
      const changed = /^FINANCE_CHARGE_PREVIEW_CHANGED\b/.test((err as { message?: string } | null)?.message ?? '');
      if (!changed) Sentry.captureException(toSentryError(err), { extra: { context: 'FinanceChargePreviewModal.handleGenerate' } });
      toast('error', sanitizeError(err));
      if (changed) {
        // Nothing was created or kept for this key: a fresh run from the new preview.
        financeChargeIdem.resetKey();
        void fetchPreview();
      }
    }
    setGenerating(false);
  };

  const handleGenerateSelected = () => {
    const ids = Array.from(selected);
    if (ids.length === 0) {
      toast('error', 'Select at least one customer');
      return;
    }
    handleGenerate(ids);
  };

  const handleGenerateAll = () => {
    // Generate for all PREVIEWED customers, not all customers in the system
    const allIds = previews.map((p) => p.customer_id);
    handleGenerate(allIds);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Finance Charge"
      accent="Preview"
      size="large"
    >
      <div className="space-y-4">
        <p className="text-sm text-nav-dark">
          Charges are calculated as of today ({parseLocalDate(asOfDate).toLocaleDateString()}).
        </p>
        <p className="text-sm text-secondary">
          Only customers with finance charges enabled, past their grace period, and owing at least the $5.00 minimum
          after credits and prepay are shown.
        </p>

        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-10 bg-gray-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : previewFailed ? (
          // Not "nothing to charge": a failed preview must not read as an empty one.
          <LoadFailedState title={previewFailed} onRetry={() => { void fetchPreview(); }} />
        ) : previews.length === 0 ? (
          <div className="text-center py-8">
            <Zap className="w-10 h-10 text-gray-300 mx-auto mb-2" />
            <p className="text-secondary">
              No customers to charge for {parseLocalDate(asOfDate).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}.
            </p>
            <p className="text-xs text-secondary mt-1">
              Customers already charged this month are not shown.
            </p>
          </div>
        ) : (
          <>
            {/* Table */}
            <div className="overflow-x-auto border border-gray-200 rounded-lg">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200">
                    <th className="px-3 py-2.5 text-left">
                      <button
                        onClick={toggleSelectAll}
                        className="text-crx-green hover:text-crx-green/70"
                        title={selected.size === previews.length ? 'Deselect all' : 'Select all'}
                      >
                        {selected.size === previews.length ? (
                          <CheckSquare className="w-4 h-4" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                    </th>
                    <th className="px-3 py-2.5 text-left font-medium text-secondary">Customer</th>
                    <th className="px-3 py-2.5 text-left font-medium text-secondary">Acct #</th>
                    <th className="px-3 py-2.5 text-right font-medium text-secondary">Overdue</th>
                    <th className="px-3 py-2.5 text-right font-medium text-secondary">Credits + prepay</th>
                    <th className="px-3 py-2.5 text-right font-medium text-secondary">Charged on</th>
                    <th className="px-3 py-2.5 text-center font-medium text-secondary">Rate</th>
                    <th className="px-3 py-2.5 text-center font-medium text-secondary">Grace</th>
                    <th className="px-3 py-2.5 text-center font-medium text-secondary">Days charged</th>
                    <th className="px-3 py-2.5 text-right font-medium text-secondary">Charge</th>
                  </tr>
                </thead>
                <tbody>
                  {previews.map((p) => (
                    <tr
                      key={p.customer_id}
                      className={`border-b border-gray-100 transition-colors hover:bg-crx-green-tint cursor-pointer ${
                        selected.has(p.customer_id) ? 'bg-crx-green-tint/50' : ''
                      }`}
                      onClick={() => toggleSelect(p.customer_id)}
                    >
                      <td className="px-3 py-2.5">
                        {selected.has(p.customer_id) ? (
                          <CheckSquare className="w-4 h-4 text-crx-green" />
                        ) : (
                          <Square className="w-4 h-4 text-gray-300" />
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-nav-dark">{p.customer_name}</td>
                      <td className="px-3 py-2.5 text-secondary">{p.account_number || '—'}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-red-600">
                        {fmtCents(p.overdue_balance_cents)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {p.open_credit_cents + p.prepay_available_cents > 0 ? (
                          <span
                            className="font-mono text-amber-600 font-semibold"
                            title="Open credits and unused prepayment come off the overdue balance before interest"
                          >
                            {'\u2212'}{fmtCents(p.open_credit_cents + p.prepay_available_cents)}
                          </span>
                        ) : (
                          <span className="text-secondary">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        {fmtCents(p.base_amount_cents)}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <Badge variant="info">{financeRateLabel(p.charge_rate)}</Badge>
                      </td>
                      <td className="px-3 py-2.5 text-center text-secondary">
                        {p.grace_days > 0 ? `${p.grace_days}d` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <span className={p.days_overdue > 90 ? 'text-red-600 font-semibold' : 'text-secondary'}>
                          {p.days_overdue}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-nav-dark">
                        {fmtCents(p.charge_amount_cents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Summary */}
            <div className="flex items-center justify-between bg-gray-50 px-4 py-3 rounded-lg">
              <span className="text-sm text-secondary">
                {selected.size} of {previews.length} customer{previews.length !== 1 ? 's' : ''} selected
              </span>
              <span className="text-sm font-semibold text-nav-dark">
                Total Charges: <span className="font-mono">{fmtCents(totalSelectedCharge)}</span>
              </span>
            </div>

            {/* Actions */}
            <div className="flex justify-end gap-3">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="secondary"
                onClick={handleGenerateAll}
                loading={generating}
                icon={<Zap className="w-4 h-4" />}
              >
                Generate All ({previews.length})
              </Button>
              <Button
                onClick={handleGenerateSelected}
                loading={generating}
                icon={<Zap className="w-4 h-4" />}
              >
                Generate Selected ({selected.size})
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
