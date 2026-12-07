import { useEffect, useMemo, useState } from 'react';
import { Save } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { useToast } from '../ui/Toast';
import Button from '../ui/Button';
import { type DropdownOption } from '../ui/Dropdown';
import {
  applicatorErrorMessage,
  earlierTankGallons,
  getTankSizeProblem,
  saveApplicatorWorkEntry,
  tankOverdrawMessage,
  tankShortMessage,
  type ApplicatorLoadChoice,
  type ApplicatorPhoneField,
  type ApplicatorPhoneJob,
  type CrewMemberChoice,
  type GaugeDisposition,
  type NextLoadProposal,
  type WorkEntrySegmentDraft,
  type WorkEntryWeatherDraft,
} from './applicatorPhoneApi';
import {
  CrewSection,
  GaugeSection,
  LoadSegmentsSection,
  NextLoadProposalSection,
  NotesSection,
  PauseFieldSection,
  RestrictedUseSection,
  SavedWorkEntriesSection,
  WeatherSection,
  WorkEntryTimingSection,
  EntryProblemNotice,
  ShortTankCheck,
} from './ApplicatorWorkEntrySections';
import useApplicatorWorkEntryResources from './useApplicatorWorkEntryResources';
import {
  areSegmentsReady,
  centralSprayDate,
  choiceKey,
  getSegmentDrafts,
  localDateTimeValue,
  timingProblem,
  type SegmentInput,
} from './applicatorPhoneFormUtils';

function isGaugeDisposition(value: string): value is GaugeDisposition {
  return value === 'ran_dry' || value === 'carried' || value === 'to_tote';
}

// An answer is required (Mason 2026-12-07): a finished tank left unanswered would carry nothing into the next load.
function isGaugeReady(outcome: string, gallonsLeft: string): boolean {
  return outcome === 'not_finished' || outcome === 'ran_dry' || (isGaugeDisposition(outcome) && isPositiveAmount(gallonsLeft));
}

function isPositiveAmount(value: string): boolean {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0;
}

function isTimingReady(startedAt: string, problem: string | null): boolean {
  return startedAt !== '' && problem === null;
}

function mixedAtOf(tank: WorkEntrySegmentDraft | undefined): string | null {
  return tank?.mixedAt ?? null;
}

function isTankReady(overTank: string | null, shortKey: string | null, shortConfirmedFor: string | null): boolean {
  return overTank === null && (shortKey === null || shortKey === shortConfirmedFor);
}

// Over the tank refuses the save; well short of it needs the applicator's confirmation.
function tankMessages(tank: WorkEntrySegmentDraft | undefined, jobs: ApplicatorPhoneJob[], rate: string, outcome: string, gallonsLeft: string) {
  if (!tank) return { overTank: null, shortTank: null };
  const gauge = isGaugeDisposition(outcome) ? { disposition: outcome, gallonsLeft } : null;
  const earlier = earlierTankGallons(jobs.flatMap((each) => each.entries), tank.loadId);
  return { overTank: tankOverdrawMessage(tank, rate, gauge, earlier), shortTank: tankShortMessage(tank, rate, gauge, earlier) };
}

// A paused field must say how many acres are left (zero or more).
function isPauseReady(paused: boolean, acresLeft: string): boolean {
  const acres = Number(acresLeft);
  return !paused || (acresLeft.trim() !== '' && Number.isFinite(acres) && acres >= 0);
}

// A pause typed now wins over the proposal from earlier passes.
function proposalText(field: ApplicatorPhoneField, saved: NextLoadProposal | null, pause: { acresLeft: string; resumeNote: string } | null) {
  if (pause && pause.acresLeft.trim() !== '') {
    const acres = Number(pause.acresLeft);
    return {
      proposalLabel: Number.isFinite(acres) ? `${pause.acresLeft} acres to finish on field ${field.fieldName}` : null,
      proposalNote: pause.resumeNote.trim() || null,
    };
  }
  return savedProposalText(saved);
}

