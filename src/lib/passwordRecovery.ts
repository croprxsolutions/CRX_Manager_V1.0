import type { Session, SupabaseClient } from '@supabase/supabase-js';

type RecoveryAuth = Pick<SupabaseClient['auth'], 'getSession' | 'onAuthStateChange'>;

export function capturePasswordRecovery(auth: RecoveryAuth, linkToken: string | null) {
  // undefined means the SDK is still processing the link. null is terminal for this visit.
  let session: Session | null | undefined = linkToken ? undefined : null;
  const listeners = new Set<() => void>();
  const publish = (value: Session | null) => {
    session = value;
    listeners.forEach((listener) => listener());
  };
  let subscription: { unsubscribe: () => void } | undefined;
  const clear = () => {
    subscription?.unsubscribe();
    if (session !== null) publish(null);
  };

  if (linkToken) {
    // Supabase also broadcasts auth events from other tabs. Only the credential from
    // this document's link can open this form.
    subscription = auth.onAuthStateChange((event, next) => {
      if (event === 'PASSWORD_RECOVERY' && session === undefined && next?.access_token === linkToken) {
        publish(next);
      } else if (event === 'SIGNED_OUT' || (session && next?.user.id !== session.user.id)) {
        clear();
      }
    }).data.subscription;

    // The SDK handles URL auth during initialization and publishes recovery on its
    // next task. A stored session after a failed exchange does not open the form.
    void auth.getSession().then(() => {
      setTimeout(() => { if (session === undefined) clear(); }, 0);
    }, clear);
  }

  return {
    clear,
    getSnapshot: () => session,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
