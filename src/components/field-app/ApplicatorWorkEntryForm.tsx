import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useFormDraft } from '../../hooks/useFormDraft';
import { useLatestRef } from '../../hooks/useLatestRef';
import { useToast } from '../ui/Toast';
import { type DropdownOption } from '../ui/Dropdown';
import {
  finishRefusalMessage,
  earlierTankGallons,
  tankOverdrawMessage,
  tankShortMessage,
  type ApplicatorLoadChoice,
  type ApplicatorPhoneField,
  type ApplicatorPhoneJob,
  type ApplicatorWorkEntryDraft,
  type CrewMemberChoice,
  type NextLoadProposal,
  type WorkEntryWeatherDraft,
} from './applicatorPhoneApi';
import { getTankSizeProblem, isFinishRecorded, savedFinishMessage } from './applicatorTankRead';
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
  WorkEntrySaveAction,
  EntryProblemNotice,
  EntryConfirmationNotice,
  KeptEntryChanges,
  RestoredDraftNotice,
} from './ApplicatorWorkEntrySections';
import ApplicatorSentEntry from './ApplicatorSentEntry';
import useApplicatorWorkEntryResources from './useApplicatorWorkEntryResources';
import {
  areSegmentsReady,
  centralSprayDate,
  choiceKey,
  firstMissingAnswer,
  instantOf,
  isGaugeDisposition,
  isGaugeReady,
  isPauseReady,
  localDateTimeValue,
  nowTime,
  pinnedTime,
  timingProblem,
  type ResourceState,
  type SegmentInput,
  type TappedTime,
} from './applicatorPhoneFormUtils';
import {
  forPhoneZone, holdsDraftOf, isBlankSnapshot, isDraftOf, phoneTimeZone, readWorkEntrySnapshot, storedDraftKey, workEntryDraftOf,
  type WorkEntrySnapshot,
} from './applicatorWorkEntryDraft';
import { UNKEPT_NOTICE, useWorkEntrySave } from './applicatorWorkEntryRetry';

const acreageFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 });
const acreageEstimateFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });

// shortcut: acres left come from the job list loaded when the form opened; a pass saved on another phone meanwhile is not counted (office review is the backstop); upgrade by re-reading the field before save.
function acreageWarning(field: ApplicatorPhoneField, acres: number): string | null {
  const { plannedAcres, plannedAcresLeft, sprayedAcres, closedAcres } = field;
  // The reader also returns a zero plan for fields that have no planned acreage on file.
  if (plannedAcres === null || plannedAcres <= 0 || plannedAcresLeft === null) return null;
  if (!Number.isFinite(acres) || acres <= plannedAcresLeft) return null;
  const details = [
    `${acreageFormat.format(plannedAcresLeft)} left`,
    `${acreageFormat.format(plannedAcres)} planned`,
    sprayedAcres === null ? null : `${acreageFormat.format(sprayedAcres)} already logged`,
    closedAcres ? `${acreageFormat.format(closedAcres)} closed by the office` : null,
  ].filter(Boolean).join(', ');
  return `You entered ${acreageFormat.format(acres)} acres, more than this field has left on the plan (${details}). Check the number.`;
}

function unfinishedFieldWarning(field: ApplicatorPhoneField, acres: number): string | null {
  if (!Number.isFinite(acres) || acres <= 0) return null;
  const { plannedAcres, plannedAcresLeft, reportedAcresLeft } = field;
  const planRemaining = plannedAcres !== null && plannedAcres > 0 ? plannedAcresLeft ?? 0 : 0;

  // A previous Pause can say there is more left than the plan accounts for.
  // shortcut: A pass backdated before the latest Pause report or an office closure after it can show a false acres-left notice. Upgrade by having the reader return the report time and closure ordering.
  const remaining = Math.max(planRemaining, reportedAcresLeft ?? 0) - acres;
  if (remaining <= 0) return null;
  return `This field still has about ${acreageEstimateFormat.format(remaining)} acres left. Tick Pause this field if you'll spray more of it (including from another tank), or tick here to confirm the field is finished.`;
}

