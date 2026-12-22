import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LeaveOutcome } from '../components/purchase-orders/NewPurchaseOrderLeaveDialog';
import { useUnsavedChanges } from './useUnsavedChanges';

/**
 * New PO's leave warning. A sent save warns too, even with nothing left unsaved, because its result is
 * still unknown. A save that finishes under an open warning waits for the staff member's choice (#3900).
 */
export function usePurchaseOrderLeavePrompt(shouldWarn: boolean) {
  const navigate = useNavigate();
  // Lets the navigate() right after a successful save past the prompt (see useUnsavedChanges).
  const skipPromptRef = useRef(false);
  // Read when a save finishes. Holding a click and the choices below set it at once, so a reply that
  // lands before the next render sees them.
  const promptRef = useRef<string>('unblocked');
  const markBlocked = useCallback(() => { promptRef.current = 'blocked'; }, []);
  const blocker = useUnsavedChanges(shouldWarn, skipPromptRef, markBlocked);
  const [outcome, setOutcome] = useState<LeaveOutcome | null>(null);
  useLayoutEffect(() => { promptRef.current = blocker.state; }, [blocker.state]);

  const openOrder = (poId: string) => {
    skipPromptRef.current = true;
    navigate(`/purchase-orders/${poId}`, { replace: true });
  };
  /**
   * The banner's "Check order" link goes where the warning would send staff, so it asks only about unsaved
   * edits. The skip covers this one navigation, even if it never starts.
   */
  const followCheckLink = (event: MouseEvent<HTMLAnchorElement>, hasEdits: boolean) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return; // the browser opens it elsewhere
    event.preventDefault();
    skipPromptRef.current = !hasEdits;
    navigate(event.currentTarget.pathname);
    skipPromptRef.current = false;
  };
  /** Shows how a save ended if the warning is open. Returns what it now shows. */
  const report = (next: LeaveOutcome): LeaveOutcome | null => {
    if (promptRef.current === 'blocked') {
      setOutcome(next);
      return next;
    }
    // Never redirect someone who has already chosen to leave.
    if (next.kind === 'saved' && next.openOrder && promptRef.current === 'unblocked') openOrder(next.id);
    return null;
  };
  const stay = () => {
    promptRef.current = 'unblocked';
    setOutcome(null);
    blocker.reset?.();
    if (outcome?.kind === 'saved' && outcome.openOrder) openOrder(outcome.id);
  };
  const leave = () => {
    promptRef.current = 'proceeding';
    setOutcome(null);
    blocker.proceed?.();
  };
  const clear = useCallback(() => {
    skipPromptRef.current = false;
    setOutcome(null);
  }, []);

  return { open: blocker.state === 'blocked', outcome, setOutcome, report, followCheckLink, stay, leave, clear };
}
