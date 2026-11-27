import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { isStagingDatabase } from '../../lib/appEnv';
import { Sentry } from '../../lib/sentry';
import Button from '../ui/Button';
import Modal from '../ui/Modal';

interface ReadySplit {
  state: 'ready';
  receipt_id: string;
  target_id: string;
  target_name: string;
  lot: string;
  quantity: number;
  shared_before: number;
  shared_after: number;
  total: number;
}

interface CompletedSplit {
  state: 'completed';
  po_id: string;
  po_number: string;
  lot: string;
  quantity: number;
}

type SplitView = ReadySplit | CompletedSplit | { state: 'unavailable' };

interface StagingStockSplitProps {
  productId: string;
  productName: string;
  profileId: string;
  disabled: boolean;
  disabledReason?: string;
  onStockChanged: () => void;
}

function checkedSplit(data: unknown, rpc: string): SplitView {
  const view = assertRpcResult<SplitView>(data, rpc);
  if (view.state === 'unavailable') return view;
  if (view.state === 'completed' && view.po_id && view.po_number && view.lot && Number.isFinite(view.quantity)) return view;
  if (view.state === 'ready' && view.receipt_id && view.target_id && view.target_name && view.lot
    && [view.quantity, view.shared_before, view.shared_after, view.total].every(Number.isFinite)) return view;
  throw new Error('Unexpected stock split result');
}

function EligibleSplitDetails({ preview }: { preview: ReadySplit }) {
  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-2 gap-2">
        <dt className="text-secondary">Player lot</dt>
        <dd className="break-words font-medium">{preview.lot}</dd>
        <dt className="text-secondary">Move to</dt>
        <dd className="font-medium">{preview.target_name}</dd>
        <dt className="text-secondary">Shared stock</dt>
        <dd>{preview.shared_before} → {preview.shared_after} gal</dd>
        <dt className="text-secondary">Separate Player stock</dt>
        <dd>0 → {preview.quantity} gal</dd>
        <dt className="font-medium">Total on hand</dt>
        <dd className="font-medium">{preview.total} gal</dd>
      </dl>
      <p className="text-secondary">CRX will reverse the original receipt, cancel its purchase order, and receive the same lot on a replacement order.</p>
    </div>
  );
}

export default function StagingStockSplit({
  productId, productName, profileId, disabled, disabledReason, onStockChanged,
}: StagingStockSplitProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<SplitView | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const previewRequest = useRef(0);
  const intent = view?.state === 'ready'
    ? JSON.stringify([productId, view.receipt_id, view.target_id, view.shared_before])
    : '';
  const { getKey, resetKey } = useIdempotencyKey('split_staging_fixture_stock', profileId, intent);

  async function openPreview() {
    const request = ++previewRequest.current;
    setOpen(true);
    setError('');
    setView(null);
    setLoading(true);
    try {
      const reply = await supabaseUntyped.rpc('preview_staging_fixture_stock_split', { p_source_product_id: productId });
      if (request !== previewRequest.current) return;
      if (reply.error) throw reply.error;
      const preview = checkedSplit(reply.data, 'preview_staging_fixture_stock_split');
      if (preview.state === 'completed') onStockChanged();
      setView(preview);
    } catch (err) {
      if (request !== previewRequest.current) return;
      Sentry.captureException(err, { extra: { context: 'staging_stock_split_preview' } });
      setError('Could not load the split preview. Close the dialog and try again.');
    } finally {
      if (request === previewRequest.current) setLoading(false);
    }
  }

  function closePreview() {
    previewRequest.current++;
    setOpen(false);
  }

  async function confirmSplit() {
    if (view?.state !== 'ready' || saving) return;
    setSaving(true);
    setError('');
    try {
      const reply = await supabaseUntyped.rpc('split_staging_fixture_stock', {
        p_source_product_id: productId,
        p_receipt_id: view.receipt_id,
        p_target_id: view.target_id,
        p_expected_shared_qty: view.shared_before,
        p_idempotency_key: getKey(),
      });
      if (reply.error) throw reply.error;
      const completed = checkedSplit(reply.data, 'split_staging_fixture_stock');
      if (completed.state !== 'completed') throw new Error('Unexpected split result');
      resetKey();
      setView(completed);
      onStockChanged();
    } catch (err) {
      const message = err && typeof err === 'object' && 'message' in err ? err.message : '';
      if (message === 'STAGING_SPLIT_PREVIEW_STALE' || message === 'STAGING_SPLIT_CONFLICTING_RETRY') {
        setView(null);
        setError('The stock split changed. Close and reopen the preview for the current result.');
      } else {
        Sentry.captureException(err, { extra: { context: 'staging_stock_split_confirm' } });
        setError('Could not confirm the split. Try again to check the same split, or close and reopen the preview.');
      }
    } finally {
      setSaving(false);
    }
  }

  if (!isStagingDatabase(import.meta.env.VITE_SUPABASE_URL)
    || !/^Fake Gen Blazer Shared [0-9a-f]{8} 5 gal$/.test(productName)) return null;

  return (
    <>
      <Button type="button" size="sm" variant="secondary" showChevron={false} disabled={disabled || open} title={disabledReason}
        onClick={() => void openPreview()}>
        Split stock…
      </Button>
      <Modal open={open} onClose={closePreview} closeDisabled={saving} title="Split stock"
        footer={<>
          <Button type="button" variant="secondary" disabled={saving} onClick={closePreview}>
            {view?.state === 'completed' ? 'Done' : 'Close'}
          </Button>
          {view?.state === 'ready' && (
            <Button type="button" loading={saving} disabled={saving} onClick={() => void confirmSplit()}>
              Confirm split
            </Button>
          )}
        </>}
      >
        {loading && <p role="status" className="text-sm text-secondary">Loading split preview…</p>}
        {error && <p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
        {view?.state === 'unavailable' && <p className="text-sm text-secondary">No eligible Player lot is available for this size.</p>}
        {view?.state === 'ready' && <EligibleSplitDetails preview={view} />}
        {view?.state === 'completed' && (
          <div role="status" className="space-y-2 text-sm">
            <p className="font-medium">Split complete. {view.quantity} gal moved to the separate Player product.</p>
            <p>Lot {view.lot} is on <Link className="underline" to={'/purchase-orders/' + view.po_id}>{view.po_number}</Link>.</p>
          </div>
        )}
      </Modal>
    </>
  );
}