function useAcreageConfirmation(message: string | null, figures: readonly (string | number | boolean | null)[]) {
  const key = message && JSON.stringify(figures);
  const [confirmation, setConfirmation] = useState({ key, checked: false });
  if (confirmation.key !== key) setConfirmation({ key, checked: false });
  const confirmed = confirmation.key === key && confirmation.checked;
  return {
    ready: key === null || confirmed,
    notice: { message, confirmed, onConfirmedChange: (checked: boolean) => setConfirmation({ key, checked }) },
  };
}

function useWorkEntryAcreageChecks(field: ApplicatorPhoneField, acres: string, paused: boolean) {
  const figures = [field.fieldId, acres, field.plannedAcres, field.plannedAcresLeft, field.sprayedAcres, field.closedAcres];
  const sprayed = Number(acres);
  const abovePlan = useAcreageConfirmation(acreageWarning(field, sprayed), figures);
  const unfinished = useAcreageConfirmation(paused ? null : unfinishedFieldWarning(field, sprayed), [
    ...figures, paused, field.reportedAcresLeft,
  ]);
  return { abovePlan: abovePlan.notice, unfinished: unfinished.notice, abovePlanReady: abovePlan.ready, unfinishedReady: unfinished.ready };
}

// Over the tank refuses the save; well short of it needs the applicator's confirmation.
function workEntryTankChecks(
  draft: ApplicatorWorkEntryDraft,
  jobs: ApplicatorPhoneJob[],
  segments: SegmentInput[],
) {
  const tank = draft.segments[0];
  const readings = {
    finishAlreadyRecorded: isFinishRecorded(tank),
    finishMessage: savedFinishMessage(tank),
    tankSizeProblem: getTankSizeProblem(tank),
    mixedAt: tank?.mixedAt ?? null,
  };
  if (!tank) return { ...readings, overTank: null, shortTank: null, shortKey: null };
  const { carrierRateGpa } = draft;
  const gauge = readings.finishAlreadyRecorded ? null : draft.gauge;
  // shortcut: earlier passes only cover the open jobs this applicator's list shows (scheduled/in_progress), excluding closed
  // jobs and jobs of others they were not sent to on a shared tank. The server no longer refuses over-tank work (20270419170000), so
  // office tank flags are the backstop. Upgrade by reading the tank's pass total from the server.
  const earlier = earlierTankGallons(jobs.flatMap((each) => each.entries), tank.loadId);
  const overTank = tankOverdrawMessage(tank, carrierRateGpa, gauge, earlier);
  const shortTank = tankShortMessage(tank, carrierRateGpa, gauge, earlier);
  const shortKey = shortTank && JSON.stringify([shortTank, tank.tankGallons, segments, carrierRateGpa, gauge]);
  return { ...readings, overTank, shortTank, shortKey };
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
      saved.plannedAcresLeft === null ? null : `Plan: ${saved.plannedAcresLeft} acres not sprayed or closed on field ${saved.fieldName}`,
    ].filter(Boolean).join(' · ') : null,
    proposalNote: saved?.resumeNote ?? null,
  };
}

