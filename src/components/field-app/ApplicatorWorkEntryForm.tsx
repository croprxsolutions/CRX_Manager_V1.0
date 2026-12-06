import { useMemo, useState } from 'react';
import { Save } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { useToast } from '../ui/Toast';
import Button from '../ui/Button';
import { type DropdownOption } from '../ui/Dropdown';
import {
  applicatorErrorMessage,
  saveApplicatorWorkEntry,
  type ApplicatorPhoneField,
  type ApplicatorPhoneJob,
  type GaugeDisposition,
  type NextLoadProposal,
  type WorkEntryWeatherDraft,
} from './applicatorPhoneApi';
import {
  GaugeSection,
  LoadSegmentsSection,
  NextLoadProposalSection,
  NotesSection,
  PauseFieldSection,
  RestrictedUseSection,
  SavedWorkEntriesSection,
  WeatherSection,
  WorkEntryTimingSection,
} from './ApplicatorWorkEntrySections';
import useApplicatorWorkEntryResources from './useApplicatorWorkEntryResources';
import {
  areSegmentsReady,
  centralSprayDate,
  formatSegmentAcres,
  getSegmentDrafts,
  localDateTimeValue,
  type SegmentInput,
} from './applicatorPhoneFormUtils';

function isGaugeDisposition(value: string): value is GaugeDisposition {
  return value === 'ran_dry' || value === 'carried' || value === 'to_tote';
}

// No reading, ran dry, or gallons left with a positive amount.
function isGaugeReady(outcome: string, gallonsLeft: string): boolean {
  return outcome === '' || outcome === 'ran_dry' || (isGaugeDisposition(outcome) && Number(gallonsLeft) > 0);
}

// A pause typed now wins over the proposal from earlier passes.
function proposalText(field: ApplicatorPhoneField, saved: NextLoadProposal | null, pause: { acresLeft: string; resumeNote: string } | null) {
  if (pause) {
    const acres = pause.acresLeft.trim() === '' ? NaN : Number(pause.acresLeft);
    return {
      proposalLabel: Number.isFinite(acres) ? `${pause.acresLeft} acres to finish on field ${field.fieldName}` : null,
      proposalNote: pause.resumeNote.trim() || null,
    };
  }
  return {
    proposalLabel: saved ? `${saved.acresToFinish} acres to finish on field ${saved.fieldName}` : null,
    proposalNote: saved?.resumeNote ?? null,
  };
}

