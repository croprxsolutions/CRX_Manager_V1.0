import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Sentry } from '../lib/sentry';
import { supabase } from '../lib/db';
import { endRecoveryAttempt } from '../lib/passwordRecovery';
import { setUserContext, clearUserContext } from '../lib/metrics';
import { dropAllSnapshots } from '../lib/todaySnapshot';
import { syncPendingMarkerSession } from '../lib/fieldMarkerPending';
import type { Profile, UserRole } from '../types';
import type { Session } from '@supabase/supabase-js';

interface AuthContextValue {
  session: Session | null;
  profile: Profile | null;
  role: UserRole | null;
  deniedPages: string[];
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  /** Re-reads the profile; resolves false when the read failed and the screen is unchanged. */
  reloadProfile: () => Promise<boolean>;
  /** Current even when called from a screen that has closed: false from the moment that user signs out here. */
  isSignedInAs: (userId: string) => boolean;
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  profile: null,
  role: null,
  deniedPages: [],
  loading: true,
  signIn: async () => ({ error: null }),
  signOut: async () => {},
  reloadProfile: async () => false,
  isSignedInAs: () => false,
});

async function signOutFromSupabase() {
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  } catch {
    try {
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
    } catch (error) {
      // The SDK can report a storage cleanup error or an unconfirmed server revocation.
      Sentry.captureException(error, { tags: { action: 'sign_out_local_fallback' } });
    }
  }
}

function profilesMatch(left: Profile | null, right: Profile | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.id === right.id &&
    left.email === right.email &&
    left.full_name === right.full_name &&
    left.role === right.role &&
    left.phone === right.phone &&
    left.is_active === right.is_active &&
    left.applicator_license_number === right.applicator_license_number &&
    left.faa_certificate_number === right.faa_certificate_number &&
    left.created_at === right.created_at &&
    left.updated_at === right.updated_at &&
    left.denied_pages.length === right.denied_pages.length &&
    left.denied_pages.every((page, index) => page === right.denied_pages[index])
  );
}

/** Reads one profile with retries; returns undefined when every attempt failed.
 *  Reports once, after the last attempt, and only when asked: a failed focus-time
 *  re-check keeps the profile, so a phone waking on weak signal is not an error (Sentry 23). */
async function readProfile(userId: string, retries: number, report: boolean): Promise<Profile | null | undefined> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .abortSignal(AbortSignal.timeout(8000))
      .maybeSingle()
      .then((result) => result, (thrown: unknown) => ({ data: null, error: { message: String(thrown) } }));
    if (!error) return (data as Profile | null) ?? null;
    if (attempt === retries) {
      if (report) Sentry.captureException(new Error(error.message), { extra: { context: `Profile fetch failed after ${attempt + 1} attempts` } });
    } else {
      // Wait 1s before retry (doubles each attempt)
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  return undefined;
}

/** How often an open, visible, online tab quietly re-reads its own profile so a changed
 *  Page Access list or a deactivation takes effect without a click. Three minutes keeps the
 *  stale window short while costing one single-row read per open visible tab (about 20 an
 *  hour); hidden tabs and offline phones skip the tick and catch up on focus. */
