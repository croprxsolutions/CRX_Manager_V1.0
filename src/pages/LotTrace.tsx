import { useState, useRef, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import Card from '../components/ui/Card';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import DataTable, { type Column } from '../components/ui/DataTable';
import RecordNumber from '../components/reports/RecordNumber';
import SplitHeading from '../components/ui/SplitHeading';
import { useToast } from '../components/ui/Toast';
import { traceLot } from '../lib/lotRpc';
import { readRecordFields, recordFarms } from '../lib/recordFarms';
import { sanitizeError } from '../lib/db';
import { Sentry } from '../lib/sentry';
import { toSentryError } from '../lib/sentryError';
import { parseLocalDate } from '../lib/dateUtils';
import type { LotApplicationTraceRow } from '../types';

/** The rows as one text, whatever their order: equal rows come back in any order. */
const asText = (rows: LotApplicationTraceRow[]) => rows.map((row) => JSON.stringify(row)).sort().join();

/**
 * The trace names only the job's customer; in a recall every farm that owns a field of the record must be thought of too. One
 * whose field was filed at 0 acres says so: that can mean not sprayed or left blank. A row whose lot a correction cleared keeps the
 * job's customer: its field is the one filed before, and the record may hold others now. `complete` is false when an owner may be
 * missing, also because a correction came in between the two reads.
 */
async function traceWithFieldOwners(lot: string): Promise<{ rows: LotApplicationTraceRow[]; complete: boolean }> {
  const rows = await traceLot(lot);
  const live = rows.filter((row) => !row.lot_cleared);
  if (live.length === 0) return { rows, complete: true };
  try {
    const fields = await readRecordFields(live.map((row) => row.application_record_id));
    let complete = asText(await traceLot(lot)) === asText(rows);
    const named = rows.map((row) => {
      if (row.lot_cleared) return row;
      const own = fields.get(row.application_record_id) ?? [];
      if (own.length === 0 || own.some((field) => !field.customer_id || (field.customer_id !== row.customer_id && !field.customer?.farm_name))) complete = false;
      return { ...row, customer_name: recordFarms({ id: row.customer_id, name: row.customer_name || '—' }, own, true).names };
    });
    return { rows: named, complete };
  } catch (err) {
    Sentry.captureException(toSentryError(err), { tags: { source: 'fetch', action: 'lot_trace_field_owners' } });
    return { rows, complete: false };
  }
}

/**
 * Lot Trace — the recall / compliance payoff of B1. Enter a lot number and see every
 * application that used it: product, field(s), date, customer, applicator, record #, invoice.
 * Reads through get_lot_application_trace (admin/sales gated, case-insensitive). The migration
 * that creates the RPC is parked pending go-live, so this lands together with it; the page is
 * proven by a mocked-RPC component test until then (live walkthrough moves to post-apply).
 */
export default function LotTrace() {
  const { toast } = useToast();
  const [lotNumber, setLotNumber] = useState('');
  const [rows, setRows] = useState<LotApplicationTraceRow[]>([]);
  const [ownersComplete, setOwnersComplete] = useState(true);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchedLot, setSearchedLot] = useState('');
  // A FAILED lookup must never read as "nothing found" — for a recall/compliance search that
  // false negative is dangerous. On error we surface this instead of the empty-results state.
  const [searchError, setSearchError] = useState<string | null>(null);
  // Monotonic id for the in-flight lookup. A search claims the next id; any completion whose
  // id is no longer current is a superseded (out-of-order) response and is ignored — otherwise
  // a slow lookup for lot A that resolves AFTER a newer lookup for lot B would write A's rows
  // (or error) under lot B's label, a false trace on a recall/compliance screen.
  const reqIdRef = useRef(0);
  const recordCount = new Set(rows.map((row) => row.application_record_id)).size;
  const clearedCount = rows.filter((row) => row.lot_cleared).length;

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const lot = lotNumber.trim();
    if (!lot) {
      toast('error', 'Enter a lot number to trace');
      return;
    }
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setSearchedLot(lot);
    setSearchError(null);
    // Drop the previous lot's results synchronously so the summary <p> (which the DataTable's
    // loading state does NOT gate) can't show the prior count under the new lot while loading.
    setSearched(false);
    setRows([]);
    try {
      const result = await traceWithFieldOwners(lot);
      if (reqId !== reqIdRef.current) return; // superseded by a newer search — ignore stale rows
      setRows(result.rows);
      setOwnersComplete(result.complete);
      setSearched(true);
    } catch (err) {
      if (reqId !== reqIdRef.current) return; // superseded by a newer search — ignore stale error
      Sentry.captureException(err, { tags: { source: 'rpc', action: 'get_lot_application_trace' } });
      const msg = sanitizeError(err);
      toast('error', msg);
      setRows([]);
      setSearchError(msg); // do NOT mark as a completed (empty) search — it failed
    } finally {
      if (reqId === reqIdRef.current) setLoading(false); // only the latest search controls loading
    }
  };

  const columns: Column<LotApplicationTraceRow>[] = [
    {
      key: 'lot_number',
      header: 'Lot #',
      sortable: true,
      render: (r) => <span className="font-mono text-xs font-medium text-nav-dark">{r.lot_number}</span>,
    },
    // Second, so its mark shows on a phone without scrolling the table sideways.
    {
      key: 'record_number',
      header: 'Record #',
      sortable: true,
      render: (r) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <RecordNumber record={r} className="font-mono text-xs" />
          {r.lot_cleared && <Badge variant="warning">Cleared by a correction</Badge>}
        </span>
      ),
    },
    {
      key: 'product_name',
      header: 'Product',
      sortable: true,
      render: (r) => <span className="font-medium">{r.product_name || '—'}</span>,
    },
    {
      key: 'application_date',
      header: 'Applied',
      sortable: true,
      render: (r) => parseLocalDate(r.application_date).toLocaleDateString(),
    },
    {
      key: 'customer_name',
      header: 'Customer',
      sortable: true,
      render: (r) => r.customer_name || '—',
    },
    {
      key: 'field_names',
      header: 'Field(s)',
      render: (r) => r.field_names || '—',
    },
    {
      key: 'applicator_name',
      header: 'Applicator',
      sortable: true,
      render: (r) => r.applicator_name || '—',
    },
    {
      key: 'source_receiving_record_id',
      header: 'Source',
      render: (r) => (
        <Badge variant={r.source_receiving_record_id ? 'info' : 'default'}>
          {r.source_receiving_record_id ? 'Received lot' : 'Entered'}
        </Badge>
      ),
    },
    {
      key: 'invoice_id',
      header: 'Invoiced',
      render: (r) => (r.invoice_id ? <Badge variant="success">Yes</Badge> : <span className="text-secondary">—</span>),
    },
  ];

  return (
    <div className="space-y-6">
      <SplitHeading title="Lot" accent="Trace" />

      <Card>
        <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[16rem]">
            <label htmlFor="lot-trace-input" className="block text-xs font-medium text-secondary mb-1">
              Lot number
            </label>
            <input
              id="lot-trace-input"
              value={lotNumber}
              onChange={(e) => setLotNumber(e.target.value)}
              placeholder="e.g. ABC-12345"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
            />
          </div>
          <Button
            type="submit"
            icon={<Search className="w-4 h-4" />}
            showChevron={false}
            disabled={loading}
          >
            {loading ? 'Tracing…' : 'Trace lot'}
          </Button>
        </form>
        <p className="mt-2 text-xs text-secondary">
          Find every application that used a lot — its products, fields, dates, customers, and applicators.
          Matching is case-insensitive.
        </p>
      </Card>

      {searchError ? (
        <Card>
          <div className="py-8 text-center text-sm text-red-600">
            Couldn't trace lot <span className="font-mono">{searchedLot}</span>: {searchError}. This is a
            failed lookup, not a confirmed "no results" — please try again.
          </div>
        </Card>
      ) : searched ? (
        <Card padding={false}>
          <div className="p-5">
            {rows.length > 0 && (
              <p className="mb-3 text-sm text-secondary">
                {recordCount} spray record{recordCount !== 1 ? 's' : ''} used lot{' '}
                <span className="font-mono text-nav-dark">{searchedLot}</span>.
                {clearedCount > 0 && ` A correction cleared the lot from ${clearedCount} row${clearedCount !== 1 ? 's' : ''} below. Check those fields too, and who owns them: Customer there is the job's customer only.`}
              </p>
            )}
            {!ownersComplete && (
              <p role="alert" className="mb-3 text-sm text-red-600">
                The owners of some fields could not be read, or a record changed just now, so Customer may not name every farm. Trace the lot again, or check who owns each field.
              </p>
            )}
            <DataTable
              data={rows as unknown as Record<string, unknown>[]}
              columns={columns as unknown as Column<Record<string, unknown>>[]}
              searchable
              searchPlaceholder="Filter results..."
              searchKeys={['lot_number', 'product_name', 'customer_name', 'field_names', 'applicator_name', 'record_number']}
              emptyTitle={`No applications found for "${searchedLot}"`}
              emptyDescription="No application has recorded this lot. Check the number, or it may not be entered yet."
              loading={loading}
            />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
