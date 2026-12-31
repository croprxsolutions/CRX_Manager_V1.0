// Changes one pass, or adds a missed one, on a closed job whose correction is open. The database decides who may and keeps
// the rules; Finish files the spray record again. Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Button from '../ui/Button';
import DatePicker from '../ui/DatePicker';
import Dropdown from '../ui/Dropdown';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import { todayInBusinessTz } from '../../lib/dateUtils';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { tankCode } from '../field-app/tankCode';
import { when, type FieldJobUsage } from './fieldJobUsageModel';
import { canBeFiled, emptyPassForm, formFromPass, passNotes, passPayload, passProblem, sameForm, type JobTank, type PassForm, type WeatherForm } from './fieldPassDraft';
import type { FieldWorkDetails } from './fieldWorkDetails';
import type { FieldJobWork, FieldWorkField, FieldWorkPass } from './fieldWorkReviewModel';
import { loadPassPeople, type PassPeople, type PassPerson } from './passPeople';
import { addPassScope, replyOf, type Ok, type Send } from './useFieldWork';

interface FieldPassEditorProps {
  jobId: string;
  /** The pass to change; null adds a missed one. */
  pass: FieldWorkPass | null;
  /** The correction the form was opened in: the database refuses a save into any other. */
  correctionId: string;
  work: FieldJobWork;
  /** null when the last read failed: the form then waits, with what was typed. */
  details: FieldWorkDetails | null;
  usage: FieldJobUsage | null;
  applicators: { id: string; full_name?: string | null }[];
  vehicles: { id: string; vehicle_name?: string | null }[];
  /** Null marks a field that shares its name with another and cannot be told apart. */
  fieldLabels: Map<string, string | null>;
  busy: boolean;
  send: Send;
  onClose: () => void;
}

type Change = (change: Partial<PassForm>) => void;
interface PartProps { form: PassForm; change: Change; busy: boolean }
type People = PassPeople | 'loading' | 'failed';

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-3 border-t border-gray-100 pt-3">
      <legend className="float-left mb-2 w-full font-medium text-nav-dark">{title}</legend>
      <div className="clear-both space-y-3">{children}</div>
    </fieldset>
  );
}

const personLabel = (person: PassPerson) => [person.name, person.detail].filter(Boolean).join(' · ');

/** Everyone a missed pass can name, former staff included. */
function usePassPeople(needed: boolean): [People, () => void] {
  const [people, setPeople] = useState<People>('loading');
  // Only the newest read may set the list.
  const latest = useRef(0);
  const load = useCallback(() => {
    const mine = ++latest.current;
    const set = (read: People) => { if (mine === latest.current) setPeople(read); };
    set('loading');
    loadPassPeople().then(set, () => set('failed'));
  }, []);
  useEffect(() => { if (needed) load(); }, [needed, load]);
  return [people, load];
}

/** Who and where: fixed on a saved pass, chosen on a missed one. */
function WhereParts({ form, change, busy, work, fieldLabels, people, onRetry }: PartProps & Pick<FieldPassEditorProps, 'work' | 'fieldLabels'> & { people: People; onRetry: () => void }) {
  const fields = work.fields.filter((f) => fieldLabels.get(f.field_id)).map((f) => ({ value: f.field_id, label: fieldLabels.get(f.field_id) ?? f.field_name }));
  const hidden = work.fields.length - fields.length;
  const sprayers = typeof people === 'object' ? people.applicators.map((a) => ({ value: a.id, label: personLabel(a) })) : [];
  return (
    <>
      <Dropdown label="Field" value={form.fieldId || null} onChange={(fieldId) => change({ fieldId, answers: {} })} options={fields} placeholder="Choose a field" disabled={busy}
        helper={hidden > 0 ? 'A field that shares its name with another is not listed. Close this and press Refresh.' : 'The fields on this job.'} />
      <Dropdown label="Applicator" value={form.applicatorId || null} onChange={(applicatorId) => change({ applicatorId })} options={sprayers} placeholder={people === 'loading' ? 'Loading...' : 'Choose who sprayed it'} disabled={busy || typeof people !== 'object'} />
      {people === 'failed' && (
        <p role="alert" className="text-sm text-red-700">
          The list of people could not load, so nobody can be chosen yet.{' '}
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRetry}>Try again</Button>
        </p>
      )}
    </>
  );
}