// A refreshed crew list can drop someone the office deactivated; their hidden id would block every save.
// Checked names are kept until the list has loaded, so a restored draft is not unchecked while it loads.
function useActiveCrewSelection(crewChoices: CrewMemberChoice[], listReady: boolean, toast: ReturnType<typeof useToast>['toast'], restored: WorkEntrySnapshot | null) {
  const [crewMemberIds, setCrewMemberIds] = useState<string[]>(restored?.crewMemberIds ?? []);
  const [noCrew, setNoCrew] = useState(restored?.noCrew ?? false);
  const activeCrewIds = useMemo(() => {
    if (!listReady) return crewMemberIds;
    const active = new Set(crewChoices.map((member) => member.id));
    return crewMemberIds.filter((id) => active.has(id));
  }, [crewChoices, crewMemberIds, listReady]);
  useEffect(() => {
    if (activeCrewIds.length === crewMemberIds.length) return;
    setCrewMemberIds(activeCrewIds);
    toast('warning', 'A checked crew member is no longer active and was unchecked. Tell the office if they worked this pass.');
  }, [activeCrewIds, crewMemberIds.length, toast]);

  function toggleMember(id: string) {
    setNoCrew(false);
    setCrewMemberIds((current) => current.includes(id) ? current.filter((memberId) => memberId !== id) : [...current, id]);
  }

  function changeNoCrew(checked: boolean) {
    setNoCrew(checked);
    if (checked) setCrewMemberIds([]);
  }

  return { ids: activeCrewIds, rawIds: crewMemberIds, noCrew, answered: noCrew || activeCrewIds.length > 0, toggleMember, changeNoCrew };
}

/**
 * What a re-read load list does to the picked tank. The same choice (load, sprayed and current mix, rig) keeps the
 * tank, acres and finish; a corrected mix asks for the tank again and keeps the acres (Sol r5); a tank that is gone
 * starts over.
 */
function tankAfterRefresh(
  refreshed: ApplicatorLoadChoice | undefined,
  selectedKey: string,
  sameLoadOffered: boolean,
): 'keep' | 'clear-finish' | 'repick' | 'reset' {
  // With no tank picked, typed acres stay (Sol r4).
  if (selectedKey === '') return 'keep';
  if (!refreshed) return sameLoadOffered ? 'repick' : 'reset';
  // A finish typed for a corrected tank is kept while the saved one is still out of date.
  return isFinishRecorded(refreshed) ? 'clear-finish' : 'keep';
}

function useWorkEntryTank(plannedRate: number | null, loadChoices: ApplicatorLoadChoice[], restored: WorkEntrySnapshot | null) {
  const [segments, setSegments] = useState<SegmentInput[]>(restored?.segments ?? [{ choiceKey: '', acres: '' }]);
  const [gaugeOutcome, setGaugeOutcome] = useState(restored?.gaugeOutcome ?? '');
  const [carrierRateGpa, setCarrierRateGpa] = useState(restored?.carrierRateGpa ?? (plannedRate === null ? '' : String(plannedRate)));
  // One pass files one rate; with several loads the applicator confirms they all ran at it.
  const [oneRateConfirmed, setOneRateConfirmed] = useState(false);
  const [gallonsLeft, setGallonsLeft] = useState(restored?.gallonsLeft ?? '');
  // The confirmation holds the exact tank and readings it answered, so any change asks again.
  const [shortConfirmedFor, setShortConfirmedFor] = useState<string | null>(null);
  const [tankCorrected, setTankCorrected] = useState(false);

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
    const selectedKey = segments[0]?.choiceKey ?? '';
    const action = tankAfterRefresh(
      loadChoices.find((choice) => choiceKey(choice) === selectedKey),
      selectedKey,
      loadChoices.some((choice) => choice.loadId === selectedKey.split(':')[0]),
    );
    if (action === 'repick') {
      setSegments(segments.map((segment) => ({ ...segment, choiceKey: '' })));
      clearGauge();
      setTankCorrected(true);
    } else if (action === 'reset') {
      setSegments(segments.map(() => ({ choiceKey: '', acres: '' })));
      clearGauge();
    } else if (action === 'clear-finish') {
      // A saved finish supersedes any draft finish for this tank.
      if (isGaugeDisposition(gaugeOutcome)) setGaugeOutcome('');
      setGallonsLeft('');
    }
    // A kept tick still has to match the exact numbers it confirmed.
    if (action !== 'keep') setShortConfirmedFor(null);
  }

  const loadOptions: DropdownOption[] = useMemo(
    () => loadChoices.map((choice) => ({
      value: choiceKey(choice),
      label: choice.tankGallons === null ? `${choice.label} · Tank details unavailable` : choice.label,
    })),
    [loadChoices],
  );
  function setSegmentValue(index: number, patch: Partial<SegmentInput>) {
    if (patch.choiceKey) setTankCorrected(false);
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
    gaugeOutcome,
    setGaugeOutcome,
    gallonsLeft,
    setGallonsLeft,
    carrierRateGpa,
    setCarrierRateGpa,
    oneRateConfirmed,
    setOneRateConfirmed,
    shortConfirmedFor,
    setShortConfirmedFor,
    tankCorrected,
  };
}

