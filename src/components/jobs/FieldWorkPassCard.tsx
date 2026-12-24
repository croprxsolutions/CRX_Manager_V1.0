// One pass on the office field-work review (FieldWorkReview): what was sprayed, from which tanks, and the details close
// copies into the legal record, with the actions the office may take on it.
import type { ReactNode } from 'react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import { BUSINESS_TIMEZONE } from '../../lib/dateUtils';
import { acres, clock, day, passRecordFacts, rateText, type FieldWorkPass, type LookAlikes } from './fieldWorkReviewModel';
import type { TankInfo } from './fieldWorkDetails';

const tankLine = (tank: TankInfo | undefined) => (tank
  ? `Tank mixed ${new Date(tank.confirmedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: BUSINESS_TIMEZONE })} by ${tank.mixedBy}, ${tank.gallons.toLocaleString('en-US')} gal: ${tank.contents}`
  : 'Tank details could not load');

const OVERLONG = 'more than 100 earlier tanks behind it';
const REPORT_IT = 'report it to whoever looks after this app';

/** Why a look-alike pass waits while a pass in its group cannot be filed, and what to do about it. */
function heldText(number: number, overlong: number[]): string {
  const others = overlong.filter((n) => n !== number);
  const named = `${others.length > 1 ? 'Passes' : 'Pass'} ${others.join(' and ')}`;
  if (!overlong.includes(number)) {
    // Two over-long passes cannot be settled here, so never send anyone to settle them.
    if (others.length > 1) return `${named} cannot be filed: a tank has ${OVERLONG}. Leave all these passes and ${REPORT_IT}.`;
    return `${named} cannot be filed: a tank has ${OVERLONG}. If ${named.toLowerCase()} is the repeat, remove it, then keep this pass. If ${named.toLowerCase()} is real spraying, leave both and ${REPORT_IT}.`;
  }
  // Removing one of several leaves the job just as unable to close, and their mixes cannot be compared.
  return `This pass cannot be filed: a tank has ${OVERLONG}. ${named} ${others.length > 1 ? 'have' : 'has'} the same problem, so removing one will not let the job close. Leave them and ${REPORT_IT}.`;
}

interface PassActionsProps {
  pass: FieldWorkPass; number: number; label: string; busy: boolean; canRemove: boolean;
  /** Putting a removed pass back; on a closed job the database limits it to the same people as Remove. */
  canRestore: boolean; comparison: LookAlikes | null; fieldKnown: boolean;
  onReview: (decision: 'kept' | 'clear', done: string) => void; onRemove: () => void; onLink: () => void;
  /** Set while a correction is open and this person may change the pass. */
  onEdit?: () => void;
}

export function PassActions({ pass, number, label, busy, canRemove, canRestore, comparison, fieldKnown, onReview, onRemove, onLink, onEdit }: PassActionsProps) {
  const removed = pass.review_decision === 'removed';
  // A look-alike that waits can still be corrected: a wrong day may be all that makes it look alike.
  const edit = onEdit && fieldKnown && <Button size="sm" variant="secondary" disabled={busy} aria-label={`Edit pass ${label}`} onClick={onEdit}>Edit pass</Button>;
  // Choosing between look-alike passes needs their tanks and rates on screen; without them, hold the choice.
  if (comparison?.state === 'missing') {
    return (
      <div className="mt-2 space-y-2">
        <p className="text-sm text-nav-dark">Tank details, gallons per acre or crew could not load. Refresh before keeping or removing this pass.</p>
        {edit}
      </div>
    );
  }
  // A pass on a field that shares its name with another cannot be acted on until the two can be told apart.
  if (!fieldKnown) {
    return <p className="mt-2 text-sm text-nav-dark">This field has the same name as another. Refresh to tell them apart before changing this pass.</p>;
  }
  if (comparison?.state === 'held') {
    return (
      <div className="mt-2 space-y-2">
        <p className="text-sm text-nav-dark">{heldText(number, comparison.overlong)}</p>
        {edit}
      </div>
    );
  }
  // Close refuses this pass while it counts, so Keep would settle nothing; Remove is its only useful decision.
  if (comparison?.state === 'removeOnly') {
    return (
      <div className="mt-2 space-y-2">
        <p className="text-sm text-nav-dark">
          This pass cannot be filed: a tank has {OVERLONG}. Remove it only if it is the repeat, because its acres stop counting.
          {' '}If it is real spraying, do not remove it, even when another pass is the repeat: leave them and {REPORT_IT}.
          {!canRemove && ' Only an admin, the job\'s creator or whoever entered this pass can remove it.'}
        </p>
        <div className="flex flex-wrap gap-2">
          {edit}
          {canRemove && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove pass ${label}`} onClick={onRemove}>Remove</Button>}
        </div>
      </div>
    );
  }
  // Everything offered on a removed pass puts it back, so the database's limit on that hides it all.
  if (removed && !canRestore) return null;
  return <DecisionButtons pass={pass} label={label} busy={busy} canRemove={canRemove} onReview={onReview} onRemove={onRemove} onLink={onLink} onEdit={onEdit} />;
}

function DecisionButtons({ pass, label, busy, canRemove, onReview, onRemove, onLink, onEdit }: Pick<PassActionsProps,
  'pass' | 'label' | 'busy' | 'canRemove' | 'onReview' | 'onRemove' | 'onLink' | 'onEdit'>) {
  const removed = pass.review_decision === 'removed';
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {pass.duplicate && (
        <Button size="sm" variant="secondary" disabled={busy} aria-label={`Keep pass ${label}`} onClick={() => onReview('kept', 'Pass kept.')}>Keep</Button>
      )}
      {!removed && onEdit && (
        <Button size="sm" variant="secondary" disabled={busy} aria-label={`Edit pass ${label}`} onClick={onEdit}>Edit pass</Button>
      )}
      {!removed && canRemove && (
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove pass ${label}`} onClick={onRemove}>Remove</Button>
      )}
      {pass.review_decision !== null && (
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`${removed ? 'Restore' : 'Undo keep on'} pass ${label}`}
          onClick={() => onReview('clear', removed ? 'Pass restored.' : 'Decision cleared.')}>
          {removed ? 'Restore' : 'Undo keep'}
        </Button>
      )}
      {!removed && !pass.field.field_id && (
        <Button size="sm" variant="secondary" disabled={busy} aria-label={`Link pass ${label} to a field`} onClick={onLink}>Link to field</Button>
      )}
    </div>
  );
}

