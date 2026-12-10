import { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import logoDark from '../../assets/logo_3-02_(2).png';

export default function AccountUnavailable({ reason }: { reason: 'unavailable' | 'inactive' }) {
  const { reloadProfile, signOut } = useAuth();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);

  const retry = async () => {
    if (running.current) return;
    running.current = true;
    setLoading(true);
    setFailed(false);
    try { setFailed(!await reloadProfile()); } catch { setFailed(true); } finally { running.current = false; setLoading(false); }
  };

  return (
    <div className="min-h-screen bg-cream flex items-center justify-center px-6">
      <div className="w-full max-w-sm text-center">
        <img src={logoDark} alt="Crop RX Solutions" className="h-12 w-auto mb-8 mx-auto" />
        <h2 className="text-2xl font-semibold font-heading text-nav-dark mb-2">
          {reason === 'inactive' ? 'Your account is inactive' : "We couldn't load your account"}
        </h2>
        <p role="status" aria-live="polite" className="text-secondary text-sm mb-6">
          {failed && "Still couldn't load. Check your connection and try again. "}
          {reason === 'inactive' ? 'Contact your administrator.' : 'Try again, or sign out. If this keeps happening, contact your administrator.'}
        </p>
        <button type="button" onClick={() => void retry()} disabled={loading} className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-crx-green text-white font-medium rounded-lg hover:bg-crx-green-hover disabled:opacity-50 transition-all duration-150 shadow-sm">
          {loading && <Loader2 className="w-5 h-5 animate-spin" />} Try again
        </button>
        <p className="mt-4">
          <button type="button" onClick={() => void signOut()} className="px-4 py-2 text-sm text-crx-green hover:text-crx-green-hover font-medium rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green/40">Sign out</button>
        </p>
      </div>
    </div>
  );
}
