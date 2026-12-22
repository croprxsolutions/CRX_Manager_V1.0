import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ShieldOff } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { supabase, assertRpcResult } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import EmptyState, { LoadFailedState } from '../ui/EmptyState';

type Access = 'checking' | 'allowed' | 'denied' | 'failed';

/**
 * Office opens Supplier POs only while the server's own Page Access check allows it (#3608). Without the
 * database half (#3878), or once an admin switches the page off, Office's PO reads return no rows rather
 * than an error, and the list would claim nothing is on order. Other roles pass straight through.
 */
export default function OfficePurchaseOrderGate({ children }: { children: ReactNode }) {
  const { role, profile } = useAuth();
  const isOffice = role === 'office';
  const [access, setAccess] = useState<Access>('checking');

  const check = useCallback(async () => {
    setAccess('checking');
    try {
      const { data, error } = await supabase.rpc('caller_page_allowed', { p_page: 'purchase-orders' });
      if (error) throw error;
      // Only an explicit true opens the page.
      setAccess(assertRpcResult<boolean>(data, 'caller_page_allowed') === true ? 'allowed' : 'denied');
    } catch (err) {
      Sentry.captureException(toSentryError(err), { tags: { source: 'fetch', action: 'check_office_po_access' } });
      setAccess('failed');
    }
  }, []);

  useEffect(() => {
    if (isOffice) void check();
  }, [isOffice, profile?.id, check]);

  if (!isOffice || access === 'allowed') return <>{children}</>;
  if (access === 'checking') return <div className="h-32 bg-gray-100 rounded-xl animate-pulse" aria-busy="true" />;
  if (access === 'failed') return <LoadFailedState title="Purchase Orders could not be opened" onRetry={() => void check()} />;
  return (
    <EmptyState
      icon={<ShieldOff className="w-6 h-6" strokeWidth={1.75} />}
      title="Purchase Orders is not turned on for your account"
      description="Ask an admin to switch on Purchase Orders for you in Settings, Page Access."
    />
  );
}
