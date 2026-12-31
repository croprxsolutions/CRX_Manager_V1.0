import { useEffect, useState } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import ClearExpiredIntentButton from '../ClearExpiredIntentButton';
import { formatCents as fmt } from '../../lib/money';
import { batchOwner, isReadableBatch, noteDroppedBatch, type KeptPrepayBatch, type PrepayBatch } from './usePrepayBatchSave';

/** A connection can stay open without ever answering: say how to get on, once a save is clearly slow. */
function SavingNotice({ delayMs, kept }: { delayMs: number; kept: boolean }) {
  const [shown, setShown] = useState(delayMs === 0);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);
  if (!shown) return null;
  return (
    <Card>
      <p role="status" className="text-sm text-nav-dark">
        {kept
          ? 'A prepay save is still being saved. This page updates when it ends. If this stays for more than a minute, reload the page.'
          : 'Still checking the prepay already recorded. Nothing has been sent yet. Reloading the page clears the staged lines.'}
      </p>
    </Card>
  );
}

/** The save whose reply was lost, or the one still running: what it holds and the one way on. */
export default function UnconfirmedPrepayBatch({ batch, saveRunning, ownSave, checking, onFinish, onOpenCustomer }: {
  batch: KeptPrepayBatch;
  saveRunning: boolean;
  ownSave: boolean;
  checking: boolean;
  onFinish: (request: PrepayBatch) => void;
  onOpenCustomer: (id: string) => void;
}) {
  if (saveRunning) return <SavingNotice delayMs={ownSave ? 15_000 : 0} kept={!checking} />;
  if (!batch.isIntentLocked) return null;
  const other = batch.foreignRequest?.intent;
  const request = isReadableBatch(batch.unresolvedIntent) ? batch.unresolvedIntent : null;
  return (
    <Card>
      <div role="alert" className="space-y-3 text-sm text-nav-dark">
        {request ? (
          <>
            <p className="font-semibold">A prepay save for {batchOwner(request)} was not confirmed</p>
            <ul className="space-y-1">
              {request.lines.map((line, i) => <li key={i}>{line.invoiceNumber}: {fmt(line.amount_cents)}</li>)}
            </ul>
            {batch.isRetryExpired ? (
              <>
                <p>It is too old to finish safely. Check these invoices to see whether the prepay was applied. Do not enter it again before that.</p>
                <ClearExpiredIntentButton
                  intent={batch}
                  operation="batch_apply_prepayments"
                  onCleared={() => { const key = batch.clearableExpiredRequest?.idempotencyKey; if (key) noteDroppedBatch(key); }}
                />
              </>
            ) : (
              <>
                <p>It may already be applied. Finishing it checks first, and sends the same save again only if it is not recorded. It is never applied twice.</p>
                <Button onClick={() => onFinish(request)}>Finish this save</Button>
              </>
            )}
          </>
        ) : isReadableBatch(other) ? (
          <>
            <p>A prepay save for {batchOwner(other)} was not confirmed. Finish it before applying more prepay.</p>
            <Button variant="secondary" onClick={() => onOpenCustomer(other.customerId)}>Open {batchOwner(other)}</Button>
          </>
        ) : (
          <p>
            This browser&apos;s record of an earlier prepay save cannot be read, so no prepay can be applied here. Check the invoices you last worked on, and report this.
          </p>
        )}
      </div>
    </Card>
  );
}