const PROFILE_RECHECK_MS = 3 * 60 * 1000;

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const activeUserIdRef = useRef<string | null>(null);
  const signedOutLocallyRef = useRef(false);
  const signOutInFlightRef = useRef<Promise<void> | null>(null);
  const profileSequenceRef = useRef(0);
  const lastAppliedSequenceRef = useRef(0);
  const loaderSequenceRef = useRef<number | null>(null);
  const fullReadsRef = useRef(0);
  const silentReadsRef = useRef(0);

  const fetchProfile = async (userId: string, retries = 2, preserveExisting = false, ownsLoader = false, report = true): Promise<boolean> => {
    const sequence = ++profileSequenceRef.current;
    if (!preserveExisting) fullReadsRef.current++;
    else silentReadsRef.current++;
    if (ownsLoader) loaderSequenceRef.current = sequence;
    try {
      const nextProfile = await readProfile(userId, retries, report);
      const isCurrentUser = !signedOutLocallyRef.current && activeUserIdRef.current === userId;
      if (nextProfile !== undefined) {
        // Ignore a response that finished after sign-out, a different user took
        // over the session, or a newer read already applied.
        if (sequence <= lastAppliedSequenceRef.current || !isCurrentUser) return false;
        lastAppliedSequenceRef.current = sequence;
        setProfile((currentProfile) =>
          profilesMatch(currentProfile, nextProfile) ? currentProfile : nextProfile,
        );
        if (nextProfile) setUserContext(nextProfile.id, nextProfile.role ?? 'unknown');
        return nextProfile !== null;
      }
      // A failed full read fails closed, so no older read may bring access back. A failed
      // silent refresh changes nothing, so an older successful read may still apply.
      if (!preserveExisting) lastAppliedSequenceRef.current = Math.max(lastAppliedSequenceRef.current, sequence);
      // Initial/auth-change failures must fail closed. A silent same-user refresh
      // keeps the existing profile so a brief network problem cannot erase forms.
      if (sequence === profileSequenceRef.current && !preserveExisting && isCurrentUser) setProfile(null);
      return false;
    } finally {
      if (!preserveExisting) fullReadsRef.current--;
      else silentReadsRef.current--;
      if (sequence === loaderSequenceRef.current) {
        loaderSequenceRef.current = null;
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    let initialSessionSuperseded = false;
    supabase.auth.getSession().then(({ data: { session: s } }) => {
      if (initialSessionSuperseded || signedOutLocallyRef.current) return;
      // A null session at startup can mean offline refresh. Null cleanup belongs to sign-out.
      if (s) void syncPendingMarkerSession(s);
      activeUserIdRef.current = s?.user.id ?? null;
      setSession(s);
      if (s?.user) {
        void fetchProfile(s.user.id, 2, false, true);
      } else {
        setLoading(false);
      }
    }).catch(() => {
      // Network error during initial session check — show login
      if (!initialSessionSuperseded && !signedOutLocallyRef.current) setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, s) => {
      // INITIAL_SESSION is handled by getSession() above — skip the duplicate.
      if (event === 'INITIAL_SESSION') return;

      // If signOut failed because the network dropped, Supabase may still emit
      // a refresh for the stored session. Do not silently sign the user back in;
      // only an explicit signIn call clears this local sign-out intent.
      if (signedOutLocallyRef.current && event !== 'SIGNED_OUT') return;

      initialSessionSuperseded = true;
      if (s || event === 'SIGNED_OUT') void syncPendingMarkerSession(s);
      const nextUserId = s?.user.id ?? null;
      const isSameUser = nextUserId !== null && activeUserIdRef.current === nextUserId;
      activeUserIdRef.current = nextUserId;
      setSession(s);

      // Supabase may emit SIGNED_IN again when an existing session is
      // re-confirmed (including when a browser tab regains focus). Updating the
      // session is enough for the same user. Entering the loading state here
      // would make ProtectedRoute unmount the page and erase unsaved form data.
      if (isSameUser) {
        // Keep deactivation and page-permission changes timely without showing
        // the global loader. On failure, retain the last known profile.
        if (event === 'SIGNED_IN' && fullReadsRef.current === 0) void fetchProfile(nextUserId, 0, true, false, false);
        return;
      }

      lastAppliedSequenceRef.current = ++profileSequenceRef.current;
      if (s?.user) {
        // A genuinely different user signed in, so reload the authorization
        // profile while the previous user's page is hidden.
        setProfile(null);
        setLoading(true);
        void fetchProfile(s.user.id, 2, false, true);
      } else {
        loaderSequenceRef.current = null;
        setProfile(null);
        clearUserContext();
        setLoading(false);
      }
    });

    return () => {
      initialSessionSuperseded = true;
      subscription.unsubscribe();
    };
  }, []);

  // Timed quiet re-check while signed in. Reuses the silent same-user read: no loader, no
  // retries (the next tick is the retry), no Sentry report, and a failure keeps the profile.
  const sessionUserId = session?.user.id ?? null;
  useEffect(() => {
    if (!sessionUserId) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      if (signedOutLocallyRef.current || activeUserIdRef.current !== sessionUserId) return;
      // Never overlap a read that is already running (sign-in, focus re-check, Try again).
      if (fullReadsRef.current > 0 || silentReadsRef.current > 0) return;
      void fetchProfile(sessionUserId, 0, true, false, false);
    }, PROFILE_RECHECK_MS);
    return () => clearInterval(timer);
  }, [sessionUserId]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (signOutInFlightRef.current) {
      return { error: 'Sign-out is still finishing. Please try again.' };
    }
    const wasSignedOutLocally = signedOutLocallyRef.current;
    signedOutLocallyRef.current = false;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      signedOutLocallyRef.current = wasSignedOutLocally;
      return { error: error.message };
    }
    return { error: null };
  }, []);

  const signOut = useCallback(async () => {
    if (signOutInFlightRef.current) return signOutInFlightRef.current;
    endRecoveryAttempt();
    lastAppliedSequenceRef.current = ++profileSequenceRef.current;
    loaderSequenceRef.current = null;
    setLoading(false);
    // Clear local state immediately so the UI goes to login
    clearUserContext();
    dropAllSnapshots();
    const pendingCleared = syncPendingMarkerSession(null);
    signedOutLocallyRef.current = true;
    activeUserIdRef.current = null;
    setProfile(null);
    setSession(null);
    const pendingSignOut = signOutFromSupabase();
    signOutInFlightRef.current = pendingSignOut;
    try {
      await pendingSignOut;
    } finally {
      signOutInFlightRef.current = null;
    }
    if (!await pendingCleared) {
      Sentry.captureException(new Error('Pending marker storage cleanup deferred after sign-out'), { tags: { action: 'clear_pending_field_markers' } });
    }
  }, []);

  const reloadProfile = useCallback(async () => {
    const userId = activeUserIdRef.current;
    if (!userId || signedOutLocallyRef.current) return false;
    return fetchProfile(userId, 2, true);
  }, []);

  const isSignedInAs = useCallback((userId: string) =>
    !signedOutLocallyRef.current && activeUserIdRef.current === userId, []);

  // Memoize the context value so child components only re-render when
  // actual auth data changes — not on every AuthProvider render.
  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      profile,
      role: profile?.role ?? null,
      deniedPages: profile?.denied_pages ?? [],
      loading,
      signIn,
      signOut,
      reloadProfile,
      isSignedInAs,
    }),
    [session, profile, loading, signIn, signOut, reloadProfile, isSignedInAs],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