function PassRecordLines({ record, differences }: { record: ReturnType<typeof passRecordFacts>; differences: string[] }) {
  return (
    <>
      {/* Close copies these into the legal record, so look-alike passes must show them to be told apart (#3446). */}
      <p className="mt-1 text-secondary">Weather: {record.weather}</p>
      <p className="text-secondary">Crew: {record.crew}</p>
      <p className="text-secondary">Restricted-use answers: {record.answers}</p>
      {differences.map((line) => <p key={line} className="mt-1 font-medium text-nav-dark">{line}</p>)}
    </>
  );
}

export function PassCard({ pass, where, number, who, rig, tanks, rate, record, differences, actions }: {
  number: number;
  pass: FieldWorkPass; where: string; who: string; rig: string | null; tanks: Map<string, TankInfo> | null; rate: number | null | undefined;
  record: ReturnType<typeof passRecordFacts>; differences: string[]; actions: ReactNode;
}) {
  const removed = pass.review_decision === 'removed';
  const times = [clock(pass.start_at), clock(pass.end_at)].filter(Boolean).join('–');
  const tankCount = pass.segments.length === 1 ? '1 tank' : `${pass.segments.length} tanks`;
  return (
    <li className={`rounded-lg border p-3 text-sm ${pass.duplicate ? 'border-amber-200 bg-amber-50' : 'border-gray-200'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-nav-dark">Pass {number}</span>
        <span className={`font-medium text-nav-dark ${removed ? 'line-through' : ''}`}>
          {where} · {day(pass.spray_date)}{times ? ` · ${times}` : ''} · {acres(pass.applied_acres)}
        </span>
        <span className="flex flex-wrap gap-1">
          {pass.field.extra_field && <Badge variant="sky">Extra field</Badge>}
          {pass.duplicate && <Badge variant="warning">Possible duplicate</Badge>}
          {pass.review_decision === 'kept' && <Badge variant="success">Kept</Badge>}
          {removed && <Badge variant="error">Removed</Badge>}
        </span>
      </div>
      <p className="mt-1 text-secondary">
        {who}{rig ? ` · ${rig}` : ''} · {pass.entry_source === 'office' ? 'typed by the office' : 'logged on the phone'} · {tankCount}
        {rateText(rate)}
        {pass.segments.some((s) => s.changed) ? ' (a tank was corrected since)' : ''}
      </p>
      {tanks && pass.segments.length > 0 && (
        <ul className="mt-1 text-secondary">
          {/* Acres per tank: two look-alike passes can share tanks but split the acres differently. */}
          {pass.segments.map((segment) => <li key={segment.segment_id}>{acres(segment.applied_acres)} from: {tankLine(tanks.get(segment.load_id))}</li>)}
        </ul>
      )}
      <PassRecordLines record={record} differences={differences} />
      {(pass.field.acres_left ?? 0) > 0 && (
        <p className="mt-1 text-nav-dark">Crew left {acres(pass.field.acres_left)}{pass.field.resume_note ? `: ${pass.field.resume_note}` : ''}</p>
      )}
      {pass.notes && <p className="mt-1 text-nav-dark">Note: {pass.notes}</p>}
      {removed && pass.review_reason && <p className="mt-1 text-red-700">Removed: {pass.review_reason}</p>}
      {actions}
    </li>
  );
}
