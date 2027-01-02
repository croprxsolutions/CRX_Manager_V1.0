import { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { RefreshCw, Tractor, ClipboardCheck, ArrowRight, CheckCircle2 } from 'lucide-react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import { BillJobConfirmModal } from './HandMadeBillNotes';
import { useToast } from '../ui/Toast';
import { useAuth } from '../../contexts/AuthContext';
import {
  supabase,
  assertRpcResult,
  assertTransferDataPresent,
  assertTransferResultForJob,
  isTransferInvoiceResultInvalid,
  sanitizeError,
  TRANSFER_INVOICE_UNVERIFIED_MESSAGE,
  transferInvoiceErrorMessage,
} from '../../lib/db';
import { useHasPage } from '../../hooks/useHasPage';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { Sentry } from '../../lib/sentry';
import { SkeletonCard } from '../ui/Skeleton';
import { LoadFailedState } from '../ui/EmptyState';
import { formatCents as fmt } from '../../lib/money';
import { fetchAllRows, pageWithList } from '../../lib/pagedRead';
import { toSentryError } from '../../lib/sentryError';
import { readSprayedAcres } from './sprayedAcres';
import { readTankJobHolds } from './tankJobHold';

// Phase 2 of the As-Applied / Field-Invoice build (read-only reconciliation).
// Surfaces the TWO reliable, actionable "applied but not yet billed" backlogs so
// nothing sprayed slips through unbilled:
//   1. Completed jobs with no invoice yet (jobs.status='completed', invoice_id NULL)
//   2. Approved blend tickets not yet billed (review_status='approved',
//      payment_status='unbilled')
//
// NOTE (Codex Phase-2 review): we deliberately do NOT add a third
// "application_records WHERE invoice_id IS NULL" section. application_records are
// DERIVED rows (source_type is only 'job' or 'blend_ticket'), so they would
// double-count the two backlogs above; worse, the blend-ticket billing rail
// updates blend_tickets.payment_status rather than reliably filling
// application_records.invoice_id, so billed/no-charge work could still show as
// "unbilled". The two source-of-truth backlogs above are the correct view.
//
// Job rows can be billed here through the same guarded RPC as JobDetail, except tank-stock jobs, which open their Billing part. Blend-ticket
// rows remain navigate-only because that billing path has a parked commission follow-up.
// (Lives under /field-invoices/* so it inherits the Field Invoices permission.)

interface UnbilledRow {
  id: string;
  ref: string;        // job_number / ticket_number
  date: string | null;
  acres: number | null;          // a job's planned acres, tank-stock or not; a blend ticket's own total
  amount_cents: number | null;   // the job's planned price, not what it will bill (blend tickets aren't priced until billed)
  customer_name: string;
  /** A tank-stock job: billed on the job itself, where its questions are answered. */
  billsOnJob: boolean;
  /** A tank-stock job that is not going to be billed, and why: nothing here offers to bill it. */
  hold?: { text: string; detail: string | null };
}

/** For someone without the Jobs page: nothing to open, and Bill next passes it by. */
const BILLED_ON_JOBS_PAGE = { text: 'Billed on the Jobs page', detail: 'Turned off for you' };
/** The job's Billing part. */
const jobBillingPath = (jobId: string) => `/jobs/${jobId}?tab=billing`;

interface Section {
  key: string;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  rows: UnbilledRow[];
  refLabel: string;
  acresLabel: string;
  amountLabel: string;
  parentPath: string;   // where "View all" goes (the list)
  rowPath: (id: string) => string;   // where a row click goes (the specific record)
}

interface TransferJobInvoiceResult {
  // Checked against the row's job before the request key is retired.
  job_id: string;
  invoice_id: string;
  invoice_number?: string;
  invoice_count?: number;
  split?: boolean;
}

interface JobInvoiceKeyControls {
  getKey: () => string;
  resetKey: () => void;
}

interface PendingJobInvoice extends JobInvoiceKeyControls {
  row: UnbilledRow;
}

type RawRow = Record<string, unknown> & { customer?: { farm_name?: string } | null };

function mapRows(data: RawRow[] | null, refKey: string, dateKey: string, amountKey?: string): UnbilledRow[] {
  return (data || []).map((r) => ({
    id: r.id as string,
    ref: (r[refKey] as string) || '—',
    date: (r[dateKey] as string | null) ?? null,
    acres: (r.total_acres as number | null) ?? null,
    amount_cents: amountKey ? ((r[amountKey] as number | null) ?? null) : null,
    customer_name: r.customer?.farm_name || 'Unknown',
    billsOnJob: r.stock_path === 'batch',
  }));
}

function CreateJobInvoiceButton({
  row,
  profileId,
  disabled,
  onRequest,
  onRegister,
}: {
  row: UnbilledRow;
  profileId: string;
  disabled: boolean;
  onRequest: (intent: PendingJobInvoice) => void;
  onRegister: (jobId: string, controls: JobInvoiceKeyControls | null) => void;
}) {
  const { getKey, resetKey } = useIdempotencyKey('transfer_job_to_invoice', profileId);

  useEffect(() => {
    onRegister(row.id, { getKey, resetKey });
    return () => onRegister(row.id, null);
  }, [getKey, onRegister, resetKey, row.id]);

  return (
    <Button
      size="sm"
      showChevron={false}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onRequest({ row, getKey, resetKey });
      }}
    >
      Create Invoice
    </Button>
  );
}

