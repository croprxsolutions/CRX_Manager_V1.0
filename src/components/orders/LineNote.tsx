import type { ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';

/** T1.6: a boxed message on a New Order line: amber to check something, grey for information. */
export default function LineNote({ tone, role, children }: { tone: 'amber' | 'grey'; role?: 'alert' | 'status'; children: ReactNode }) {
  const Icon = tone === 'amber' ? AlertTriangle : Info;
  return (
    <div role={role} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px] ${tone === 'amber' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-gray-200 bg-gray-50 text-secondary'}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}
