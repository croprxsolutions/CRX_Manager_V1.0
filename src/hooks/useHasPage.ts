import { useAuth } from '../contexts/AuthContext';
import { getPageKeyFromPath, hasPageAccess } from '../lib/pagePermissions';

/** Whether this person has the page a path is on. The route guard sends anyone else to the dashboard, so no link or advice should. */
export function useHasPage() {
  const { profile, deniedPages } = useAuth();
  return (path: string) => {
    const key = getPageKeyFromPath(path);
    return key !== null && hasPageAccess(profile?.role ?? null, deniedPages ?? [], key);
  };
}
