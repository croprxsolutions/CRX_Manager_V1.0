// What FieldJobWriteDialog remembers: outside the dialog, so a typed reason outlives a refusal that closes it.
import { useState } from 'react';
import type { Refusal } from './useFieldJobBilling';

/** What the panel gives a dialog: a refusal it was told, a way to drop it, and a way to read the job again. */
export interface DialogHost { refusal: Refusal | null; forget: () => void; recheck: () => Promise<void> }

/** `shown` is the version of the job or the set the confirmation speaks for. `known` is a reason given before: it fills the box until something is typed. */
export function useWriteDialog(action: string, shown: string, { refusal, forget, recheck }: DialogHost, known = '') {
  const [openFor, setOpenFor] = useState<string | null>(null);
  // A reason belongs to the version it was typed for. Mounted again after a reload, it comes back with the refusal.
  const [typed, setTyped] = useState(refusal?.action === action && refusal.typed !== null ? { of: refusal.of, text: refusal.typed } : null);
  const [tried, setTried] = useState(false);
  /** A request whose answer never came, exactly as it was sent. Until an answer or a read says what became of it, it is all that can be sent. */
  const [lost, setLost] = useState<(() => Promise<unknown>) | null>(null);
  /** The next time starts fresh. */
  const finish = () => { setOpenFor(null); setTyped(null); setTried(false); setLost(null); };
  return {
    open: openFor === shown, reason: typed?.of === shown ? typed.text : known, setReason: (text: string) => setTyped({ of: shown, text }),
    tried, setTried, lost, keepLost: (request: () => Promise<unknown>) => setLost(() => request), finish,
    start: () => { setTried(false); setLost(null); setOpenFor(shown); },
    /** Refused: what was typed stays for the next time. */
    dismiss: () => { setOpenFor(null); setLost(null); },
    /** Cancel forgets what was typed: the next confirmation may be for another bill. */
    cancel: () => {
      finish();
      forget();
      // It may have gone through after all: only the job as it is now says so.
      if (lost) void recheck();
    },
  };
}
