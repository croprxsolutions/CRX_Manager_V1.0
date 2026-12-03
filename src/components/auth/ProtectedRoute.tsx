import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { getPageKeyFromPath, hasPageAccess, isExemptRoute } from '../../lib/pagePermissions';
import type { UserRole } from '../../types';
import AccountStatus from './AccountStatus';

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles?: UserRole[];
}

export default function ProtectedRoute({ children, allowedRoles }: ProtectedRouteProps) {
  const { session, profile, deniedPages, loading } = useAuth();
  const location = useLocation();

  if (loading) return <AccountStatus loading />;
  if (!session) return <Navigate to="/login" replace />;
  if (!profile || profile.id !== session.user.id || !profile.is_active) {
    return <AccountStatus inactive={profile?.id === session.user.id && !profile.is_active} />;
  }

  if (allowedRoles && !allowedRoles.includes(profile.role)) {
    return <Navigate to="/" replace />;
  }

  // Per-user page permission check (deny-list)
  const pageKey = getPageKeyFromPath(location.pathname);
  if (pageKey) {
    if (!hasPageAccess(profile.role, deniedPages, pageKey)) {
      return <Navigate to="/" replace />;
    }
  } else if (!isExemptRoute(location.pathname)) {
    // PR-11: a wrapped-in-ProtectedRoute path with no PAGE_PERMISSIONS entry
    // and not on the exempt list is a routing bug — the deny-list silently
    // does nothing for it. Fail-closed: redirect to dashboard. The
    // pagePermissions.test.ts coverage test catches this at build time.
    console.warn(
      `[ProtectedRoute] Path "${location.pathname}" has no PAGE_PERMISSIONS entry ` +
        `and is not in EXEMPT_ROUTE_SEGMENTS. Add an entry to src/lib/pagePermissions.ts.`,
    );
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
