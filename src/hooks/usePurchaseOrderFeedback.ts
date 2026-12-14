import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useToast } from '../components/ui/Toast';
import { supabase } from '../lib/db';

const pendingRecoveryUsers = new Set<string>();
const recoveryListeners = new Set<() => void>();
const checkingRecoveryUsers = new Set<string>();
const RECOVERY_MESSAGE = 'A purchase order update may have completed. Check the order list before retrying.';
const withoutOrderNumbers = (message: string) => message.replace(/\bPO-[A-Z0-9-]+\b/gi, 'purchase order');

// A late PO reply still belongs to its sender, even after another page opens.
export function usePurchaseOrderFeedback(userId: string | undefined) {
  const { toast } = useToast();
  const location = useLocation();
  const current = useRef<typeof location | null>(null);
  const owner = useRef(userId);
  useLayoutEffect(() => {
    owner.current = userId;
    current.current = location;
    return () => { current.current = null; };
  }, [location, userId]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    const checkRecovery = () => {
      if (!pendingRecoveryUsers.has(userId) || checkingRecoveryUsers.has(userId)) return;
      checkingRecoveryUsers.add(userId);
      void supabase.auth.getSession().then(({ data, error }) => {
        if (active && !error && data.session?.user.id === userId && pendingRecoveryUsers.delete(userId)) {
          toast('warning', RECOVERY_MESSAGE);
        }
      }).catch(() => undefined).finally(() => { checkingRecoveryUsers.delete(userId); });
    };
    recoveryListeners.add(checkRecovery);
    const { data: { subscription } } = supabase.auth.onAuthStateChange(checkRecovery);
    checkRecovery();
    return () => {
      active = false;
      recoveryListeners.delete(checkRecovery);
      subscription.unsubscribe();
    };
  }, [toast, userId]);

  const isCurrent = () => current.current === location && owner.current === userId;
  const showRecoveryIfOwned = () => {
    if (!userId || owner.current !== userId) return;
    if (current.current) {
      toast('warning', RECOVERY_MESSAGE);
      return;
    }
    pendingRecoveryUsers.add(userId);
    for (const listener of recoveryListeners) listener();
  };
  const notify: typeof toast = (variant, message) => {
    if (!userId) return;
    const senderLocation = location;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (error) {
        showRecoveryIfOwned();
        return;
      }
      if (data.session?.user.id === userId) {
        const stayedOnSender = !!senderLocation && current.current === senderLocation && owner.current === userId;
        toast(variant, stayedOnSender || variant === 'success' ? withoutOrderNumbers(message) : RECOVERY_MESSAGE);
      }
    }).catch(showRecoveryIfOwned);
  };
  const isCurrentAtLocation = (pathname: string, search: string) =>
    current.current?.pathname === pathname
    && current.current.search === search
    && owner.current === userId;
  const isCurrentAtPath = (pathname: string) =>
    current.current?.pathname === pathname
    && owner.current === userId;

  return { isCurrent, isCurrentAtLocation, isCurrentAtPath, notify };
}
