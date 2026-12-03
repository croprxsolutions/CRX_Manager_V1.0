import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Sentry } from '../lib/sentry';
import { supabase } from '../lib/db';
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
  retryProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  profile: null,
  role: null,
  deniedPages: [],
  loading: true,
  signIn: async () => ({ error: null }),
  signOut: async () => {},
  retryProfile: async () => {},
});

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
  const profileReadSequence = useRef(0);
  const foregroundProfileRead = useRef(false);

  const cancelProfileRead = useCallback(() => {
    profileReadSequence.current++;
    foregroundProfileRead.current = false;
  }, []);

  const fetchProfile = useCallback(async (userId: string, preserveExisting = false) => {
    if (preserveExisting && foregroundProfileRead.current) return;
    const request = ++profileReadSequence.current;
    const isCurrent = () => !signedOutLocallyRef.current
      && activeUserIdRef.current === userId
      && profileReadSequence.current === request;

    if (!preserveExisting) {
      foregroundProfileRead.current = true;
      setLoading(true);
    }

    try {
      const retries = preserveExisting ? 0 : 2;
      for (let attempt = 0; isCurrent() && attempt <= retries; attempt++) {
        try {
          const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
          if (!isCurrent()) return;
          if (error) throw new Error(error.message);

          const nextProfile = (data as Profile | null) ?? null;
          setProfile((current) => profilesMatch(current, nextProfile) ? current : nextProfile);
          if (data) setUserContext(data.id, data.role ?? 'unknown');
          return;
        } catch (error) {
          if (!isCurrent()) return;
          Sentry.captureException(error, { extra: { context: `Profile fetch attempt ${attempt + 1} failed` } });
          if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        }
      }
      // A background recheck keeps the last known profile during a transient network failure.
      if (!preserveExisting && isCurrent()) setProfile(null);
    } finally {
      if (!preserveExisting && isCurrent()) {
        foregroundProfileRead.current = false;
        setLoading(false);
      }
    }
  }, []);

  const retryProfile = useCallback(async () => {
    const userId = activeUserIdRef.current;
    if (userId && !foregroundProfileRead.current) await fetchProfile(userId);
  }, [fetchProfile]);

  useEffect(() => {
    let initialSessionSuperseded = false;
    supabase.auth.getSession().then(({ data: { session: s } }) => {
      if (initialSessionSuperseded || signedOutLocallyRef.current) return;
      // A null session at startup can mean offline refresh. Null cleanup belongs to sign-out.
      if (s) void syncPendingMarkerSession(s);
      activeUserIdRef.current = s?.user.id ?? null;
      setSession(s);
      if (s?.user) {
        void fetchProfile(s.user.id);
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
        if (event === 'SIGNED_IN') void fetchProfile(nextUserId, true);
        return;
      }

      setProfile(null);
      clearUserContext();
      if (s?.user) {
        void fetchProfile(s.user.id);
      } else {
        cancelProfileRead();
        setLoading(false);
      }
    });

    return () => {
      initialSessionSuperseded = true;
      cancelProfileRead();
      subscription.unsubscribe();
    };
  }, [cancelProfileRead, fetchProfile]);

  const signIn = useCallback(async (email: string, password: string) => {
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
    // Clear local state immediately so the UI goes to login
    clearUserContext();
    dropAllSnapshots();
    const pendingCleared = syncPendingMarkerSession(null);
    signedOutLocallyRef.current = true;
    activeUserIdRef.current = null;
    cancelProfileRead();
    setLoading(false);
    setProfile(null);
    setSession(null);
    try {
      await supabase.auth.signOut();
    } catch {
      // Offline or network error — local state is already cleared,
      // so user still gets redirected to login. Session cookie will
      // expire naturally on its own.
    }
    if (!await pendingCleared) {
      Sentry.captureException(new Error('Pending marker storage cleanup deferred after sign-out'), { tags: { action: 'clear_pending_field_markers' } });
    }
  }, [cancelProfileRead]);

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
      retryProfile,
    }),
    [session, profile, loading, signIn, signOut, retryProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