export default function ApplicatorWorkEntryForm({
  job,
  field,
  onSaved,
}: {
  job: ApplicatorPhoneJob;
  field: ApplicatorPhoneField;
  onSaved: () => void;
}) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const { getKeyFor, resetKeyFor } = useIdempotencyKey('field_app_work_entry', profile?.id ?? 'signed-out');
  const [startedAt, setStartedAt] = useState(() => localDateTimeValue(new Date()));
  const [finishedAt, setFinishedAt] = useState('');
  const [acresSprayed, setAcresSprayed] = useState(field.plannedAcres === null ? '' : String(field.plannedAcres));
  const [segments, setSegments] = useState<SegmentInput[]>([{ choiceIndex: '', acres: '' }]);
  const [gaugeOutcome, setGaugeOutcome] = useState('');
  const [gallonsLeft, setGallonsLeft] = useState('');
  const [weather, setWeather] = useState<WorkEntryWeatherDraft>({ windSpeedMph: '', windDirection: '', temperatureF: '', humidityPercent: '' });
  const [notes, setNotes] = useState('');
  const [pauseField, setPauseField] = useState(false);
  const [acresLeft, setAcresLeft] = useState('');
  const [resumeNote, setResumeNote] = useState('');
  const [restrictedUseValues, setRestrictedUseValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const {
    savedEntries,
    loadChoices,
    restrictedFields,
    nextLoadProposal,
    loadsState,
    restrictedState,
  } = useApplicatorWorkEntryResources(job, field);

  const loadOptions: DropdownOption[] = useMemo(
    () => loadChoices.map((choice, index) => ({ value: String(index), label: choice.label })),
    [loadChoices],
  );
  const sprayDate = centralSprayDate(startedAt);
  const matchingEntries = useMemo(
    () => savedEntries.filter((entry) => entry.sprayDateCentral === sprayDate),
    [savedEntries, sprayDate],
  );
  const segmentAcresDisplay = useMemo(() => formatSegmentAcres(segments), [segments]);
  const { proposalLabel, proposalNote } = proposalText(field, nextLoadProposal, pauseField ? { acresLeft, resumeNote } : null);
  const canSave = loadsState === 'ready'
    && restrictedState === 'ready'
    && areSegmentsReady(segments, loadChoices)
    && isGaugeReady(gaugeOutcome, gallonsLeft)
    && Boolean(profile?.id)
    && !saving;
  const keyScope = `${job.id}:${field.fieldId}:${sprayDate ?? 'unknown-day'}`;

  function setSegmentValue(index: number, patch: Partial<SegmentInput>) {
    setSegments((current) => current.map((segment, segmentIndex) => segmentIndex === index ? { ...segment, ...patch } : segment));
  }

  async function saveEntry() {
    if (!canSave || !profile?.id) return;
    const idempotencyKey = getKeyFor(keyScope);
    setSaving(true);
    try {
      const result = await saveApplicatorWorkEntry({
        jobId: job.id,
        fieldId: field.fieldId,
        applicatorId: profile.id,
        startedAt,
        finishedAt,
        acresSprayed,
        segments: getSegmentDrafts(segments, loadChoices),
        gauge: isGaugeDisposition(gaugeOutcome) ? { disposition: gaugeOutcome, gallonsLeft } : null,
        weather,
        restrictedUseValues,
        notes,
        pause: pauseField ? { acresLeft, resumeNote } : null,
      }, idempotencyKey);
      resetKeyFor(keyScope);
      if (result.duplicate) {
        toast('warning', 'Work entry saved. Another entry exists for this field today, so the office will review both.');
      } else {
        toast('success', 'Work entry saved.');
      }
      onSaved();
    } catch (error) {
      toast('warning', applicatorErrorMessage(error, 'Work entry could not be saved. Nothing was saved.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4 pb-28">
      <WorkEntryTimingSection
        field={field}
        startedAt={startedAt}
        finishedAt={finishedAt}
        acresSprayed={acresSprayed}
        onStartedAtChange={setStartedAt}
        onFinishedAtChange={setFinishedAt}
        onAcresSprayedChange={setAcresSprayed}
        onStartedAtNow={() => setStartedAt(localDateTimeValue(new Date()))}
        onFinishedAtNow={() => setFinishedAt(localDateTimeValue(new Date()))}
      />
      <LoadSegmentsSection
        segments={segments}
        loadOptions={loadOptions}
        loadsState={loadsState}
        segmentAcresDisplay={segmentAcresDisplay}
        onAddSegment={() => setSegments((current) => [...current, { choiceIndex: '', acres: '' }])}
        onSegmentChange={setSegmentValue}
      />
      <GaugeSection gaugeOutcome={gaugeOutcome} gallonsLeft={gallonsLeft} onGaugeOutcomeChange={setGaugeOutcome} onGallonsLeftChange={setGallonsLeft} />
      <WeatherSection
        weather={weather}
        onWeatherChange={(weatherField, value) => setWeather((current) => ({ ...current, [weatherField]: value }))}
      />
      <RestrictedUseSection
        field={field}
        restrictedState={restrictedState}
        restrictedFields={restrictedFields}
        values={restrictedUseValues}
        onValueChange={(promptId, value) => setRestrictedUseValues((current) => ({ ...current, [promptId]: value }))}
      />
      <NotesSection notes={notes} onNotesChange={setNotes} />
      <PauseFieldSection
        paused={pauseField}
        acresLeft={acresLeft}
        resumeNote={resumeNote}
        onToggle={() => setPauseField((current) => !current)}
        onAcresLeftChange={setAcresLeft}
        onResumeNoteChange={setResumeNote}
      />
      <NextLoadProposalSection proposalLabel={proposalLabel} proposalNote={proposalNote} />
      <SavedWorkEntriesSection entries={savedEntries} matchingEntries={matchingEntries} sprayDate={sprayDate} />
      <div className="fixed inset-x-0 bottom-14 z-20 border-t border-gray-200 bg-white p-3 md:static md:border-0 md:bg-transparent md:p-0">
        <Button
          className="h-14 w-full font-heading text-lg font-bold"
          icon={<Save className="h-5 w-5" aria-hidden="true" />}
          loading={saving}
          disabled={!canSave}
          onClick={() => void saveEntry()}
        >Save work entry</Button>
        {!canSave && !saving && <p className="mt-1 text-center text-xs text-secondary">Choose a load and its acres to save. Saving also needs this field's restricted-use questions to load.</p>}
      </div>
    </div>
  );
}
