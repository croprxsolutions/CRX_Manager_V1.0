import Badge from '../ui/Badge';
import { BEING_CORRECTED_LABEL } from '../../lib/beingCorrected';

/** A spray record's number, with the mark while its job is being corrected. */
export default function RecordNumber({ record, className }: { record: { record_number: string; being_corrected?: boolean }; className: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className={className}>{record.record_number}</span>
      {record.being_corrected && <Badge variant="warning">{BEING_CORRECTED_LABEL}</Badge>}
    </span>
  );
}