function TankJobAction({ row, onOpen }: { row: UnbilledRow; onOpen: () => void }) {
  if (row.hold) {
    return (
      <>
        <span className="block text-nav-dark">{row.hold.text}</span>
        {row.hold.detail && <span className="block text-xs text-secondary">{row.hold.detail}</span>}
      </>
    );
  }
  return (
    <Button size="sm" showChevron={false} aria-label={`Open billing: ${row.ref}`} onClick={(event) => { event.stopPropagation(); onOpen(); }}>
      Open billing
    </Button>
  );
}

export default function UnbilledApplicationsPanel() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { profile } = useAuth();
  const hasPage = useHasPage();
  const hasJobsPage = hasPage('/jobs');
  const [loading, setLoading] = useState(true);
  // The last read failed: "could not be loaded" shows in place of the backlogs, never
  // "all caught up" or an older list whose Create Invoice buttons still work (To-Do 10.5).
  const [loadFailed, setLoadFailed] = useState(false);
  // Only the newest read may fill the lists; an older one answering late is ignored.
  const fetchSeqRef = useRef(0);
  const [jobs, setJobs] = useState<UnbilledRow[]>([]);
  const [tickets, setTickets] = useState<UnbilledRow[]>([]);
  /** By job id; null while they are being read. */
  const [sprayedAcres, setSprayedAcres] = useState<Map<string, number> | 'failed' | null>(null);
  const [pendingJobInvoice, setPendingJobInvoice] = useState<PendingJobInvoice | null>(null);
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [lastCreatedMessage, setLastCreatedMessage] = useState<string | null>(null);
  const [billNextReady, setBillNextReady] = useState(false);
  const [reconciliationPendingJobIds, setReconciliationPendingJobIds] = useState<Set<string>>(() => new Set());
  const jobInvoiceKeysRef = useRef<Map<string, JobInvoiceKeyControls>>(new Map());
  // Bumped by every successful reconciliation. It keys each row action, so the remount that
  // gives a still-listed job a fresh component-local idempotency key always happens. React 19
  // can merge a fast loading true→false pair into one render, so the loading boundary alone
  // does not guarantee it.
  const [rowActionGeneration, setRowActionGeneration] = useState(0);

  const registerJobInvoiceKeys = useCallback((jobId: string, controls: JobInvoiceKeyControls | null) => {
    if (controls) {
      jobInvoiceKeysRef.current.set(jobId, controls);
    } else {
      jobInvoiceKeysRef.current.delete(jobId);
    }
  }, []);

  const fetchAll = useCallback(async (): Promise<boolean> => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);

    // A failed read clears the lists, so no older row keeps a live Create Invoice; Bill next
    // is hidden while loadFailed and comes back only over a list a later read returned.
    const fail = (err: unknown) => {
      if (seq !== fetchSeqRef.current) return false;
      Sentry.captureException(err, { tags: { source: 'fetch', page: 'unbilled-applications' } });
      toast('error', 'Failed to load unbilled applications');
      setJobs([]);
      setTickets([]);
      setPendingJobInvoice(null);
      setLoadFailed(true);
      setLoading(false);
      return false;
    };

    try {
      // The whole backlog, page by page (Goal 4): a 500-row cap hid the newest work.
      const [jobsRes, ticketsRes] = await Promise.all([
        fetchAllRows((from, to) => pageWithList(supabase
          .from('jobs')
          .select('id, job_number, job_date, total_acres, total_price_cents, stock_path, customer:customers(farm_name)', { count: 'exact' })
          .eq('status', 'completed')
          .is('invoice_id', null)
          .is('deleted_at', null)
          .order('job_date', { ascending: true })
          .order('id')
          .range(from, to))),
        fetchAllRows((from, to) => pageWithList(supabase
          .from('blend_tickets')
          .select('id, ticket_number, ticket_date, total_acres, customer:customers(farm_name)', { count: 'exact' })
          .eq('review_status', 'approved')
          .eq('payment_status', 'unbilled')
          .is('deleted_at', null)
          .order('ticket_date', { ascending: true })
          .order('id')
          .range(from, to))),
      ]);
      if (seq !== fetchSeqRef.current) return false;

      const firstError = jobsRes.error || ticketsRes.error;
      if (firstError) return fail(firstError);
      // No error but no list is a failed read too, not an empty backlog.
      if (!Array.isArray(jobsRes.data) || !Array.isArray(ticketsRes.data)) {
        return fail(new Error('The unbilled applications read returned no list'));
      }

      let jobRows = mapRows(jobsRes.data as RawRow[], 'job_number', 'job_date', 'total_price_cents');
      if (jobRows.some((row) => row.billsOnJob)) {
        const holds = hasJobsPage ? await readTankJobHolds() : null;
        if (seq !== fetchSeqRef.current) return false;
        jobRows = jobRows.map((row) => ({ ...row, hold: holds ? holds.get(row.id) : row.billsOnJob ? BILLED_ON_JOBS_PAGE : undefined }));
      }
      // Never waited for: the list and its buttons work while the sprayed acres are still on their way.
      setSprayedAcres(null);
      void readSprayedAcres(jobRows.map((row) => ({ id: row.id, tankStock: row.billsOnJob }))).then((acres) => {
        if (seq === fetchSeqRef.current) setSprayedAcres(acres);
      });
      setJobs(jobRows);
      setTickets(mapRows(ticketsRes.data as RawRow[], 'ticket_number', 'ticket_date'));
      setLoadFailed(false);
      setLoading(false);
      return true;
    } catch (err: unknown) {
      return fail(err);
    }
  }, [toast, hasJobsPage]);

  const refreshAndReconcile = useCallback(async () => {
    if (!await fetchAll()) return false;

    setRowActionGeneration((generation) => generation + 1);
    setReconciliationPendingJobIds(new Set());
    return true;
  }, [fetchAll]);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  const handleCreateInvoice = async () => {
    if (!profile || !pendingJobInvoice) return;
    // Every confirmation path lands here, so an unreconciled job can never start a new transfer.
    if (reconciliationPendingJobIds.has(pendingJobInvoice.row.id)) {
      setPendingJobInvoice(null);
      toast('error', TRANSFER_INVOICE_UNVERIFIED_MESSAGE);
      return;
    }
    setCreatingInvoice(true);

    try {
      const { data, error } = await supabase.rpc('transfer_job_to_invoice', {
        p_job_id: pendingJobInvoice.row.id,
        p_performed_by: profile.id,
        p_idempotency_key: pendingJobInvoice.getKey(),
      });
      if (error) throw error;

      assertTransferDataPresent(data);
      const result = assertTransferResultForJob(
        assertRpcResult<TransferJobInvoiceResult>(data, 'transfer_job_to_invoice'),
        pendingJobInvoice.row.id,
      );
      pendingJobInvoice.resetKey();

      const remainingJobs = jobs.filter((job) => job.id !== pendingJobInvoice.row.id);
      const successMessage = result.invoice_number
        ? `Invoice ${result.invoice_number} created`
        : result.split && (result.invoice_count ?? 0) > 1
          ? `${result.invoice_count} split invoices created`
          : 'Invoice created';

      setJobs(remainingJobs);
      setPendingJobInvoice(null);
      setLastCreatedMessage(successMessage);
      setBillNextReady(remainingJobs.some((job) => !job.hold));
      toast('success', successMessage);
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), {
        extra: { context: 'transfer_job_to_invoice', jobId: pendingJobInvoice.row.id },
      });
      const resultInvalid = isTransferInvoiceResultInvalid(err);
      if (resultInvalid) {
        const failedJobId = pendingJobInvoice.row.id;
        setPendingJobInvoice(null);
        setReconciliationPendingJobIds((current) => new Set(current).add(failedJobId));
        toast('error', transferInvoiceErrorMessage(err)!);
        // The row stays blocked if either authoritative list read fails. A
        // successful automatic or operator-triggered refresh settles whether an
        // invoice exists. A successful refresh remounts the row action (rowActionGeneration)
        // with a fresh component-local key before a new confirmation can run another mutation.
        await refreshAndReconcile();
      } else {
        toast('error', transferInvoiceErrorMessage(err) ?? sanitizeError(err));
      }
    } finally {
      setCreatingInvoice(false);
    }
  };

  const billable = jobs.filter((job) => !job.hold);
  const handleBillNext = () => {
    const nextJob = billable[0];
    if (!nextJob) {
      setBillNextReady(false);
      return;
    }
    if (nextJob.billsOnJob) {
      navigate(jobBillingPath(nextJob.id));
      return;
    }
    if (reconciliationPendingJobIds.has(nextJob.id)) {
      toast('error', TRANSFER_INVOICE_UNVERIFIED_MESSAGE);
      return;
    }

    const keyControls = jobInvoiceKeysRef.current.get(nextJob.id);
    if (!keyControls) {
      toast('error', 'The next job is still loading. Please try again.');
      return;
    }

    setPendingJobInvoice({ row: nextJob, ...keyControls });
  };

  const sections: Section[] = [
    {
      key: 'jobs',
      title: 'Completed jobs — not billed',
      subtitle: 'Spray jobs finished but no field invoice created yet',
      icon: <Tractor className="w-5 h-5 text-crx-green" />,
      rows: jobs,
      refLabel: 'Job #',
      acresLabel: 'Planned acres',
      amountLabel: 'Planned products $',
      parentPath: '/jobs',
      rowPath: (id: string) => `/jobs/${id}`,
    },
    {
      key: 'tickets',
      title: 'Approved blend tickets — not billed',
      subtitle: 'Approved tickets still marked unbilled',
      icon: <ClipboardCheck className="w-5 h-5 text-crx-green" />,
      rows: tickets,
      refLabel: 'Ticket #',
      acresLabel: 'Acres',
      amountLabel: 'Est. $',
      parentPath: '/blend-tickets',
      rowPath: (id: string) => `/blend-tickets/${id}`,
    },
  ];

  const totalUnbilled = jobs.length + tickets.length;

  const daysWaiting = (d: string | null): string => {
    if (!d) return '—';
    // eslint-disable-next-line react-hooks/purity -- display-only "days waiting" label
    const days = Math.floor((Date.now() - new Date(d + 'T00:00:00').getTime()) / 86400000);
    return days <= 0 ? 'today' : `${days}d`;
  };

  const fmtDate = (d: string | null) =>
    d ? new Date(d + 'T00:00:00').toLocaleDateString() : '—';

  if (loading) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* Header */}
      <div className="flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-xl font-semibold font-heading text-nav-dark">Unbilled Applications</h2>
          <p className="text-xs text-secondary mt-0.5">
            Applied work that has not been turned into a field invoice yet{loadFailed ? '.' : ` — ${totalUnbilled} item(s) across 2 billing backlogs.`}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:flex">
          <Button variant="ghost" size="sm" onClick={() => navigate('/field-invoices')}>
            Field Invoices
          </Button>
          <Button variant="secondary" size="sm" icon={<RefreshCw className="w-4 h-4" />} onClick={() => { void refreshAndReconcile(); }}>
            Refresh
          </Button>
        </div>
      </div>

      {lastCreatedMessage && !loadFailed && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-emerald-800">
            <CheckCircle2 className="w-5 h-5 text-crx-green shrink-0" />
            <span>{lastCreatedMessage}</span>
          </div>
          {billNextReady && billable.length > 0 && (
            <Button
              size="sm"
              showChevron={false}
              disabled={reconciliationPendingJobIds.has(billable[0].id)}
              onClick={handleBillNext}
            >
              Bill next ({billable.length} left)
            </Button>
          )}
        </div>
      )}

      {loadFailed ? (
        <Card>
          <LoadFailedState
            title="Unbilled applications could not be loaded"
            onRetry={() => { void refreshAndReconcile(); }}
          />
        </Card>
      ) : (
      <>
      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {sections.map((s) => (
          <Card key={`card-${s.key}`}>
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-lg bg-crx-green-light flex items-center justify-center">{s.icon}</div>
              <span className="text-sm text-secondary">{s.title}</span>
            </div>
            <p className="text-2xl font-semibold font-heading text-nav-dark">{s.rows.length}</p>
          </Card>
        ))}
      </div>

      {/* Sections */}
      {sections.map((s) => (
        <Card key={`section-${s.key}`} padding={false}>
          <div className="p-4 sm:p-5">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-nav-dark">{s.title}</h3>
                <p className="text-xs text-secondary">{s.subtitle}</p>
              </div>
              {hasPage(s.parentPath) && (
                <button
                  onClick={() => navigate(s.parentPath)}
                  className="flex min-h-[44px] shrink-0 items-center gap-1 text-xs text-crx-green hover:underline"
                >
                  View all <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>

            {s.rows.length === 0 ? (
              <p className="text-sm text-secondary py-6 text-center">Nothing unbilled here — all caught up.</p>
            ) : (
              <div className="max-w-full overflow-x-auto overscroll-x-contain">
                {s.key === 'jobs' && sprayedAcres === 'failed' && <p className="py-2 text-sm text-secondary">The sprayed acres could not be read. Refresh to try again.</p>}
                <table className="min-w-[42rem] text-sm">
                  <thead>
                    <tr className="text-left text-xs text-secondary border-b border-gray-100">
                      <th className="py-2 pr-4 font-medium">{s.refLabel}</th>
                      <th className="py-2 pr-4 font-medium">Customer</th>
                      <th className="py-2 pr-4 font-medium">Date</th>
                      <th className="py-2 pr-4 font-medium text-right">{s.acresLabel}</th>
                      {s.key === 'jobs' && <th className="py-2 pr-4 font-medium text-right">Sprayed acres</th>}
                      <th className="py-2 pr-4 font-medium text-right">{s.amountLabel}</th>
                      <th className="py-2 pr-4 font-medium text-right">Waiting</th>
                      {s.key === 'jobs' && profile && (
                        <th className="py-2 font-medium text-right">Action</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((row) => (
                      <tr
                        key={row.id}
                        onClick={hasPage(s.parentPath) ? () => navigate(s.rowPath(row.id)) : undefined}
                        className={`border-b border-gray-50 ${hasPage(s.parentPath) ? 'hover:bg-gray-50 cursor-pointer' : ''}`}
                      >
                        <td className="py-2 pr-4 font-medium text-nav-dark">{row.ref}</td>
                        <td className="py-2 pr-4">{row.customer_name}</td>
                        <td className="py-2 pr-4">{fmtDate(row.date)}</td>
                        <td className="py-2 pr-4 text-right">{row.acres != null ? row.acres : '—'}</td>
                        {s.key === 'jobs' && <td className="py-2 pr-4 text-right">{sprayedAcres === null ? '…' : sprayedAcres === 'failed' ? '—' : sprayedAcres.get(row.id) ?? '—'}</td>}
                        <td className="py-2 pr-4 text-right">{row.amount_cents != null ? fmt(row.amount_cents) : '—'}</td>
                        <td className="py-2 pr-4 text-right text-secondary">{daysWaiting(row.date)}</td>
                        {s.key === 'jobs' && profile && (
                          <td className="py-2 text-right">
                            {row.billsOnJob ? (
                              <TankJobAction row={row} onOpen={() => navigate(jobBillingPath(row.id))} />
                            ) : (
                              <CreateJobInvoiceButton
                                key={`${row.id}:${rowActionGeneration}`}
                                row={row}
                                profileId={profile.id}
                                disabled={creatingInvoice || reconciliationPendingJobIds.has(row.id)}
                                onRequest={setPendingJobInvoice}
                                onRegister={registerJobInvoiceKeys}
                              />
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>
      ))}
      </>
      )}

      <BillJobConfirmModal
        jobId={pendingJobInvoice?.row.id ?? null}
        open={pendingJobInvoice !== null}
        onClose={() => {
          if (!creatingInvoice) setPendingJobInvoice(null);
        }}
        onConfirm={() => { void handleCreateInvoice(); }}
        title="Create Invoice"
        message={pendingJobInvoice
          ? `Create the invoice for job ${pendingJobInvoice.row.ref}? This bills the job's chemicals + application fee.`
          : ''}
        confirmLabel="Create Invoice"
        variant="info"
        loading={creatingInvoice}
      />
    </div>
  );
}
