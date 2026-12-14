import { useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useToast } from '../components/ui/Toast';
import { supabase } from '../lib/db';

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

  const isCurrent = () => current.current === location && owner.current === userId;
  const showRecoveryIfOwned = () => {
    if (current.current && owner.current === userId) {
      toast('warning', 'A purchase order update may have completed. Check the order list before retrying.');
    }
  };
  const notify: typeof toast = (variant, message) => {
    if (!userId) return;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (error) {
        showRecoveryIfOwned();
        return;
      }
      if (data.session?.user.id === userId) toast(variant, message);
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
