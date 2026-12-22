import { useCallback, useEffect, useRef, useState } from 'react';

interface PaymentHint {
  customerId: string;
  cents: number;
  paymentDate: string;
  override: boolean;
  /** Set when it was recorded on an invoice's own page. Payments and older warnings have none. */
  invoiceId?: string;
}

export type PendingPayment = PaymentHint & { id: string; started: number; sentAt: number; saved: boolean; earlierDays?: string[] };
interface HeldPayment { item: PendingPayment; startTick: number; release: () => void }
const unavailable = 'Cannot protect this payment on this browser. Check site storage, update your browser and reload. If this continues, contact the office.';
const busy = 'An earlier payment is still being sent, or another tab is handling it. Wait for it to finish, or check it in the other tab and close that tab, then reload this page.';
const damaged = 'The earlier-payment warning saved on this browser cannot be read. That payment may already be saved. Contact the office before entering any payment here.';
const changed = 'The pending payment changed. Reload this page and check with the office before continuing.';
const settledElsewhere = 'A payment was handled in another tab after this page opened. It may or may not have been saved. Reload this page to open a fresh form.';
const emptyVersion = '00000000-0000-0000-0000-000000000000';

const isDay = (day: unknown) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
  && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;

function read(key: string): PendingPayment | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  let item;
  try { item = JSON.parse(raw); } catch { throw new Error(damaged); }
  if (!item || typeof item.id !== 'string' || typeof item.customerId !== 'string'
    || !Number.isSafeInteger(item.cents) || item.cents <= 0 || !isDay(item.paymentDate)
    || (item.earlierDays !== undefined && (!Array.isArray(item.earlierDays) || !item.earlierDays.every(isDay)))
    || (item.invoiceId !== undefined && (typeof item.invoiceId !== 'string' || !item.invoiceId))
    || typeof item.saved !== 'boolean' || !Number.isSafeInteger(item.sentAt) || !Number.isSafeInteger(item.started) || typeof item.override !== 'boolean') throw new Error(damaged);
  return item;
}

const storageProblem = (err: unknown) => (err instanceof Error && err.message === damaged ? damaged : unavailable);

// Keep the lock across an uncertain reply so only this mounted form can retry its original key.
function claim(key: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks.request(key, { ifAvailable: true }, lock => {
      if (!lock) return resolve(null);
      return new Promise<void>(release => resolve(release));
    }).catch(reject);
  });
}

/** What a page finds when it opens. An unreadable version is undefined, and then nothing can be sent. */
function openWarning(key: string, resolvedKey: string) {
  const tick = performance.now();
  let version: string | undefined;
  try { version = localStorage.getItem(resolvedKey) ?? emptyVersion; } catch { /* begin() refuses to send. */ }
  try {
    return { item: read(key), message: '', tick, version };
  } catch (err) {
    return { item: null, message: storageProblem(err), tick, version };
  }
}

/** Under the lock: write the warning for a new payment, unless one is already waiting or this form is out of date. */
function reserve(key: string, resolvedKey: string, seenVersion: string | undefined, hint: PaymentHint) {
  const existing = read(key);
  if (existing) return { existing };
  const version = localStorage.getItem(resolvedKey);
  if (seenVersion === undefined) throw new Error(unavailable);
  if (seenVersion !== (version ?? emptyVersion)) return { stale: true };
  // Reserve the resolution slot before sending so it can be overwritten even at quota.
  if (version === null) localStorage.setItem(resolvedKey, emptyVersion);
  const startedAt = Date.now();
  const item: PendingPayment = { ...hint, id: crypto.randomUUID(), started: startedAt, sentAt: startedAt, saved: false };
  localStorage.setItem(key, JSON.stringify(item));
  if (read(key)?.id !== item.id) throw new Error(unavailable);
  return { item };
}

