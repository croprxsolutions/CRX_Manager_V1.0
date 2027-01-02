import { supabase } from '../../lib/db';

/**
 * Watches one request for a sign-out. Its messages name customers' invoices, so on a shared computer none may appear once
 * the person who started it has signed out or someone else has signed in. Call stop() when the request ends.
 */
export function watchSignOut(actorId: string) {
  let gone = false;
  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
    if (event !== 'INITIAL_SESSION' && session?.user.id !== actorId) gone = true;
  });
  return { signedOut: () => gone, stop: () => subscription.unsubscribe() };
}
