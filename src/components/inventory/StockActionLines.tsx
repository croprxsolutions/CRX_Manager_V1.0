import { useEffect, useRef, useState } from 'react';
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';
import { refusalText, useSafeSave, type SafeSaveOutcome, type SafeSaveRequest } from '../../hooks/useSafeSave';
import { assertRpcResult, supabase } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { announceStockChanged } from '../../lib/stockChanged';

/**
 * Releasing a hold and deleting a stock row on the Inventory page. Each press is one line near the top of the
 * page, and the line owns its request until it is settled, so nothing is lost when the row, the holds panel or
 * the confirm window goes away. Contract: docs/plans/2026-12-22-safe-save-inventory-CONTRACT.md.
 */
export type NewStockAction = {
  /** The hold, or the stock row. */
  recordId: string;
  /** What the person pressed on, in words. */
  label: string;
} & ({ kind: 'release' } | { kind: 'delete'; /** As shown when the person confirmed. */ quantity: number });
/** `lineId` is new for every press: a line never picks up what an earlier line left behind. */
export type StockAction = NewStockAction & { lineId: string };

const READ_LIMIT_MS = 15_000;

const WORDS = {
  release: {
    operation: 'release_inventory_hold', idField: 'hold_id',
    sending: 'Releasing hold', unclear: "We can't tell yet whether this hold was released",
    done: 'Hold released', refused: 'Hold not released', whereToCheck: 'Active Holds',
  },
  delete: {
    operation: 'retire_inventory_item', idField: 'inventory_id',
    sending: 'Deleting inventory item', unclear: "We can't tell yet whether this inventory item was deleted",
    done: 'Inventory item deleted', refused: 'Inventory item not deleted', whereToCheck: 'the inventory list',
  },
} as const;

const isAlreadyReleased = (data: unknown) => (data as { status?: unknown } | null)?.status === 'already_released';

/** What the server compares, and the call that sends it. */
function buildRequest(action: StockAction, userId: string): Pick<SafeSaveRequest, 'content' | 'send'> {
  if (action.kind === 'delete') {
    const args = { p_inventory_id: action.recordId, p_performed_by: userId };
    return {
      content: args,
      send: (key, signal) => supabase.rpc('retire_inventory_item', { ...args, p_idempotency_key: key }).abortSignal(signal),
    };
  }
  const args = { p_hold_id: action.recordId, p_performed_by: userId };
  return {
    content: args,
    send: async (key, signal) => {
      const { data, error } = await supabase.rpc('release_inventory_hold', { ...args, p_idempotency_key: key }).abortSignal(signal);
      if (error) return { data: null, error };
      const reply = assertRpcResult<object>(data, 'release_inventory_hold');
      // This answer names no hold, and an answer without the record's id counts as unclear.
      return { data: isAlreadyReleased(reply) ? { ...reply, hold_id: action.recordId } : reply, error: null };
    },
  };
}

/** Whether the stock row still holds what the person agreed to delete. */
async function readBeforeRepeat(inventoryId: string, quantity: number): Promise<'same' | 'changed' | 'unread'> {
  try {
    const { data, error } = await supabase.from('inventory').select('quantity_available').eq('id', inventoryId)
      .abortSignal(AbortSignal.timeout(READ_LIMIT_MS)).maybeSingle();
    if (error) return 'unread';
    // No row: the earlier try may have deleted it, and its receipt says so.
    return !data || Number(data.quantity_available) === quantity ? 'same' : 'changed';
  } catch {
    return 'unread';
  }
}

/** Whether `work` finished in time. It may still finish later. */
const inTime = (work: Promise<void>) => Promise.race([
  work.then(() => true),
  new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), READ_LIMIT_MS); }),
]);

type LineCallbacks = {
  /** The line is finished and goes away. */
  onEnd: (lineId: string) => void;
  /** Resolves once the newest stock list is on the page. */
  reloadStock: () => Promise<void>;
};

