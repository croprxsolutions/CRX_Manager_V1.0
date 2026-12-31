import { useEffect, useRef } from 'react';
import { Send } from 'lucide-react';
import Button from '../ui/Button';
import type { ApplicatorWorkEntrySummary, WorkEntryGaugeDraft } from './applicatorPhoneApi';
import type { ResourceState, TappedTime } from './applicatorPhoneFormUtils';
import { UNKEPT_NOTICE, type UnansweredSave } from './applicatorWorkEntryRetry';
import { EntryProblemNotice, SavedWorkEntriesSection } from './ApplicatorWorkEntrySections';

function timeWords(time: TappedTime | null): string {
  return time ? new Date(time.iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Not entered';
}

function finishWords(gauge: WorkEntryGaugeDraft | null): string {
  if (!gauge) return 'Load not finished yet';
  if (gauge.disposition === 'ran_dry') return 'Ran dry';
  return `${gauge.gallonsLeft} gallons left, ${gauge.disposition === 'carried' ? 'staying in the tank' : 'moved to a tote'}`;
}

/** The answers as they were sent, in form order. Names come from the entry, so nothing depends on today's lists. */
function sentAnswers({ sent, names }: UnansweredSave): [string, string][] {
  const [tank] = sent.segments;
  const { weather, pause } = sent;
  const optional: [string, string][] = [
    ['Wind speed (mph)', weather.windSpeedMph],
    ['Wind direction', weather.windDirection],
    ['Temperature (°F)', weather.temperatureF],
    ['Humidity (%)', weather.humidityPercent],
    ...Object.entries(sent.restrictedUseValues).map(([id, value]): [string, string] => [names[id] || 'Restricted-use answer', value]),
    ['Notes', sent.notes],
    ['Acres left', pause?.acresLeft ?? ''],
    ['Resume note', pause?.resumeNote ?? ''],
  ];
  return [
    ['Start time', timeWords(sent.startedNow)],
    ['Finish time', timeWords(sent.finishedNow)],
    ['Tank', names[tank.loadId] || 'Name not kept'],
    ['Acres', tank.acres],
    ['Crew', sent.crewMemberIds.map((id) => names[id] || 'Name not kept').join(', ') || 'No ground crew'],
    ['Gallons per acre', sent.carrierRateGpa],
    ['When this load finished', finishWords(sent.gauge)],
    ...optional.filter(([, value]) => value.trim() !== ''),
  ];
}

/** Takes the form's place while a save has no answer: what was sent, to send again or discard, and nothing to change. */
export default function ApplicatorSentEntry({ save, saving, problem, listState, savedEntries, onSendAgain, onDiscard }: {
  save: UnansweredSave;
  saving: boolean;
  /** Why the last try did not settle it. */
  problem: string | null;
  /** Discard waits for this list, so nobody decides on one read before the save. */
  listState: ResourceState;
  savedEntries: ApplicatorWorkEntrySummary[];
  onSendAgain: (save: UnansweredSave) => void;
  onDiscard: (save: UnansweredSave) => void;
}) {
  // The Save button that was tapped is gone, so the reader (and the screen) moves to what happened.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, [save.key]);
  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800" aria-labelledby="sent-entry-notice">
        <h2 id="sent-entry-notice" ref={headingRef} tabIndex={-1} className="font-heading text-xl font-bold focus:outline-none">This entry may already be saved.</h2>
        <p>It was sent and no answer came back. Send it again to be sure: it will not be saved twice.</p>
        {save.unkept && <p className="font-bold">{UNKEPT_NOTICE}</p>}
        <EntryProblemNotice message={problem} />
        <Button className="h-14 w-full font-heading text-lg font-bold" icon={<Send className="h-5 w-5" aria-hidden="true" />} loading={saving} onClick={() => onSendAgain(save)}>Send again</Button>
        <p>Before you discard it, check Saved work entries below. Discard only clears this phone: it does not remove a saved entry, and an entry that was not saved is lost.</p>
        {listState === 'loading' && <p role="status">Reading Saved work entries again. You can discard after that.</p>}
        {listState === 'failed' && <p role="status" className="font-bold">Saved work entries could not be read again, so the list below may be out of date.</p>}
        <Button variant="secondary" className="min-h-11 w-full" disabled={saving || listState === 'loading'} onClick={() => onDiscard(save)}>Discard</Button>
      </section>
      <section className="rounded-xl border border-gray-200 bg-white p-4" aria-labelledby="sent-answers-heading">
        <h2 id="sent-answers-heading" className="mb-2 font-heading text-xl font-bold text-nav-dark">Entry as sent</h2>
        <dl className="divide-y divide-gray-100">
          {sentAnswers(save).map(([label, value], index) => (
            <div key={`${label}-${index + 1}`} className="py-2">
              <dt className="text-sm text-secondary">{label}</dt>
              <dd className="whitespace-pre-wrap break-words text-base text-nav-dark">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <SavedWorkEntriesSection entries={savedEntries} matchingEntries={[]} sprayDate={null} />
    </div>
  );
}