function useWorkEntryFields(restored: WorkEntrySnapshot | null) {
  const initial = restored ?? EMPTY_FIELDS;
  // Blank until the applicator taps Now or types it: a pass logged after spraying must not file the time the form opened.
  const [startedAt, setStartedAt] = useState(initial.startedAt);
  const [finishedAt, setFinishedAt] = useState(initial.finishedAt);
  const [startedNow, setStartedNow] = useState<TappedTime | null>(initial.startedNow);
  const [finishedNow, setFinishedNow] = useState<TappedTime | null>(initial.finishedNow);
  const [weather, setWeather] = useState<WorkEntryWeatherDraft>(initial.weather);
  const [notes, setNotes] = useState(initial.notes);
  const [pauseField, setPauseField] = useState(initial.pauseField);
  const [acresLeft, setAcresLeft] = useState(initial.acresLeft);
  const [resumeNote, setResumeNote] = useState(initial.resumeNote);
  const [restrictedUseValues, setRestrictedUseValues] = useState<Record<string, string>>(initial.restrictedUseValues);
  return {
    startedAt, setStartedAt, finishedAt, setFinishedAt, startedNow, setStartedNow, finishedNow, setFinishedNow, weather, setWeather,
    notes, setNotes, pauseField, setPauseField, acresLeft, setAcresLeft, resumeNote, setResumeNote, restrictedUseValues, setRestrictedUseValues,
  };
}

const EMPTY_FIELDS = {
  startedAt: '', finishedAt: '', startedNow: null as TappedTime | null, finishedNow: null as TappedTime | null,
  weather: { windSpeedMph: '', windDirection: '', temperatureF: '', humidityPercent: '' } as WorkEntryWeatherDraft,
  notes: '', pauseField: false, acresLeft: '', resumeNote: '', restrictedUseValues: {} as Record<string, string>,
};

// A whole field day and the next morning's catch-up (Sol r4: four hours could drop a shift's entry unseen).
const WORK_ENTRY_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The unsaved entry is written to this phone as it changes and when the form closes; a saved or discarded entry is
 * removed. Saved or discarded in another tab: this form starts over, so it cannot bring the entry back (Sol r5) and
 * later answers are kept again (Codex App on #3340). A save still in flight here finishes first.
 */
function useKeptDraft(draftKey: string, snapshot: WorkEntrySnapshot, plannedRate: number | null, saving: boolean, onClosedElsewhere: () => void) {
  const hasInput = !isBlankSnapshot(snapshot, plannedRate);
  const [closedElsewhere, setClosedElsewhere] = useState(false);
  const latest = useLatestRef({ snapshot, onClosedElsewhere });
  // Whether anything changed here since this form opened or sent its entry. An untouched copy is never written over
  // what another tab typed since, nor over an entry that has just been saved.
  const changed = useRef(false);
  const answers = JSON.stringify(snapshot);
  const unchangedAnswers = useRef(answers);
  useEffect(() => { if (answers !== unchangedAnswers.current) changed.current = true; }, [answers]);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storedDraftKey(draftKey) || event.newValue !== null) return;
      // The other tab cleared the draft it had sent; newer answers typed here stay.
      if (changed.current && event.oldValue !== null && !isDraftOf(event.oldValue, latest.current.snapshot)) return;
      setClosedElsewhere(true);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [draftKey, latest]);
  const { clearDraft, flushNow, flushLatest } = useFormDraft<WorkEntrySnapshot>(
    draftKey, hasInput && !closedElsewhere ? snapshot : undefined, WORK_ENTRY_DRAFT_TTL_MS,
  );
  // Erasing everything typed removes the kept copy, so reopening cannot bring the erased answers back. Clearing also
  // cancels a write still waiting when another tab closed the entry.
  useEffect(() => { if (!hasInput || closedElsewhere) clearDraft(); }, [hasInput, closedElsewhere, clearDraft]);
  useEffect(() => { if (closedElsewhere && !saving) latest.current.onClosedElsewhere(); }, [closedElsewhere, saving, latest]);
  useEffect(() => () => { if (changed.current) flushLatest(); }, [flushLatest]);
  return {
    drop: () => { changed.current = false; clearDraft(); },
    /** Before a send: the stored draft is exactly what is sent, or nothing when the phone refuses the write. */
    keepNow: () => {
      flushNow(snapshot);
      if (!holdsDraftOf(draftKey, snapshot)) clearDraft();
      unchangedAnswers.current = answers;
      changed.current = false;
    },
  };
}

