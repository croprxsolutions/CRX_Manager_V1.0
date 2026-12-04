import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { supabase } from '../../lib/db';
import { fetchFirstLabelChanges } from '../../lib/jobEpa';
import { Sentry } from '../../lib/sentry';
import {
  applyLabelCorrections,
  findLabelCorrections,
  type KeptLabel,
  type LabelCorrectionRow,
  type ProductLabelValues,
} from '../../lib/jobLabelCorrections';
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';

interface Props<T extends LabelCorrectionRow> {
  jobId: string;
  rows: T[];
  canEdit: boolean;
  onApply: (next: T[]) => void;
  // Held by the job page so "Keep job values" survives switching job tabs.
  dismissedSignature: string | null;
  onDismiss: (signature: string) => void;
}

function EditableNotice<T extends LabelCorrectionRow>({ jobId, rows, onApply, dismissedSignature, onDismiss }: Omit<Props<T>, 'canEdit'>) {
  const { toast } = useToast();
  const idsKey = [...new Set(rows.map((row) => row.product_id).filter(Boolean))].sort().join(',');
  const lookupKey = `${jobId}:${idsKey}`;
  const [loadedLabels, setLoadedLabels] = useState<{
    lookupKey: string;
    values: Map<string, ProductLabelValues>;
    keptLabels: Map<string, KeptLabel>;
  } | null>(null);
  const [failedLookupKey, setFailedLookupKey] = useState<string | null>(null);

  useEffect(() => {
    if (!idsKey) return;
    let cancelled = false;

    void (async () => {
      const ids = idsKey.split(',');
      const { data, error } = await supabase.from('products')
        .select('id, epa_registration, rei_hours, phi_days')
        .in('id', ids);
      if (cancelled) return;
      if (error) throw error;
      const kept = await supabase.from('job_product_epa')
        .select('product_id, epa_registration, recorded_at, not_recorded', { count: 'exact' })
        .eq('job_id', jobId)
        .in('product_id', ids);
      if (cancelled) return;
      if (kept.error || !kept.data || kept.count !== kept.data.length) {
        throw kept.error ?? new Error('Could not load the complete EPA numbers kept on this job');
      }
      const changes = await fetchFirstLabelChanges(kept.data);
      if (cancelled) return;
      setFailedLookupKey(null);
      setLoadedLabels({
        lookupKey,
        values: new Map((data ?? []).map((product) => [product.id, product])),
        keptLabels: new Map(kept.data.map((row) => [row.product_id, {
          epa_registration: row.epa_registration,
          // A sprayed job whose label was not recorded cannot be safely compared: never offer.
          labelChanged: row.not_recorded || changes.has(row.product_id),
        }])),
      });
    })().catch((error: unknown) => {
      if (cancelled) return;
      Sentry.captureException(error, { extra: { context: 'job_label_corrections_lookup' } });
      setLoadedLabels(null);
      setFailedLookupKey(lookupKey);
    });

    return () => { cancelled = true; };
  }, [idsKey, jobId, lookupKey]);

  const corrections = loadedLabels?.lookupKey === lookupKey
    ? findLabelCorrections(rows, loadedLabels.values, loadedLabels.keptLabels)
    : [];
  if (failedLookupKey === lookupKey && idsKey) {
    return <p className="mb-4 text-xs text-secondary">Could not check this job's lines against the product label.</p>;
  }
  const signature = corrections.map(({ rowIndex, field, jobValue, productValue }) =>
    `${rowIndex}:${rows[rowIndex]?.product_id}:${field}:${jobValue}:${productValue}`).join('|');
  if (corrections.length === 0 || signature === dismissedSignature) return null;

  return (
    <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-amber-800">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Some lines differ from the product's current label</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {corrections.map((correction) => (
              <li key={`${correction.rowIndex}-${correction.field}`}>
                {correction.product_name || 'Product'} — {correction.field === 'rei_hours' ? 'REI' : 'PHI'}: {correction.jobValue} {correction.field === 'rei_hours' ? 'hr' : 'days'} → {correction.productValue} {correction.field === 'rei_hours' ? 'hr' : 'days'}
              </li>
            ))}
          </ul>
          <p className="text-xs">Only this open job's lines change, and only after you save. Invoices and restricted-use sale records are never changed.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => {
              onApply(applyLabelCorrections(rows, corrections));
              toast('success', 'Label values updated — save the job to keep them.');
            }}>
              Update to current label
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => onDismiss(signature)}>
              Keep job values
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function JobLabelCorrectionsNotice<T extends LabelCorrectionRow>(props: Props<T>) {
  if (!props.canEdit) return null;
  return (
    <EditableNotice
      jobId={props.jobId}
      rows={props.rows}
      onApply={props.onApply}
      dismissedSignature={props.dismissedSignature}
      onDismiss={props.onDismiss}
    />
  );
}
