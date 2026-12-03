import { Loader2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import Button from '../ui/Button';

export default function AccountStatus({ loading = false, inactive = false }: {
  loading?: boolean;
  inactive?: boolean;
}) {
  const { retryProfile, signOut } = useAuth();

  if (loading) {
    return (
      <div role="status" className="min-h-screen bg-cream flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-crx-green" aria-hidden="true" />
        <span className="sr-only">Loading your account…</span>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-cream flex items-center justify-center px-6">
      <div className="w-full max-w-sm text-center">
        <h1 className="text-2xl font-heading font-semibold text-nav-dark">
          {inactive ? 'Your account is inactive' : 'Couldn’t load your account'}
        </h1>
        <p className="mt-2 text-sm text-secondary">
          {inactive ? 'Contact your administrator for access.' : 'Try loading your account again.'}
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <Button onClick={() => void retryProfile()}>Retry</Button>
          <Button variant="secondary" onClick={() => void signOut()}>Sign Out</Button>
        </div>
      </div>
    </main>
  );
}