interface WorkEntryFormProps {
  job: ApplicatorPhoneJob;
  /** The applicator's other open jobs: one tank can spray several of them (Mason 2026-12-07). */
  otherJobs: ApplicatorPhoneJob[];
  field: ApplicatorPhoneField;
  /** The job list with its saved entries: being read again, read, or unreadable (an older copy shows). */
  listState: ResourceState;
  onSaved: (fieldId: string) => void;
  onSavingChange: (saving: boolean) => void;
}

// Discard starts a fresh form; the unsaved entry is kept on this phone until it is saved or discarded.
export default function ApplicatorWorkEntryForm(props: WorkEntryFormProps) {
  const { job, field, listState, onSaved, onSavingChange } = props;
  const { profile } = useAuth();
  const place = `${profile?.id ?? 'signed-out'}:${job.id}:${field.fieldId}`;
  const draftKey = `applicator-phone:${place}`;
  const [generation, setGeneration] = useState(0);
  const save = useWorkEntrySave({ place, draftKey, onSaved: () => onSaved(field.fieldId), onSavingChange });
  if (save.locked) {
    return (
      <ApplicatorSentEntry
        save={save.locked}
        saving={save.saving}
        problem={save.failed?.key === save.locked.key ? save.failed.reason : null}
        listState={listState}
        savedEntries={job.entries.filter((entry) => entry.fieldId === field.fieldId)}
        onSendAgain={save.sendAgain}
        onDiscard={save.discard}
      />
    );
  }
  return (
    <WorkEntryForm
      key={generation}
      {...props}
      draftKey={draftKey}
      save={save}
      onDiscard={() => { save.forgetReturned(); setGeneration((value) => value + 1); }}
    />
  );
}

function finishAnswerOf(form: WorkEntrySnapshot): string {
  return JSON.stringify([form.segments[0]?.choiceKey, form.gaugeOutcome]);
}

// A refused finish stays explained on the form for as long as the same answer is on it; the toast is gone in seconds.
function refusedFinishMessage(failed: { form: WorkEntrySnapshot | null; error: unknown } | null, form: WorkEntrySnapshot): string | null {
  return failed?.form && finishAnswerOf(failed.form) === finishAnswerOf(form) ? finishRefusalMessage(failed.error) : null;
}