// Until a pause amount is typed, the figures from earlier passes still show.
function savedProposalText(saved: NextLoadProposal | null) {
  return {
    proposalLabel: saved ? [
      saved.reportedAcresLeft === null ? null : `You reported ${saved.reportedAcresLeft} acres left`,
      `Plan: ${saved.plannedAcresLeft} acres not sprayed or closed on field ${saved.fieldName}`,
    ].filter(Boolean).join(' · ') : null,
    proposalNote: saved?.resumeNote ?? null,
  };
}

// A refreshed crew list can drop someone the office deactivated; their hidden id would block every save.
function useActiveCrewSelection(crewChoices: CrewMemberChoice[], toast: ReturnType<typeof useToast>['toast']) {
  const [crewMemberIds, setCrewMemberIds] = useState<string[]>([]);
  useEffect(() => {
    const active = new Set(crewChoices.map((member) => member.id));
    if (crewMemberIds.every((id) => active.has(id))) return;
    setCrewMemberIds(crewMemberIds.filter((id) => active.has(id)));
    toast('warning', 'A checked crew member is no longer active and was unchecked. Tell the office if they worked this pass.');
  }, [crewChoices, crewMemberIds, toast]);
  return [crewMemberIds, setCrewMemberIds] as const;
}

function useWorkEntryTank(job: ApplicatorPhoneJob, otherJobs: ApplicatorPhoneJob[], loadChoices: ApplicatorLoadChoice[]) {
  const [segments, setSegments] = useState<SegmentInput[]>([{ choiceKey: '', acres: '' }]);
  const [gaugeOutcome, setGaugeOutcome] = useState('');
  const [carrierRateGpa, setCarrierRateGpa] = useState(job.carrierRateGpa === null ? '' : String(job.carrierRateGpa));
  // One pass files one rate; with several loads the applicator confirms they all ran at it.
  const [oneRateConfirmed, setOneRateConfirmed] = useState(false);
  const [gallonsLeft, setGallonsLeft] = useState('');
  // The confirmation holds the exact tank and readings it answered, so any change asks again.
  const [shortConfirmedFor, setShortConfirmedFor] = useState<string | null>(null);

  // The gauge reading (outcome and gallons) belongs to one tank; it is cleared together whenever that tank changes.
  // The one-rate confirmation covers one set of loads, so it is cleared with them.
  function clearGauge() {
    setGaugeOutcome('');
    setGallonsLeft('');
    setOneRateConfirmed(false);
  }

  const [previousLoadChoices, setPreviousLoadChoices] = useState(loadChoices);
  if (previousLoadChoices !== loadChoices) {
    setPreviousLoadChoices(loadChoices);
    // Revisit this if areSegmentsReady and buildWorkPassPayload ever allow more than one tank per entry.
    const selectedKey = segments[0]?.choiceKey;
    const previousTank = previousLoadChoices.find((choice) => choiceKey(choice) === selectedKey);
    const refreshedTank = loadChoices.find((choice) => choiceKey(choice) === selectedKey);
    // Keep the readings when retrying a failed size lookup for the same tank and mix.
    if (!previousTank || !refreshedTank || (previousTank.tankGallons !== null && refreshedTank.tankGallons !== null)) {
      setSegments(segments.map(() => ({ choiceKey: '', acres: '' })));
      clearGauge();
    }
    setShortConfirmedFor(null);
  }

  const loadOptions: DropdownOption[] = useMemo(
    () => loadChoices.map((choice) => ({
      value: choiceKey(choice),
      label: choice.tankGallons === null ? `${choice.label} · Size unavailable` : choice.label,
    })),
    [loadChoices],
  );
  const pickedTank = getSegmentDrafts(segments, loadChoices)[0];
  const tankSizeProblem = getTankSizeProblem(pickedTank);
  const { overTank, shortTank } = tankMessages(pickedTank, [job, ...otherJobs], carrierRateGpa, gaugeOutcome, gallonsLeft);
  const shortKey = shortTank === null ? null : JSON.stringify([shortTank, segments, carrierRateGpa, gaugeOutcome, gallonsLeft]);

  function setSegmentValue(index: number, patch: Partial<SegmentInput>) {
    if (patch.choiceKey !== undefined && patch.choiceKey !== segments[index].choiceKey) setOneRateConfirmed(false);
    // The gauge reading belongs to the last load; changing which load that is must not move it onto another tank.
    if (index === segments.length - 1 && patch.choiceKey !== undefined && patch.choiceKey !== segments[index].choiceKey) {
      clearGauge();
    }
    setSegments((current) => current.map((segment, segmentIndex) => segmentIndex === index ? { ...segment, ...patch } : segment));
  }

  return {
    segments,
    setSegmentValue,
    loadOptions,
    pickedTank,
    tankSizeProblem,
    overTank,
    shortTank,
    gaugeOutcome,
    setGaugeOutcome,
    gallonsLeft,
    setGallonsLeft,
    carrierRateGpa,
    setCarrierRateGpa,
    oneRateConfirmed,
    setOneRateConfirmed,
    shortKey,
    shortConfirmedFor,
    setShortConfirmedFor,
  };
}