function StockActionLine({ action, userId, onEnd, reloadStock, keepFocus }: LineCallbacks & {
  action: StockAction; userId: string;
  /** The pressed button goes away, so keyboard focus moves to the list of lines. */
  keepFocus: () => void;
}) {
  const { toast } = useToast();
  const words = WORDS[action.kind];
  const { phase, run, retry } = useSafeSave(words.operation, userId, `${action.recordId}:${action.lineId}`, {
    idField: words.idField, creates: false,
  });
  const [reading, setReading] = useState(false);
  const readingRef = useRef(false);
  const shownRef = useRef(false);

  const settle = (outcome: SafeSaveOutcome) => {
    if (outcome.status === 'stopped' || outcome.status === 'ask_first') return;
    // Every other outcome sends the person to the lists or changes them, so they are read again.
    announceStockChanged(outcome.status === 'saved' || outcome.status === 'saved_after_leaving');
    const report = (error: unknown) => {
      if (action.kind === 'delete') {
        Sentry.captureException(error, { tags: { source: 'critical_action', action: words.operation } });
      }
    };
    if (outcome.status === 'unknown') {
      // The line may be scrolled out of sight.
      toast('warning', `${words.unclear}: ${action.label}. See the top of the page.`);
      report(new Error('No reply to the delete, and the lookup could not settle it'));
      return;
    }
    if (outcome.status === 'saved' || outcome.status === 'saved_after_leaving') {
      const done = isAlreadyReleased(outcome.data) ? 'That hold was already released' : words.done;
      toast('success', `${done}: ${action.label}`);
    } else {
      const late = outcome.status === 'refused_after_leaving';
      const reason = refusalText({ status: 'refused', error: outcome.error, unsure: outcome.unsure }, action.label);
      const earlier = outcome.unsure ? ` An earlier try may have gone through, so check ${words.whereToCheck}.` : '';
      toast('error', `${words.refused} (${action.label}). ${reason}${earlier}`, { sticky: late || outcome.unsure });
      report(outcome.error);
    }
    onEnd(action.lineId);
  };

  const start = async () => settle(await run(buildRequest(action, userId)));
  const startRef = useRef(start);
  // Sends once, when the line appears. (In development React mounts twice; the hook stops the first send.)
  useEffect(() => {
    shownRef.current = true;
    void startRef.current();
    return () => { shownRef.current = false; };
  }, []);

  const tryAgain = async () => {
    if (readingRef.current) return;
    keepFocus();
    if (action.kind === 'delete') {
      readingRef.current = true;
      setReading(true);
      const found = await readBeforeRepeat(action.recordId, action.quantity);
      if (!shownRef.current) return;
      const showButtons = () => { readingRef.current = false; setReading(false); };
      if (found === 'unread') {
        showButtons();
        toast('error', `The stock for ${action.label} could not be checked, so nothing was sent. Try again in a moment.`);
        return;
      }
      if (found === 'changed') {
        toast('error', `${action.label}: the quantity has changed since you confirmed the delete, so it was not sent again. Check the inventory list before you delete it.`, { sticky: true });
        // The item cannot be deleted again while its line is here, so the next delete starts from the new quantity.
        const reloaded = await inTime(reloadStock());
        if (!shownRef.current) return;
        if (reloaded) onEnd(action.lineId);
        else showButtons();
        return;
      }
      showButtons();
    }
    settle(await retry());
  };

  const dismiss = () => {
    keepFocus();
    announceStockChanged(false);
    onEnd(action.lineId);
  };

  const unclear = phase === 'unknown' && !reading;
  const checking = reading ? 'Checking the stock first' : phase === 'checking' ? 'No reply yet. Checking whether it went through' : words.sending;
  return (
    <li
      data-testid="stock-action-line"
      className={`flex flex-col gap-3 rounded-lg border p-3 text-sm sm:flex-row sm:items-center sm:justify-between ${
        unclear ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-gray-200 bg-gray-50 text-nav-dark'
      }`}
    >
      <p>
        <span className="font-semibold">{unclear ? words.unclear : checking}:</span> {action.label}
        {unclear && <span className="block">Try again is safe: it sends the same request. Or check {words.whereToCheck}.</span>}
      </p>
      {unclear && (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" onClick={tryAgain} aria-label={`Try again: ${action.label}`}>Try again</Button>
          <Button size="sm" variant="secondary" onClick={dismiss} aria-label={`Dismiss: ${action.label}`}>Dismiss</Button>
        </div>
      )}
    </li>
  );
}

export default function StockActionLines({ actions, userId, onEnd, reloadStock }: LineCallbacks & {
  actions: StockAction[]; userId: string;
}) {
  const areaRef = useRef<HTMLDivElement>(null);
  const keepFocus = () => areaRef.current?.focus();
  return (
    // Always on the page, so a screen reader announces a line that appears or changes inside it.
    <div role="status" ref={areaRef} tabIndex={-1}>
      {actions.length > 0 && (
        <ul aria-label="Stock changes in progress" className="mb-4 space-y-2">
          {actions.map((action) => <StockActionLine key={action.lineId} action={action} userId={userId} onEnd={onEnd} reloadStock={reloadStock} keepFocus={keepFocus} />)}
        </ul>
      )}
    </div>
  );
}