function WorkEntryForm({
  job,
  otherJobs,
  field,
  draftKey,
  save,
  onDiscard,
}: Omit<WorkEntryFormProps, 'listState' | 'onSaved' | 'onSavingChange'> & { draftKey: string; save: ReturnType<typeof useWorkEntrySave>; onDiscard: () => void }) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const { saving } = save;
  // Typed times mean wall-clock times in the zone the form opened in, even if the phone's zone changes while it is open.
  const [entryZone] = useState(phoneTimeZone);
  const applicatorId = profile?.id ?? '';
  const { draft: storedDraft } = useFormDraft<object>(draftKey, undefined, WORK_ENTRY_DRAFT_TTL_MS);
  const [{ snapshot: restored, timesCleared }] = useState(() => {
    const kept = readWorkEntrySnapshot(save.returned ?? storedDraft);
    return kept ? forPhoneZone(kept, phoneTimeZone()) : { snapshot: null, timesCleared: false };
  });
  const {
    startedAt, setStartedAt, finishedAt, setFinishedAt, startedNow, setStartedNow, finishedNow, setFinishedNow, weather, setWeather,
    notes, setNotes, pauseField, setPauseField, acresLeft, setAcresLeft, resumeNote, setResumeNote, restrictedUseValues, setRestrictedUseValues,
  } = useWorkEntryFields(restored);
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
  const crew = useActiveCrewSelection(crewChoices, loadsState === 'ready', toast, restored);
  const {
    segments,
    setSegmentValue,
    loadOptions,
    gaugeOutcome,
    setGaugeOutcome,
    gallonsLeft,
    setGallonsLeft,
    carrierRateGpa,
    setCarrierRateGpa,
    oneRateConfirmed,
    setOneRateConfirmed,
    shortConfirmedFor,
    setShortConfirmedFor,
    tankCorrected,
  } = useWorkEntryTank(job.carrierRateGpa, loadChoices, restored);

  // Confirmation ticks are left out on purpose: a restored entry is checked again before it is saved.
  const snapshot: WorkEntrySnapshot = {
    startedAt, finishedAt, startedNow, finishedNow, weather, notes, pauseField, acresLeft, resumeNote, restrictedUseValues,
    crewMemberIds: crew.rawIds, noCrew: crew.noCrew, segments, gaugeOutcome, gallonsLeft, carrierRateGpa, timeZone: entryZone,
  };
  const keptDraft = useKeptDraft(draftKey, snapshot, job.carrierRateGpa, saving, () => {
    toast('warning', 'This entry was saved or discarded in another tab, so this form started over.');
    onDiscard();
  });

  const draft = workEntryDraftOf(snapshot, {
    jobId: job.id, fieldId: field.fieldId, applicatorId, loadChoices, restrictedFields, crewMemberIds: crew.ids,
  });
  const acreageChecks = useWorkEntryAcreageChecks(field, segments[0].acres, pauseField);
  const { finishAlreadyRecorded, finishMessage, tankSizeProblem, mixedAt, overTank, shortTank, shortKey } =
    workEntryTankChecks(draft, [job, ...otherJobs], segments);

  // Until a start time is entered, the same-day warning checks today.
  const sprayDate = centralSprayDate(instantOf(startedAt, startedNow)?.toISOString() ?? localDateTimeValue(new Date()));
  const matchingEntries = useMemo(
    () => savedEntries.filter((entry) => entry.sprayDateCentral === sprayDate),
    [savedEntries, sprayDate],
  );
  const { proposalLabel, proposalNote } = proposalText(field, nextLoadProposal, draft.pause);
  const timing = timingProblem(draft, mixedAt);
  const missingAnswer = firstMissingAnswer({
    startedAt,
    timingProblem: timing,
    loadsState,
    segments,
    loadChoices,
    abovePlanConfirmed: acreageChecks.abovePlanReady,
    tankSizeProblem,
    crewAnswered: crew.answered,
    carrierRateGpa,
    oneRateConfirmed,
    gaugeOutcome,
    gaugeReady: isGaugeReady(gaugeOutcome, gallonsLeft, finishAlreadyRecorded),
    finishAlreadyRecorded,
    overTank: overTank !== null,
    shortConfirmed: shortKey === null || shortKey === shortConfirmedFor,
    restrictedState,
    pauseReady: isPauseReady(pauseField, acresLeft),
    unfinishedConfirmed: acreageChecks.unfinishedReady,
    signedIn: Boolean(applicatorId),
  });
  // One tank per entry (Mason 2026-12-07): firstMissingAnswer names what is missing on the one segment.
  const canSave = missingAnswer === null && areSegmentsReady(segments, loadChoices) && !saving;

  function saveEntry() {
    if (!canSave) return;
    keptDraft.keepNow();
    save.sendFirst({
      form: snapshot,
      // Typed times are pinned to their exact moment, so a resend sends the same moment as the first try.
      sent: { ...draft, startedNow: pinnedTime(startedAt, startedNow), finishedNow: pinnedTime(finishedAt, finishedNow) },
      names: Object.fromEntries([
        ...loadChoices.filter((choice) => choiceKey(choice) === segments[0].choiceKey).map((choice) => [choice.loadId, choice.label]),
        ...crewChoices.map((member) => [member.id, [member.name, member.detail].filter(Boolean).join(' · ')]),
        ...restrictedFields.map((prompt) => [prompt.promptId, prompt.label]),
      ]),
    });
  }

  return (
    <div className="pb-28">
      {/* Locked while a save is in flight, so what was sent is what the screen shows. */}
      <fieldset disabled={saving} className="m-0 min-w-0 space-y-4 border-0 p-0">
      {restored !== null && <RestoredDraftNotice onDiscard={() => { keptDraft.drop(); onDiscard(); }} />}
      <KeptEntryChanges timesCleared={timesCleared} tankCorrected={tankCorrected} />
      <WorkEntryTimingSection
        field={field}
        startedAt={startedAt}
        finishedAt={finishedAt}
        // A typed time forgets the tapped moment, so retyping the same clock time means what was typed.
        onStartedAtChange={(value) => { setStartedNow(null); setStartedAt(value); }}
        onFinishedAtChange={(value) => { setFinishedNow(null); setFinishedAt(value); }}
        onStartedAtNow={() => { const now = nowTime(); setStartedNow(now); setStartedAt(now.local); }}
        onFinishedAtNow={() => { const now = nowTime(); setFinishedNow(now); setFinishedAt(now.local); }}
      />
      <LoadSegmentsSection
        segments={segments}
        loadOptions={loadOptions}
        loadsState={loadsState}
        onRetryLoads={retryLoads}
        onSegmentChange={setSegmentValue}
      />
      <EntryConfirmationNotice {...acreageChecks.abovePlan} label="I confirm I sprayed this many acres." />
      <EntryProblemNotice message={tankSizeProblem} />
      <EntryProblemNotice message={timing} />
      <CrewSection
        choices={crewChoices}
        selected={crew.ids}
        noCrew={crew.noCrew}
        onToggle={crew.toggleMember}
        onNoCrewChange={crew.changeNoCrew}
      />
      <GaugeSection
        gaugeOutcome={gaugeOutcome}
        finishAlreadyRecorded={finishAlreadyRecorded}
        finishMessage={finishMessage}
        gallonsLeft={gallonsLeft}
        carrierRateGpa={carrierRateGpa}
        plannedRateGpa={job.carrierRateGpa}
        oneRateConfirmation={oneRateConfirmed}
        onGaugeOutcomeChange={setGaugeOutcome}
        onGallonsLeftChange={setGallonsLeft}
        onCarrierRateChange={(value) => { setCarrierRateGpa(value); setOneRateConfirmed(false); }}
        onOneRateConfirmedChange={setOneRateConfirmed}
      />
      <EntryProblemNotice message={refusedFinishMessage(save.failed, snapshot)} />
      <EntryProblemNotice message={overTank} />
      <EntryConfirmationNotice
        message={shortTank}
        label="The gallons left are right; this tank also sprayed work not saved here."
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
      <EntryConfirmationNotice {...acreageChecks.unfinished} label="I confirm the field is finished." />
      <NextLoadProposalSection proposalLabel={proposalLabel} proposalNote={proposalNote} />
      <SavedWorkEntriesSection entries={savedEntries} matchingEntries={matchingEntries} sprayDate={sprayDate} />
      </fieldset>
      <WorkEntrySaveAction canSave={canSave} saving={saving} hint={missingAnswer} notice={save.unkept ? UNKEPT_NOTICE : null} onSave={saveEntry} />
    </div>
  );
}
