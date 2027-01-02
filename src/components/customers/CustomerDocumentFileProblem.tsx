import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Button from '../ui/Button';

interface CustomerDocumentFileProblemProps {
  filename: string;
  missing: boolean;
  onCheck: () => Promise<void>;
}

/** A saved record whose stored file is missing or could not be checked: what to do, and a way to look again. */
export default function CustomerDocumentFileProblem({ filename, missing, onCheck }: CustomerDocumentFileProblemProps) {
  const [checking, setChecking] = useState(false);

  const check = async () => {
    setChecking(true);
    await onCheck();
    setChecking(false);
  };

  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-nav-dark">
      <p role="status" className="flex items-start gap-2">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
        {missing
          ? 'This record was saved, but its file is missing. Remove this record, then upload the file again.'
          : 'This record was saved, but its file could not be checked.'}
      </p>
      <Button type="button" variant="secondary" size="sm" aria-label={`Check file for ${filename}`} loading={checking} showChevron={false} onClick={() => void check()} className="min-h-11">Check file</Button>
    </div>
  );
}
