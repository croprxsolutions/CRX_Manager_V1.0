/**
 * T1.3 order deposits: a take, move or release on an order that got no answer, held above its dialogs (by the page's
 * read of the order's payments, useOrderDepositSummary, for the visit) so that no dialog can enter a second one while
 * the first is undecided. One per order: a pending save blocks a new take, move or release alike until the database
 * answers it. It does not outlive the page: after a reload the database's repeat warning stops the same amount twice.
 */
import type { OrderDepositSummary } from '../types';

/** What a save answered: the toast that says it, the order's payments as the database returned them, and for a release what it released. */
export type Saved = { toast: string; summary: OrderDepositSummary; released?: number };

/** A save on this order that got no answer. Its request is frozen: `send` resends exactly it, under its key. */
export interface PendingSave {
  /** "move of $300.00", for "Your last move of $300.00 got no answer." */
  what: string;
  noun: 'payment' | 'move' | 'release';
  /** When it was first sent (ms). The server keeps a saved answer for RECEIPT_LIFETIME_MS; past that a resend could save twice. */
  sentAt: number;
  /** What the last try's failure said. */
  failure: string;
  send: () => Promise<Saved>;
  /** The words for a refusal. */
  fail: (err: unknown) => string;
  /** Retires its key, once it is past the server's receipt window and was checked by hand. */
  forget: () => void;
}

export interface PendingSlot { pending: PendingSave | null; hold: (save: PendingSave) => void; clear: () => void }
