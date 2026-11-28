import { Link } from 'react-router-dom';
import Badge, { statusToBadgeVariant } from '../ui/Badge';
import Card, { CardHeader } from '../ui/Card';
import { LoadFailedState } from '../ui/EmptyState';
import { useLoad } from '../../hooks/useLoad';
import { supabase } from '../../lib/db';
import { fetchAllRows } from '../../lib/pagedRead';
import { BILL_LINKABLE_PO_STATUSES } from '../../lib/purchaseOrderBilling';
import type { POStatus } from '../../types';

export default function PurchaseOrderVendorBills({ poId, status }: { poId: string; status: POStatus }) {
  const bills = useLoad(poId, async () => {
    const { data, error } = await fetchAllRows((from, to) => supabase.from('vendor_bills')
      .select('id, bill_number, status', { count: 'exact' })
      .eq('purchase_order_id', poId)
      .is('deleted_at', null)
      .order('bill_date', { ascending: false })
      .order('id')
      .range(from, to));
    if (error) throw error;
    return data;
  }, { report: { tags: { source: 'fetch', action: 'purchase_order_vendor_bills' } } });

  return (
    <Card>
      <CardHeader title="Vendor bills" action={BILL_LINKABLE_PO_STATUSES.includes(status) && (
        <Link to={`/accounts-payable/bills/new?purchaseOrder=${encodeURIComponent(poId)}`}
          className="inline-flex min-h-11 items-center rounded text-sm font-medium text-crx-green underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-crx-green sm:min-h-6">
          Create vendor bill
        </Link>
      )} />
      {bills.status === 'failed' && <LoadFailedState title="Linked vendor bills could not be loaded" onRetry={() => void bills.reload()} />}
      {bills.status === 'loading' && <p role="status" className="text-sm text-secondary">Loading linked vendor bills…</p>}
      {bills.status === 'loaded' && (
        bills.data?.length ? <ul className="divide-y divide-gray-100">
          {bills.data.map(bill => (
            <li key={bill.id} className="flex flex-wrap items-center justify-between gap-x-3 py-1">
              <Link to={`/accounts-payable/bills/${bill.id}`}
                className="inline-flex min-h-11 items-center rounded text-sm font-medium text-crx-green underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-crx-green sm:min-h-6">
                Bill #{bill.bill_number}
              </Link>
              <Badge variant={statusToBadgeVariant[bill.status] || 'default'}>{bill.status.replace(/_/g, ' ')}</Badge>
            </li>
          ))}
        </ul> : <p className="text-sm text-secondary">No vendor bills linked.</p>
      )}
    </Card>
  );
}