export default function ApplicatorWorkEntryForm({
  job,
  otherJobs,
  field,
  onSaved,
  onSavingChange,
}: {
  job: ApplicatorPhoneJob;
  /** The applicator's other open jobs: one tank can spray several of them (Mason 2026-12-07). */
  otherJobs: ApplicatorPhoneJob[];
  field: ApplicatorPhoneField;
  onSaved: (fieldId: string) => void;
  onSavingChange: (saving: boolean) => void;
}) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const { getKeyFor, resetKeyFor } = useIdempotencyKey('field_app_work_entry', profile?.id ?? 'signed-out');
  // Blank until the applicator taps Now or types it: a pass logged after spraying must not file the time the form opened.
  const [startedAt, setStartedAt] = useState('');
  const [finishedAt, setFinishedAt] = useState('');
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
    retryLoads,
    crewChoices,
  } = useApplicatorWorkEntryResources(job, field);
  const [crewMemberIds, setCrewMemberIds] = useActiveCrewSelection(crewChoices, toast);
  const {
    segments,
    setSegmentValue,
    loadOptions,
    pickedTank,
    tankSizeProblem,
    overTank,
    shortTank,
    gaugeOutcome,
    setGaugeOutcome,
    gallonsLeft,
    setGallonsLeft,
    carrierRateGpa,
    setCarrierRateGpa,
    oneRateConfirmed,
    setOneRateConfirmed,
    shortKey,
    shortConfirmedFor,
    setShortConfirmedFor,
  } = useWorkEntryTank(job, otherJobs, loadChoices);

  // Until a start time is entered, the same-day warning checks today.
  const sprayDate = centralSprayDate(startedAt || localDateTimeValue(new Date()));
  const matchingEntries = useMemo(
    () => savedEntries.filter((entry) => entry.sprayDateCentral === sprayDate),
    [savedEntries, sprayDate],
  );
  const { proposalLabel, proposalNote } = proposalText(field, nextLoadProposal, pauseField ? { acresLeft, resumeNote } : null);
  const timing = timingProblem(startedAt, finishedAt, mixedAtOf(pickedTank));
  const canSave = loadsState === 'ready'
    && restrictedState === 'ready'
    && areSegmentsReady(segments, loadChoices)
    && tankSizeProblem === null
    && isGaugeReady(gaugeOutcome, gallonsLeft)
    && isPositiveAmount(carrierRateGpa)
    && oneRateConfirmed
    && isTimingReady(startedAt, timing)
    && isTankReady(overTank, shortKey, shortConfirmedFor)
    && isPauseReady(pauseField, acresLeft)
    && Boolean(profile?.id)
    && !saving;

  async function saveEntry() {
    if (!canSave || !profile?.id) return;
    const draft = {
      jobId: job.id,
      fieldId: field.fieldId,
      applicatorId: profile.id,
      startedAt,
      finishedAt,
      segments: getSegmentDrafts(segments, loadChoices),
      gauge: isGaugeDisposition(gaugeOutcome) ? { disposition: gaugeOutcome, gallonsLeft } : null,
      weather,
      // Only the questions on screen now: a refresh can replace them, and old answers must not ride along hidden.
      restrictedUseValues: Object.fromEntries(restrictedFields.map((prompt) => [prompt.promptId, restrictedUseValues[prompt.promptId] ?? ''])),
      notes,
      pause: pauseField ? { acresLeft, resumeNote } : null,
      carrierRateGpa,
      crewMemberIds,
    };
    // One retry key per exact entry: a retry of the same entry replays safely, an edited entry gets a new key
    // (the database refuses a reused key with different contents).
    const keyScope = JSON.stringify(draft);
    const idempotencyKey = getKeyFor(keyScope);
    setSaving(true);
    onSavingChange(true);
    try {
      const result = await saveApplicatorWorkEntry(draft, idempotencyKey);
      resetKeyFor(keyScope);
      if (result.duplicate) {
        toast('warning', 'Work entry saved. Another entry exists for this field today, so the office will review both.');
      } else {
        toast('success', 'Work entry saved.');
      }
      onSaved(field.fieldId);
    } catch (error) {
      toast('warning', applicatorErrorMessage(error, 'The save did not finish. It may or may not have saved: check Saved work entries after the list reloads before entering it again.'));
    } finally {
      setSaving(false);
      onSavingChange(false);
    }
  }

  return (
    <div className="pb-28">
      {/* Locked while a save is in flight, so what was sent is what the screen shows. */}
      <fieldset disabled={saving} className="m-0 min-w-0 space-y-4 border-0 p-0">
      <WorkEntryTimingSection
        field={field}
        startedAt={startedAt}
        finishedAt={finishedAt}
        onStartedAtChange={setStartedAt}
        onFinishedAtChange={setFinishedAt}
        onStartedAtNow={() => setStartedAt(localDateTimeValue(new Date()))}
        onFinishedAtNow={() => setFinishedAt(localDateTimeValue(new Date()))}
      />
      <LoadSegmentsSection
        segments={segments}
        loadOptions={loadOptions}
        loadsState={loadsState}
        onRetryLoads={retryLoads}
        onSegmentChange={setSegmentValue}
      />
      <EntryProblemNotice message={tankSizeProblem} />
      <EntryProblemNotice message={timing} />
      <CrewSection
        choices={crewChoices}
        selected={crewMemberIds}
        onToggle={(id) => setCrewMemberIds((current) => current.includes(id) ? current.filter((memberId) => memberId !== id) : [...current, id])}
      />
      <GaugeSection
        gaugeOutcome={gaugeOutcome}
        gallonsLeft={gallonsLeft}
        carrierRateGpa={carrierRateGpa}
        plannedRateGpa={job.carrierRateGpa}
        oneRateConfirmation={oneRateConfirmed}
        onGaugeOutcomeChange={setGaugeOutcome}
        onGallonsLeftChange={setGallonsLeft}
        onCarrierRateChange={(value) => { setCarrierRateGpa(value); setOneRateConfirmed(false); }}
        onOneRateConfirmedChange={setOneRateConfirmed}
      />
      <EntryProblemNotice message={overTank} />
      <ShortTankCheck
        message={shortTank}
        confirmed={shortKey === shortConfirmedFor}
        onConfirmedChange={(checked) => setShortConfirmedFor(checked ? shortKey : null)}
      />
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
      </fieldset>
      <div className="fixed inset-x-0 bottom-14 z-20 border-t border-gray-200 bg-white p-3 md:static md:border-0 md:bg-transparent md:p-0">
        <Button
          className="h-14 w-full font-heading text-lg font-bold"
          icon={<Save className="h-5 w-5" aria-hidden="true" />}
          loading={saving}
          disabled={!canSave}
          onClick={() => void saveEntry()}
        >Save work entry</Button>
        {!canSave && !saving && <p className="mt-1 text-center text-xs text-secondary">Choose a load, its acres, and how the tank finished to save. A paused field needs its acres left, and gallons left needs the gallons.</p>}
      </div>
    </div>
  );
}