function TankParts({ form, change, busy, tanks, unread, vehicles }: PartProps & Pick<FieldPassEditorProps, 'vehicles'> & { tanks: Map<string, JobTank>; unread: boolean }) {
  const label = (id: string) => {
    const tank = tanks.get(id);
    const rig = vehicles.find((v) => v.id === tank?.vehicleId)?.vehicle_name;
    return [tankCode(id), rig, tank && `mixed ${when(tank.confirmedAt)}`].filter(Boolean).join(' · ');
  };
  const filable = [...tanks.values()].filter(canBeFiled);
  const hidden = tanks.size - filable.length;
  const choices = filable.sort((a, b) => a.confirmedAt.localeCompare(b.confirmedAt)).map((tank) => ({ value: tank.loadId, label: label(tank.loadId) }));
  const setTank = (index: number, next: Partial<PassForm['tanks'][number]>) =>
    change({ tanks: form.tanks.map((tank, i) => (i === index ? { ...tank, ...next } : tank)) });
  return form.tanks.map((tank, index) => (
    <div key={index} className="space-y-3">
      {/* A tank the pass was logged from stays: a pass from another tank is removed and added again. */}
      {tank.sprayed
        ? <p className="text-sm text-nav-dark">{label(tank.loadId)}</p>
        : <Dropdown label="Tank" value={tank.loadId || null} onChange={(loadId) => setTank(index, { loadId })} options={choices} placeholder="Choose the tank it came from" disabled={busy}
            helper={unread ? 'Some of this job\'s tanks could not be read. Close this and press Refresh to see them all.' : hidden > 0 ? `The tanks mixed for this job. Not listed, because a pass from them cannot be filed: ${hidden}.` : choices.length === 0 ? 'No tank could be read for this job.' : 'The tanks mixed for this job.'} />}
      <Input id={`pass-acres-${index}`} label={form.tanks.length > 1 ? `Acres from ${tankCode(tank.loadId)}` : 'Acres sprayed'} inputMode="decimal" autoComplete="off"
        value={tank.acres} disabled={busy} onChange={(e) => setTank(index, { acres: e.target.value })} />
    </div>
  ));
}

function TimeParts({ form, change, busy }: PartProps) {
  const today = todayInBusinessTz();
  // The finish day follows the start day until it is set apart (a pass that ran past midnight).
  const setStartDay = (startDay: string | null) => change({ startDay, ...(form.endDay === form.startDay ? { endDay: startDay } : {}) });
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <DatePicker label="Start day" value={form.startDay} onChange={setStartDay} maxValue={today} disabled={busy} />
      <Input id="pass-start-time" label="Start time (Central)" value={form.startTime} disabled={busy} placeholder="9:30 AM" autoComplete="off" onChange={(e) => change({ startTime: e.target.value })} />
      <DatePicker label="Finish day" value={form.endDay} onChange={(endDay) => change({ endDay })} maxValue={today} disabled={busy} />
      <Input id="pass-end-time" label="Finish time (Central)" value={form.endTime} disabled={busy} placeholder="11:15 AM" autoComplete="off" onChange={(e) => change({ endTime: e.target.value })} />
    </div>
  );
}

function WeatherParts({ form, change, busy, end }: PartProps & { end: 'weather' | 'endWeather' }) {
  const box = (key: keyof WeatherForm, label: string, numeric = true) => (
    <Input id={`pass-${end}-${key}`} label={label} value={form[end][key]} disabled={busy} autoComplete="off"
      {...(numeric ? { inputMode: 'decimal' as const } : {})}
      onChange={(e) => change({ [end]: { ...form[end], [key]: e.target.value } })} />
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      {box('wind_mph', 'Wind speed (mph)')}
      {box('wind_direction', 'Wind direction', false)}
      {box('temp_f', 'Temperature (°F)')}
      {box('humidity_pct', 'Humidity (%)')}
    </div>
  );
}

