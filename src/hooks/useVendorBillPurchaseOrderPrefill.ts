import { useEffect, useState } from 'react';
import { useLoad } from './useLoad';
import { supabase } from '../lib/db';
import { BILL_LINKABLE_PO_STATUSES } from '../lib/purchaseOrderBilling';
import type { PurchaseOrder } from '../types';

export type BillPurchaseOrder = Pick<PurchaseOrder, 'id' | 'po_number' | 'vendor' | 'vendor_id'> & { status: string };

const PO_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type PrefillOptions = {
  requestedPo: string | null;
  vendorsReady: boolean;
  intentLocked: boolean;
  selectPurchaseOrder: (po: BillPurchaseOrder) => boolean;
};

export function useVendorBillPurchaseOrderPrefill({ requestedPo, vendorsReady, intentLocked, selectPurchaseOrder }: PrefillOptions) {
  const [status, setStatus] = useState<'pending' | 'unavailable' | 'done' | 'held'>(() => {
    if (requestedPo === null) return 'done';
    return PO_ID.test(requestedPo) ? 'pending' : 'unavailable';
  });
  const activeStatus = intentLocked || status === 'held' ? 'done' : status;
  const purchaseOrder = useLoad(vendorsReady && activeStatus === 'pending' ? requestedPo : null, async () => {
    const { data, error } = await supabase.from('purchase_orders')
      .select('id, po_number, vendor, vendor_id, status')
      .eq('id', requestedPo || '')
      .in('status', [...BILL_LINKABLE_PO_STATUSES])
      .maybeSingle();
    if (error) throw error;
    return data;
  }, { report: { tags: { source: 'fetch', page: 'new-vendor-bill', action: 'prefill_purchase_order' } } });

  useEffect(() => {
    if (status !== 'pending' && status !== 'unavailable') return;
    // The form holds an earlier save's figures: never move them onto this link's PO, even after the lock clears (#3236).
    if (intentLocked) {
      setStatus('held');
      return;
    }
    if (status !== 'pending') return;
    if (purchaseOrder.status === 'loaded') {
      setStatus(purchaseOrder.data && selectPurchaseOrder(purchaseOrder.data) ? 'done' : 'unavailable');
    }
  }, [intentLocked, purchaseOrder, selectPurchaseOrder, status]);

  const viewStatus = activeStatus === 'pending' && purchaseOrder.status === 'failed' ? 'failed' : activeStatus;
  const blocksSave = activeStatus !== 'done';
  return { status: viewStatus, linkHeld: status === 'held', blocksSave, locksTerms: intentLocked || blocksSave,
    retry: purchaseOrder.reload, confirmSelection: () => setStatus('done') };
}
