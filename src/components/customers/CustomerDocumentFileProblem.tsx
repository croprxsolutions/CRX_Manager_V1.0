import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { checkCustomerDocumentFile } from '../../lib/customerDocumentFiles';
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';

interface CustomerDocumentFileProblemProps {
  documentId: string;
  filename: string;
  userId: string;
  missing: boolean;
  onChecked: (result: 'available' | 'missing' | 'unchecked') => void;
}

/** A saved record whose stored file is missing or could not be checked: what to do, and a way to look again. */
export default function CustomerDocumentFileProblem({ documentId, filename, userId, missing, onChecked }: CustomerDocumentFileProblemProps) {
  const { toast } = useToast();
  const [checking, setChecking] = useState(false);

  const check = async () => {
    setChecking(true);
    const result = await checkCustomerDocumentFile(documentId, userId);
    setChecking(false);
    if (result === 'available') toast('success', 'The document file is available');
    else if (result === 'missing') toast('error', 'The document file is still missing');
    else toast('warning', 'Could not check the document file. Try again.');
    onChecked(result);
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
