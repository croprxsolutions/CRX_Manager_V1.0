import { useEffect, useRef, useState } from 'react';
import { User } from 'lucide-react';
import Modal, { ALERT_BUTTON } from '../ui/Modal';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import { useAuth } from '../../contexts/AuthContext';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { setOrderRep, useActiveSalesReps } from '../../lib/orderSalesRep';

const NONE = '__none__';

/**
 * The sale's rep on the line under the sale number (week 4 item 5, design approved 18 Nov). Admins get Change, or
 * Set rep when there is none (in amber); reps and cancelled or voided sales see it read-only. On a phone it takes its
 * own line with a 44 px target.
 */
export function SaleRepLine({ hasRep, name, isYou, canChange, onChange }: {
  hasRep: boolean; name: string | null; isYou: boolean; canChange: boolean; onChange: () => void;
}) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 max-md:min-h-11 max-md:basis-full">
      <span aria-hidden="true" className="max-md:hidden">·</span>
      <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {hasRep
        ? <span>Sales rep: <strong className="font-medium text-nav-dark">{isYou ? 'You' : name || 'Unknown'}</strong></span>
        : <span className={canChange ? 'text-amber-800' : ''}>No sales rep</span>}
      {canChange && (
        <button type="button" onClick={onChange} className="rounded-md px-1 font-medium text-crx-green hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green/30 max-md:min-h-11">
          {hasRep ? 'Change' : 'Set rep'}
        </button>
      )}
    </span>
  );
}

const DRAFTS_OPEN = "Void this sale's draft invoices first, then change the rep.";

/**
 * Change sales rep: active sales reps or "No sales rep". A bottom sheet on phones (the kit's alert dialog). It sends
 * the row_version the page loaded (#2771); a sale with an open draft says to void the drafts first and can't save,
 * as set_order_salesman would refuse it (ORDER_REP_DRAFTS_OPEN).
 */
export function SalesRepDialog({ open, orderId, orderLabel, currentId, currentName, rowVersion, hasDrafts, onClose, onSaved }: {
  open: boolean; orderId: string; orderLabel: string; currentId: string | null; currentName: string | null;
  rowVersion: number | null; hasDrafts: boolean;
  onClose: () => void; onSaved: (forOrderId: string, id: string | null, name: string | null) => void;
}) {
  const { profile } = useAuth();
  const { reps, load, retry } = useActiveSalesReps(open);
  const idem = useIdempotencyKey('set_order_salesman', profile?.id || '');
  const [choice, setChoice] = useState<string | null>(currentId);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The row_version the pick was made on (null when none was known): a newer one loaded under the open dialog is
  // refused as stale (Sol screens r1 MED 4, r2 MED 6). A refresh that changes the current rep keeps a pick (r2 MED 7).
  const pickedAt = useRef<{ version: number | null } | null>(null);
  useEffect(() => { if (open) { setProblem(null); pickedAt.current = null; } }, [open]);
  useEffect(() => { if (open && !pickedAt.current) setChoice(currentId); }, [open, currentId]);
  // A late answer after the dialog is gone (the user moved to another sale) must not touch the new one (Luna).
  const mounted = useRef(true);
  // Set in setup too, so StrictMode's effect replay can't leave it false (Luna round 5).
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const save = async () => {
    if (choice === currentId) { onClose(); return; }
    setSaving(true);
    const { problem: message } = await setOrderRep(orderId, choice, pickedAt.current ? pickedAt.current.version : rowVersion, idem);
    if (!mounted.current) return;
    setSaving(false);
    if (message) { setProblem(message); return; }
    onSaved(orderId, choice, reps.find((r) => r.id === choice)?.full_name ?? null);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeDisabled={saving}
      title="Change sales rep"
      size="alert"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving} className={ALERT_BUTTON}>Cancel</Button>
          <Button onClick={() => void save()} loading={saving} disabled={load !== 'ready' || hasDrafts} className={ALERT_BUTTON}>Change rep</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-left">
        {/* In the body: the kit's alert dialog shows no subtitle. */}
        <p className="text-sm text-nav-dark">{orderLabel}</p>
        <Dropdown
          label="Sales rep"
          value={load === 'ready' ? choice ?? NONE : null}
          placeholder={load === 'failed' ? 'Sales reps unavailable' : 'Loading sales reps…'}
          onChange={(v) => { setChoice(v === NONE ? null : v); setProblem(null); pickedAt.current = { version: rowVersion }; }}
          options={[
            { value: NONE, label: 'No sales rep' },
            // A current rep who is no longer an active sales rep is still shown as the current choice (Sol r1 LOW).
            ...(currentId && !reps.some((r) => r.id === currentId) ? [{ value: currentId, label: `${currentName || 'Unknown'} (inactive)` }] : []),
            ...reps.map((r) => ({ value: r.id, label: r.full_name })),
          ]}
          helper={currentId ? `Was ${currentName || 'Unknown'}.` : 'No rep yet.'}
          disabled={saving || load !== 'ready' || hasDrafts}
        />
        {load === 'failed' && (
          <p role="alert" className="text-sm text-red-600">Couldn&apos;t load the sales reps. <button type="button" onClick={retry} className="font-medium text-crx-green underline">Retry</button></p>
        )}
        <p className="text-sm text-secondary">The rep sees this sale and its invoices and gets it in their sales reports. The change is logged.</p>
        {(problem || hasDrafts) && <p role="alert" className="text-sm text-red-600">{hasDrafts ? DRAFTS_OPEN : problem}</p>}
      </div>
    </Modal>
  );
}