function CrewParts({ form, change, busy, people }: PartProps & { people: People }) {
  if (people === 'failed') return <p className="text-sm text-secondary">The ground crew list could not load.</p>;
  if (people === 'loading') return <p className="text-sm text-secondary">Loading the ground crew...</p>;
  if (people.crew.length === 0) return <p className="text-sm text-secondary">No ground crew members are set up.</p>;
  const toggle = (id: string) => change({ crewIds: form.crewIds.includes(id) ? form.crewIds.filter((x) => x !== id) : [...form.crewIds, id] });
  return people.crew.map((member) => (
    <label key={member.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-nav-dark">
      <input type="checkbox" checked={form.crewIds.includes(member.id)} disabled={busy} onChange={() => toggle(member.id)} className="h-5 w-5 shrink-0 accent-crx-green" />
      <span>{member.name}{member.detail && <span className="text-secondary"> · {member.detail}</span>}</span>
    </label>
  ));
}

/** What only a missed pass needs typed; a saved pass keeps its own. */
function MissedPassParts({ form, change, busy, field, people }: PartProps & { field: FieldWorkField | undefined; people: People }) {
  const prompts = field?.rup_prompts ?? [];
  return (
    <>
      <Part title="Ground crew (if any)"><CrewParts form={form} change={change} busy={busy} people={people} /></Part>
      {prompts.length > 0 && (
        <Part title="Restricted-use questions">
          <p className="text-sm text-secondary">Answer these when a restricted-use product was sprayed.</p>
          {prompts.map((prompt) => (
            <Input key={prompt.prompt_id} id={`pass-answer-${prompt.prompt_id}`} label={prompt.label ?? 'Question'} value={form.answers[prompt.prompt_id] ?? ''} disabled={busy}
              onChange={(e) => change({ answers: { ...form.answers, [prompt.prompt_id]: e.target.value } })} />
          ))}
        </Part>
      )}
      <Part title="Note (if any)">
        <Input id="pass-note" aria-label="Note" value={form.note} disabled={busy} onChange={(e) => change({ note: e.target.value })} />
      </Part>
    </>
  );
}

const NO_TANKS: Map<string, JobTank> = new Map();

/** The pass's own words: what it is, and the buttons. */
function passWords(pass: FieldWorkPass | null, { applicators, fieldLabels }: Pick<FieldPassEditorProps, 'applicators' | 'fieldLabels'>) {
  if (!pass) return { title: 'Add a missed pass', subtitle: 'A pass the crew sprayed on this job but never logged.', save: 'Add pass', saved: 'Pass added.' };
  const where = fieldLabels.get(pass.field.field_id ?? '') ?? pass.field.field_name;
  const who = applicators.find((a) => a.id === pass.applicator_id)?.full_name;
  return { title: 'Edit pass', subtitle: [where, who].filter(Boolean).join(' · '), save: 'Save pass', saved: 'Pass changed.' };
}

/** Worth knowing before saving; none of these stops it. */
function Notes({ notes }: { notes: string[] }) {
  return (
    <div aria-live="polite">
      {notes.length > 0 && <ul className="list-disc space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 pl-7 text-sm text-nav-dark">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
    </div>
  );
}

export default function FieldPassEditor({ jobId, pass, correctionId, work, details, usage, applicators, vehicles, fieldLabels, busy, send, onClose }: FieldPassEditorProps) {
  const [initial] = useState<PassForm>(() => (pass ? formFromPass(pass) : emptyPassForm()));
  const [form, setForm] = useState(initial);
  const change: Change = (next) => setForm((now) => ({ ...now, ...next }));
  const [people, loadPeople] = usePassPeople(!pass);
  const tanks = details?.tanks ?? NO_TANKS;
  const [opened] = useState(tanks);
  const source = { pass, tanks, opened };
  // What was sent for the form as it stands. Without an answer the same request goes again, whatever was read since or could
  // not be read; an answer or a change makes a new one.
  const [sent, setSent] = useState<{ form: PassForm; body: ReturnType<typeof passPayload> } | null>(null);
  const waiting = sent?.form === form ? sent : null;
  const problem = waiting ? null : passProblem(form, source);
  const unchanged = sameForm(form, initial);
  const notes = passNotes(form, source, { fields: work.fields, passes: work.passes, invoiced: usage?.invoiced ?? work.status === 'invoiced',
    correctionEnded: usage !== null && usage.open_correction_id !== correctionId });
  const field = work.fields.find((f) => f.field_id === form.fieldId);
  const words = passWords(pass, { applicators, fieldLabels });

  const save = () => {
    if (problem || unchanged) return;
    // Always the version the form was opened on: sent again after a lost reply it returns the first result, and it can never
    // replace what someone else saved meanwhile.
    // An answer goes only while its question is on the screen: one retired since would be refused with nothing left to change.
    const asked = new Set((field?.rup_prompts ?? []).map((prompt) => prompt.prompt_id));
    const answers = Object.fromEntries(Object.entries(form.answers).filter(([id]) => asked.has(id)));
    const body = waiting?.body ?? passPayload({ ...form, answers }, source, correctionId);
    setSent({ form, body });
    void send('save_field_work_pass', async (key) => { const r = await supabaseUntyped.rpc('save_field_work_pass',
      { p_job_id: jobId, p_pass: body, p_record_id: pass?.record_id ?? null, p_expected_version: pass?.entry_version ?? null, p_load_finished: null, p_idempotency_key: key });
      if (isDefinitiveRpcRejection(r.error)) setSent(null);
      replyOf(r); return assertRpcResult<Ok>(r.data, 'save_field_work_pass'); },
      // A missed pass keeps one key until it is saved: after a lost reply, a changed copy is refused instead of added beside it.
      pass ? ['save_field_work_pass', jobId, pass.record_id, pass.entry_version, body] : addPassScope(jobId),
      words.saved).then((ok) => { if (ok) onClose(); });
  };
  const parts = { form, change, busy };
  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} closeDisabled={busy} maxWidth="max-w-2xl"
      title={words.title} subtitle={words.subtitle}
      footer={(
        <div className="flex flex-wrap items-center justify-end gap-2">
          {/* Beside the button it holds back, so it shows wherever the form is scrolled to. */}
          <p id="pass-save-hint" aria-live="polite" className="mr-auto text-sm text-red-700">{unchanged ? '' : problem}</p>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || unchanged || problem !== null} loading={busy} onClick={save} aria-describedby="pass-save-hint">{words.save}</Button>
        </div>
      )}>
      <div className="phone-touch space-y-4">
        {!pass && <WhereParts {...parts} work={work} fieldLabels={fieldLabels} people={people} onRetry={loadPeople} />}
        <TankParts {...parts} tanks={tanks} unread={details?.someTanksUnread ?? false} vehicles={vehicles} />
        <Input id="pass-rate" label="Gallons per acre" inputMode="decimal" autoComplete="off" value={form.rate} disabled={busy} onChange={(e) => change({ rate: e.target.value })} />
        <TimeParts {...parts} />
        <Notes notes={notes} />
        <Input id="pass-acres-left" label="Acres the crew said were left (if any)" inputMode="decimal" autoComplete="off" value={form.acresLeft} disabled={busy} onChange={(e) => change({ acresLeft: e.target.value })} />
        <Part title="Weather at the start"><WeatherParts {...parts} end="weather" /></Part>
        <Part title="Weather at the finish"><WeatherParts {...parts} end="endWeather" /></Part>
        {!pass && <MissedPassParts {...parts} field={field} people={people} />}
      </div>
    </Modal>
  );
}
