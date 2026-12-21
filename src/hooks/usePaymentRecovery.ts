import { useEffect, useRef, useState } from 'react';

interface PaymentHint {
  customerId: string;
  cents: number;
  paymentDate: string;
  override: boolean;
}

export type PendingPayment = PaymentHint & { id: string; started: number };
const unavailable = 'Cannot protect this payment on this browser. Check site storage, update your browser and reload. If this continues, contact the office.';
const busy = 'Another Payments tab is handling this check. Return to it or close it after checking the result, then reload.';
const changed = 'The pending payment changed. Reload Payments and check with the office before continuing.';

function read(key: string): PendingPayment | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const item = JSON.parse(raw);
  if (!item || typeof item.id !== 'string' || typeof item.customerId !== 'string'
    || !Number.isSafeInteger(item.cents) || item.cents <= 0 || typeof item.paymentDate !== 'string'
    || !Number.isSafeInteger(item.started) || typeof item.override !== 'boolean') throw new Error(unavailable);
  return item;
}

// Keep the lock across an uncertain reply so only this mounted form can retry its original key.
function claim(key: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks.request(key, { ifAvailable: true }, lock => {
      if (!lock) return resolve(null);
      return new Promise<void>(release => resolve(release));
    }).catch(reject);
  });
}

export function usePaymentRecovery(actor: string) {
  const key = `crx:pending-payment:${actor}`;
  const [pending, setPending] = useState(() => {
    try { return read(key); } catch { return null; }
  });
  const [message, setMessage] = useState('');
  const owner = useRef<{ item: PendingPayment; release: () => void } | null>(null);
  const sending = useRef(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (!sending.current) owner.current?.release();
    };
  }, []);

  function prepareRetry(held: { item: PendingPayment }, hint: PaymentHint) {
    const { item } = held;
    // Leave an hour of margin before the database may expire a 24-hour receipt.
    const age = Date.now() - item.started;
    if (read(key)?.id !== item.id || hint.customerId !== item.customerId || hint.cents !== item.cents
      || age < 0 || age >= 23 * 60 * 60 * 1000) {
      setMessage('Finish checking the earlier payment first. Reload Payments and check with the office.');
      return false;
    }
    if (hint.override) {
      const updated = { ...item, override: true, paymentDate: hint.paymentDate };
      localStorage.setItem(key, JSON.stringify(updated));
      held.item = updated;
    }
    return true;
  }

  async function begin(hint: PaymentHint, current: () => boolean) {
    if (reloadRequired) return false;
    if (sending.current) return 'busy';
    sending.current = true;
    let release;
    let started = false;
    try {
      if (owner.current) {
        if (!prepareRetry(owner.current, hint)) return false;
      } else {
        release = await claim(key);
        if (!mounted.current || !current()) return false;
        if (!release) {
          // Never send this filled-in copy after the other tab resolves its payment.
          setReloadRequired(true);
          setMessage(busy);
          return false;
        }
        const existing = read(key);
        if (existing) {
          setPending(existing);
          return false;
        }
        const item = { ...hint, id: crypto.randomUUID(), started: Date.now() };
        localStorage.setItem(key, JSON.stringify(item));
        if (read(key)?.id !== item.id) throw new Error(unavailable);
        owner.current = { item, release };
      }
      started = true;
      setMessage('');
      return true;
    } catch {
      setMessage(unavailable);
      return false;
    } finally {
      if (!started) {
        sending.current = false;
        if (!owner.current) release?.();
      }
    }
  }

  function finish(uncertain: boolean) {
    sending.current = false;
    const held = owner.current;
    if (!held || (uncertain && mounted.current)) return;
    try {
      if (!uncertain && read(key)?.id === held.item.id) localStorage.removeItem(key);
    } catch {
      setMessage(unavailable);
    } finally {
      held.release();
      owner.current = null;
    }
  }

  async function acknowledge() {
    if (!pending) return false;
    let release;
    try {
      release = await claim(key);
      if (!mounted.current) return false;
      if (!release) { setMessage(busy); return false; }
      if (read(key)?.id !== pending.id) { setMessage(changed); return false; }
      localStorage.removeItem(key);
      return true;
    } catch {
      setMessage(unavailable);
      return false;
    } finally {
      release?.();
    }
  }

  return { pending, message, reloadRequired, begin, finish, acknowledge };
}
