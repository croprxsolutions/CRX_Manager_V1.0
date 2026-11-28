import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLoad } from './useLoad';
import { supabase } from '../lib/db';
import { BILL_LINKABLE_PO_STATUSES } from '../lib/purchaseOrderBilling';
import type { PurchaseOrder } from '../types';

export type BillPurchaseOrder = Pick<PurchaseOrder, 'id' | 'po_number' | 'vendor'> & { status: string };

type PrefillOptions = {
  isAdmin: boolean;
  vendorsReady: boolean;
  intentLocked: boolean;
  selectPurchaseOrder: (po: BillPurchaseOrder) => boolean;
};

export function useVendorBillPurchaseOrderPrefill({ isAdmin, vendorsReady, intentLocked, selectPurchaseOrder }: PrefillOptions) {
  const [params] = useSearchParams();
  const [requestedPo] = useState(() => params.get('purchaseOrder'));
  const [status, setStatus] = useState<'pending' | 'unavailable' | 'done'>(requestedPo ? 'pending' : 'done');
  const activeStatus = intentLocked ? 'done' : status;
  const purchaseOrder = useLoad(isAdmin && vendorsReady && activeStatus === 'pending' ? requestedPo : null, async () => {
    const { data, error } = await supabase.from('purchase_orders')
      .select('id, po_number, vendor, status')
      .eq('id', requestedPo || '')
      .in('status', [...BILL_LINKABLE_PO_STATUSES])
      .maybeSingle();
    if (error) throw error;
    return data;
  }, { report: { tags: { source: 'fetch', page: 'new-vendor-bill', action: 'prefill_purchase_order' } } });

  useEffect(() => {
    if (status !== 'pending') return;
    if (intentLocked) setStatus('done');
    else if (purchaseOrder.status === 'loaded') {
      setStatus(purchaseOrder.data && selectPurchaseOrder(purchaseOrder.data) ? 'done' : 'unavailable');
    } else if (purchaseOrder.status === 'failed') setStatus('unavailable');
  }, [intentLocked, purchaseOrder, selectPurchaseOrder, status]);

  return { status: activeStatus, blocksSave: activeStatus !== 'done', confirmSelection: () => setStatus('done') };
}
