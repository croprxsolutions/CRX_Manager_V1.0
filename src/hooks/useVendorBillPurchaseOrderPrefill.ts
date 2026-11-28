import { useEffect, useState } from 'react';
import { useLoad } from './useLoad';
import { supabase } from '../lib/db';
import { BILL_LINKABLE_PO_STATUSES } from '../lib/purchaseOrderBilling';
import type { PurchaseOrder } from '../types';

export type BillPurchaseOrder = Pick<PurchaseOrder, 'id' | 'po_number' | 'vendor'> & { status: string };

type PrefillOptions = {
  requestedPo: string | null;
  vendorsReady: boolean;
  intentLocked: boolean;
  selectPurchaseOrder: (po: BillPurchaseOrder) => boolean;
};

export function useVendorBillPurchaseOrderPrefill({ requestedPo, vendorsReady, intentLocked, selectPurchaseOrder }: PrefillOptions) {
  const [status, setStatus] = useState<'pending' | 'unavailable' | 'done'>(requestedPo ? 'pending' : 'done');
  const activeStatus = intentLocked ? 'done' : status;
  const purchaseOrder = useLoad(vendorsReady && activeStatus === 'pending' ? requestedPo : null, async () => {
    const { data, error } = await supabase.from('purchase_orders')
      .select('id, po_number, vendor, status')
      .eq('id', requestedPo || '')
      .in('status', [...BILL_LINKABLE_PO_STATUSES])
      .maybeSingle();
    if (error) throw error;
    return data;
  }, { report: { tags: { source: 'fetch', page: 'new-vendor-bill', action: 'prefill_purchase_order' } } });

  useEffect(() => {
    if (intentLocked || status !== 'pending') return;
    if (purchaseOrder.status === 'loaded') {
      setStatus(purchaseOrder.data && selectPurchaseOrder(purchaseOrder.data) ? 'done' : 'unavailable');
    }
  }, [intentLocked, purchaseOrder, selectPurchaseOrder, status]);

  const viewStatus = activeStatus === 'pending' && purchaseOrder.status === 'failed' ? 'failed' : activeStatus;
  return { status: viewStatus, blocksSave: activeStatus !== 'done', retry: purchaseOrder.reload, confirmSelection: () => setStatus('done') };
}