/** The warning for one more send of the held payment, or null if this is not that payment or its receipt may be gone. */
function retried({ item, startTick }: HeldPayment, hint: PaymentHint, stored: PendingPayment | null): PendingPayment | null {
  // Leave an hour of margin before the database may expire a 24-hour receipt.
  const age = Date.now() - item.started;
  const elapsed = performance.now() - startTick;
  if (item.saved || stored?.id !== item.id || hint.customerId !== item.customerId || hint.cents !== item.cents
    || hint.invoiceId !== item.invoiceId || age < 0 || elapsed < 0 || Math.max(age, elapsed) >= 23 * 60 * 60 * 1000) return null;
  const updated = { ...item, sentAt: Date.now(), override: item.override || hint.override, paymentDate: hint.paymentDate };
  if (hint.paymentDate !== item.paymentDate) {
    updated.earlierDays = [...new Set([...(item.earlierDays ?? []), item.paymentDate])];
  }
  return updated;
}

/** onResolved: the payment the notice warns about was settled by its own reply, so a blank form may open. */
export function usePaymentRecovery(actor: string, onResolved: () => void) {
  const key = `crx:pending-payment:${actor}`;
  // One opaque value survives resolution so an older form cannot submit a stale copy.
  const resolvedKey = key + ':resolved';
  const [opened] = useState(() => openWarning(key, resolvedKey));
  const lastResolved = useRef(opened.version);
  const [pending, setPending] = useState(opened.item);
  const [message, setMessage] = useState(opened.message);
  // When this page first saw the pending payment: it was sent before then, whatever the wall clock says now.
  const seenTick = useRef(opened.tick);
  const owner = useRef<HeldPayment | null>(null);
  const sending = useRef(false);
  // The mounted page moved to another invoice during a send, so its outcome can no longer be retried here.
  const left = useRef(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!sending.current) owner.current?.release();
    };
  }, []);

  // The stored warning can move on without this notice: its reply may land after the clerk left and came back.
  // A different payment's warning is never adopted here.
  function follow(shown: PendingPayment): 'same' | 'resolved' | 'updated' | 'changed' {
    const current = read(key);
    if (!current && localStorage.getItem(resolvedKey) === shown.id) {
      lastResolved.current = shown.id;
      setPending(null);
      setMessage('');
      return 'resolved';
    }
    if (current?.id !== shown.id) return 'changed';
    if (JSON.stringify(current) === JSON.stringify(shown)) return 'same';
    if (!current.saved) seenTick.current = performance.now();
    setPending(current);
    setMessage('');
    return 'updated';
  }

  // Sent by finish() in this tab. Storage events reach only other tabs, where Continue checks the warning itself.
  useEffect(() => {
    if (!pending) return;
    const settled = () => {
      try { if (follow(pending) === 'resolved') onResolved(); } catch { /* Continue reports unreadable storage. */ }
    };
    window.addEventListener(key, settled);
    return () => window.removeEventListener(key, settled);
  });

  /** Before a blank form opens on a page that stays mounted: 'changed' means another tab settled a payment since this
   *  page last looked, so what it shows may be out of date and must be read again first. */
  function refresh(): 'ready' | 'changed' {
    if (owner.current || sending.current) return 'ready';
    try {
      const item = read(key);
      const version = localStorage.getItem(resolvedKey) ?? emptyVersion;
      const moved = lastResolved.current !== version;
      if (JSON.stringify(item) !== JSON.stringify(pending)) {
        seenTick.current = performance.now();
        setPending(item);
      }
      lastResolved.current = version;
      setReloadRequired(false);
      setMessage('');
      return moved && !item ? 'changed' : 'ready';
    } catch (err) {
      setMessage(storageProblem(err));
      return 'ready';
    }
  }

  // The attempt becomes a warning to check: its lock is released and only a new payment can follow.
  const release = useCallback((held: HeldPayment) => {
    held.release();
    owner.current = null;
    left.current = false;
    seenTick.current = performance.now();
    setPending(held.item);
    setMessage('');
  }, []);

  /** The page moved to another invoice without unmounting. A send in progress keeps its lock until its reply. */
  const leave = useCallback(() => {
    if (sending.current) left.current = true;
    else if (owner.current) release(owner.current);
  }, [release]);

  function prepareRetry(held: HeldPayment, hint: PaymentHint) {
    const updated = retried(held, hint, read(key));
    if (!updated) {
      setMessage('Finish checking the earlier payment first. Reload this page and check with the office.');
      return false;
    }
    localStorage.setItem(key, JSON.stringify(updated));
    held.item = updated;
    return true;
  }

  // Never send this filled-in copy after another tab resolves its payment.
  function refuseForm(why: string) {
    setReloadRequired(true);
    setMessage(why);
    return false;
  }

  async function begin(hint: PaymentHint, current: () => boolean) {
    if (reloadRequired) return false;
    if (sending.current) return 'busy';
    sending.current = true;
    let unlock;
    let started = false;
    try {
      if (owner.current) {
        if (!prepareRetry(owner.current, hint)) return false;
      } else {
        unlock = await claim(key);
        if (!mounted.current || !current()) return false;
        if (!unlock) return refuseForm(busy);
        const { existing, item } = reserve(key, resolvedKey, lastResolved.current, hint);
        if (existing) {
          seenTick.current = performance.now();
          setPending(existing);
          return false;
        }
        if (!item) return refuseForm(settledElsewhere);
        owner.current = { item, release: unlock, startTick: performance.now() };
      }
      started = true;
      setMessage('');
      return true;
    } catch (err) {
      setMessage(storageProblem(err));
      return false;
    } finally {
      if (!started) {
        sending.current = false;
        if (!owner.current) { left.current = false; unlock?.(); }
        else if (left.current) release(owner.current);
      }
    }
  }

  function retire(item: PendingPayment) {
    localStorage.setItem(resolvedKey, item.id);
    lastResolved.current = item.id;
    localStorage.removeItem(key);
  }

  function confirmReceipt() {
    const held = owner.current;
    if (!held) return;
    held.item = { ...held.item, saved: true };
    try {
      if (read(key)?.id !== held.item.id) throw new Error(changed);
      localStorage.setItem(key, JSON.stringify(held.item));
    } catch {
      setMessage('Payment saved. Keep this receipt and contact the office if the warning returns.');
    }
  }

  function continueReceipt() {
    const held = owner.current;
    if (!held?.item.saved) return false;
    try {
      if (read(key)?.id !== held.item.id) { setMessage(changed); return false; }
      retire(held.item);
      held.release();
      owner.current = null;
      setMessage('');
      return true;
    } catch {
      setMessage(unavailable);
      return false;
    }
  }

  function finish(uncertain: boolean) {
    sending.current = false;
    const held = owner.current;
    if (!held) { left.current = false; return; }
    if (left.current && mounted.current && (uncertain || held.item.saved)) { release(held); return; }
    if ((uncertain || held.item.saved) && mounted.current) return;
    try {
      if (!uncertain && !held.item.saved && read(key)?.id === held.item.id) retire(held.item);
    } catch {
      setMessage(unavailable);
    } finally {
      held.release();
      owner.current = null;
      left.current = false;
      if (!mounted.current) window.dispatchEvent(new Event(key));
    }
  }

  async function acknowledge() {
    if (!pending) return false;
    let unlock;
    try {
      unlock = await claim(key);
      if (!mounted.current) return false;
      if (!unlock) { setMessage(busy); return false; }
      const state = follow(pending);
      if (state === 'changed') setMessage(changed);
      if (state !== 'same') return state === 'resolved';
      // Timed on this page, not by the wall clock: a clock change can neither shorten the wait nor leave it stuck.
      // The send came before this page saw it, so the real wait is at least this long.
      if (!pending.saved && performance.now() - seenTick.current < 15_000) {
        setMessage('The payment may still be processing. Wait 15 seconds, then check again before continuing.');
        return false;
      }
      retire(pending);
      setPending(null);
      setMessage('');
      return true;
    } catch {
      setMessage(unavailable);
      return false;
    } finally {
      unlock?.();
    }
  }

  return { pending, message, reloadRequired, refresh, leave, begin, finish, confirmReceipt, continueReceipt, acknowledge };
}
