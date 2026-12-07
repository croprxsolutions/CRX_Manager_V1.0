import type { ReactNode } from 'react';
import { Lock, User } from 'lucide-react';
import Dropdown from '../ui/Dropdown';
import { repNoteText, type RepNote, type RepsLoad, type SalesRepOption } from '../../lib/orderSalesRep';

const LINK = 'shrink-0 font-medium text-crx-green hover:underline focus-visible:underline focus-visible:outline-none disabled:text-gray-400 disabled:no-underline';
const NONE = '__none__';
const LABEL_ID = 'new-order-sales-rep';

function SelfRep({ name }: { name: string }) {
  return (
    <div role="group" aria-labelledby={LABEL_ID} className="flex h-11 items-center gap-2 rounded-lg border border-gray-200 bg-cream px-3 text-sm text-nav-dark md:h-10">
      <User className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">You · {name}</span>
      <Lock className="h-4 w-4 shrink-0 text-secondary" aria-label="Locked" />
    </div>
  );
}

/** The fixed one-line helper under the field (DESIGN.md Inputs): nothing below it moves. */
function NoteLine({ text, tone, action }: { text: string; tone: 'muted' | 'strong' | 'error'; action?: ReactNode }) {
  const color = tone === 'error' ? ' text-red-600' : tone === 'strong' ? ' text-nav-dark' : '';
  return (
    <p aria-live="polite" className="mt-1 flex h-5 min-w-0 items-center gap-x-2 text-xs text-secondary">
      {text && <span className={`min-w-0 truncate${color}`} title={text}>{text}</span>}
      {action}
    </p>
  );
}

function OfferLinks({ onUse, onKeep, disabled }: { onUse: () => void; onKeep: () => void; disabled?: boolean }) {
  return (
    <>
      <button type="button" className={LINK} onClick={onUse} disabled={disabled}>Use it</button>
      <span aria-hidden="true" className="shrink-0 text-gray-400">·</span>
      <button type="button" className={LINK} onClick={onKeep} disabled={disabled}>Keep mine</button>
    </>
  );
}

/**
 * New Order's "Sales rep" (week 4 item 5, design approved 18 Nov). A sales rep sees themselves, locked: the database
 * records the creator. An admin picks from active sales reps or "No sales rep"; the line under it says where the rep
 * came from, or offers the customer's rep (Use it / Keep mine). While the rep list loads or after it failed, the
 * picker is locked and the line says so, never "No sales rep" (Luna, 18 Nov).
 */
export default function SalesRepField({ selfName, reps, load = 'ready', onRetry, value, note, onPick, onUse, onKeep, disabled, className = '' }: {
  /** Set for a sales rep: shown read-only as "You · name". */
  selfName?: string;
  reps: SalesRepOption[];
  load?: RepsLoad;
  onRetry?: () => void;
  value: string | null;
  note: RepNote;
  onPick: (id: string | null) => void;
  onUse: () => void;
  onKeep: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const label = <span id={LABEL_ID} className="mb-1 block text-sm font-medium text-nav-dark">Sales rep</span>;
  if (selfName !== undefined) {
    return <div className={`min-w-0 ${className}`}>{label}<SelfRep name={selfName} /><NoteLine text="Sales you create are recorded under you." tone="muted" /></div>;
  }
  const ready = load === 'ready';
  const line = load === 'loading' ? <NoteLine text="Loading sales reps…" tone="muted" />
    : load === 'failed' ? <NoteLine text="Couldn't load the sales reps." tone="error" action={onRetry && <button type="button" className={LINK} onClick={onRetry} disabled={disabled}>Retry</button>} />
      : <NoteLine text={repNoteText(note)} tone={note?.kind === 'offer' ? 'strong' : 'muted'} action={note?.kind === 'offer' && <OfferLinks onUse={onUse} onKeep={onKeep} disabled={disabled} />} />;
  return (
    <div className={`min-w-0 ${className}`}>
      {label}
      <Dropdown
        aria-label="Sales rep"
        value={ready ? value ?? NONE : null}
        placeholder={load === 'failed' ? 'Sales reps unavailable' : 'Loading…'}
        onChange={(v) => onPick(v === NONE ? null : v)}
        options={[{ value: NONE, label: 'No sales rep' }, ...reps.map((r) => ({ value: r.id, label: r.full_name }))]}
        disabled={disabled || !ready}
        noHelperRow
      />
      {line}
    </div>
  );
}
