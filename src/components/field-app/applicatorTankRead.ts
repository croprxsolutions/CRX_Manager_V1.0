import { Sentry } from '../../lib/sentry';
import { fieldLoadSizeRefusalMessage, loadFieldLoad, type FieldLoad, type MixInput } from './mixerTabletApi';

export interface TankSize {
  /** Gallons the tank held (mixed plus carried in). Null means the tank data could not be checked. */
  tankGallons: number | null;
  /** Null on a readable tank means no finish has been recorded. */
  savedLeftoverGallons: number | null;
  tankSizeProblem?: string;
  /** Whether the saved finish was recorded for the mix the tank holds now, and what it was. Missing when the database does not say. */
  savedFinish?: { current: boolean; words: string };
}

const TANK_SIZE_READ_PROBLEM = "Couldn't read this tank's size. Tap Reload loads above, or tell the office if it keeps failing.";
const TANK_FINISH_READ_PROBLEM = "Couldn't read this tank's saved finish. Tap Reload loads above, or tell the office if it keeps failing.";
const SAVED_TANK_FINISH_MESSAGE = "This tank's finish is already recorded. Answer Load not finished yet. If the office corrected this tank, ask them to record its finish.";
const CURRENT_TANK_FINISH_MESSAGE = "This tank's finish is already recorded. Answer Load not finished yet.";
export const UNREADABLE_TANK = { tankGallons: null, savedLeftoverGallons: null };

/** Names one product row of one mix, the same way from both reads of a tank. */
export const mixRowKey = (revisionId: unknown, row: object) => {
  const { product_id, amount, unit, rate_per_acre } = row as Partial<MixInput>;
  return JSON.stringify([revisionId, product_id, amount, unit, rate_per_acre ?? null]);
};

/** The rows tied to no job: added at the tank, so their amount is for the whole tank and not for one job's part. One that reads the same
 *  as this job's own row of that mix is left out: the phone's list cannot tell which of the two it holds. */
const addedRows = (load: FieldLoad, jobId: string) => new Set((load.revisions ?? []).flatMap((revision) => {
  const keys = (job: string | null) => (revision.inputs ?? []).filter((row) => row.originating_job_id === job).map((row) => mixRowKey(revision.revision_id, row));
  const planned = new Set(keys(jobId));
  return keys(null).filter((key) => !planned.has(key));
}));

export function getTankSizeProblem(tank: TankSize | undefined): string | null {
  return tank?.tankGallons === null ? tank.tankSizeProblem ?? TANK_SIZE_READ_PROBLEM : null;
}

function isGallons(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** The tank was corrected after its finish was recorded, so the finish can be recorded again. */
export function isFinishOutOfDate(tank: TankSize | undefined): boolean {
  return typeof tank?.savedLeftoverGallons === 'number' && tank.savedFinish?.current === false;
}

/** A saved finish that stands: only "Load not finished yet" can be answered. */
export function isFinishRecorded(tank: TankSize | undefined): boolean {
  return typeof tank?.savedLeftoverGallons === 'number' && !isFinishOutOfDate(tank);
}

/** What to say about the tank's saved finish; null when it has none. */
export function savedFinishMessage(tank: TankSize | undefined): string | null {
  if (typeof tank?.savedLeftoverGallons !== 'number') return null;
  if (!tank.savedFinish) return SAVED_TANK_FINISH_MESSAGE;
  if (tank.savedFinish.current) return CURRENT_TANK_FINISH_MESSAGE;
  return `This tank's mix was corrected after its finish was recorded (${tank.savedFinish.words}). Record its finish again, or answer Load not finished yet.`;
}

function finishWords({ leftover_disposition: disposition, leftover_gallons: gallons }: FieldLoad): string {
  if (disposition === 'carried') return `${gallons} gallons left, staying in the tank`;
  if (disposition === 'to_tote') return `${gallons} gallons left, moved to a tote`;
  return disposition === 'none' ? 'nothing left, dry load' : 'ran dry';
}

// The paired fields mark the gauge reading even while the load's status is still confirmed.
// A correction changes a tank's products, not its gallons, so an out-of-date reading still counts toward the tank limit
// until a new finish takes its place.
function savedFinishGallons({ leftover_disposition: disposition, leftover_gallons: gallons }: FieldLoad) {
  if (disposition === null && gallons === null) return null;
  if (!isGallons(gallons)) return undefined;
  if (disposition === 'carried' || disposition === 'to_tote') return gallons > 0 ? gallons : undefined;
  if ((disposition === 'ran_dry' || disposition === 'none') && gallons === 0) return 0;
  return undefined;
}

class UnreadableTankFinishError extends Error {}

/** `added` is missing when the tank could not be read. */
type TankRead = { size: TankSize; added?: Set<string> };

async function readTank(loadId: string, jobId: string): Promise<TankRead> {
  try {
    const load = await loadFieldLoad(loadId);
    const { finished_gallons: mixed, carried_in_gallons: carriedIn } = load;
    if (!isGallons(mixed) || !isGallons(carriedIn) || !Number.isFinite(mixed + carriedIn)) {
      throw new Error('Invalid field load gallons');
    }
    const savedLeftoverGallons = savedFinishGallons(load);
    if (savedLeftoverGallons === undefined) throw new UnreadableTankFinishError('Invalid saved field load finish');
    const current: unknown = load.leftover_is_current;
    const savedFinish = savedLeftoverGallons !== null && typeof current === 'boolean' ? { current, words: finishWords(load) } : undefined;
    return { size: { tankGallons: mixed + carriedIn, savedLeftoverGallons, savedFinish }, added: addedRows(load, jobId) };
  } catch (error) {
    const refusal = fieldLoadSizeRefusalMessage(error);
    if (refusal === null) {
      Sentry.captureException(error, { tags: { source: 'fetch', action: 'applicator_phone_tank_gallons' } });
    }
    const readProblem = error instanceof UnreadableTankFinishError ? TANK_FINISH_READ_PROBLEM : TANK_SIZE_READ_PROBLEM;
    return { size: { ...UNREADABLE_TANK, tankSizeProblem: refusal ?? readProblem } };
  }
}

// Keep each read failure with its tank so other tanks can still be used.
export async function loadTankSizes(loadIds: string[], jobId: string): Promise<Map<string, TankRead>> {
  const tanks = await Promise.all(loadIds.map(async (loadId) => [loadId, await readTank(loadId, jobId)] as const));
  return new Map(tanks);
}
