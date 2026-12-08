import { Sentry } from '../../lib/sentry';
import { fieldLoadSizeRefusalMessage, loadFieldLoad, type FieldLoad } from './mixerTabletApi';

export interface TankSize {
  /** Gallons the tank held (mixed plus carried in). Null means the tank data could not be checked. */
  tankGallons: number | null;
  /** Null on a readable tank means no finish has been recorded. */
  savedLeftoverGallons: number | null;
  tankSizeProblem?: string;
}

const TANK_SIZE_READ_PROBLEM = "Couldn't read this tank's size. Tap Reload loads above, or tell the office if it keeps failing.";
const TANK_FINISH_READ_PROBLEM = "Couldn't read this tank's saved finish. Tap Reload loads above, or tell the office if it keeps failing.";
export const SAVED_TANK_FINISH_MESSAGE = "This tank's finish is already recorded. Answer Load not finished yet. If the office corrected this tank, ask them to record its finish.";
export const UNREADABLE_TANK = { tankGallons: null, savedLeftoverGallons: null };

export function getTankSizeProblem(tank: TankSize | undefined): string | null {
  return tank?.tankGallons === null ? tank.tankSizeProblem ?? TANK_SIZE_READ_PROBLEM : null;
}

function isGallons(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// The paired fields mark the gauge reading even while the load's status is still confirmed.
// shortcut: get_field_load omits leftover_recorded_revision_id, so the phone cannot tell which mix the finish belongs to.
// After an office correction, the old reading still counts toward the tank limit and the phone offers only
// "Load not finished yet" until the office or mixer records the current finish. Expose the revision ID to tell the readings apart.
function savedFinishGallons({ leftover_disposition: disposition, leftover_gallons: gallons }: FieldLoad) {
  if (disposition === null && gallons === null) return null;
  if (!isGallons(gallons)) return undefined;
  if (disposition === 'carried' || disposition === 'to_tote') return gallons > 0 ? gallons : undefined;
  if ((disposition === 'ran_dry' || disposition === 'none') && gallons === 0) return 0;
  return undefined;
}

class UnreadableTankFinishError extends Error {}

async function readTank(loadId: string): Promise<TankSize> {
  try {
    const load = await loadFieldLoad(loadId);
    const { finished_gallons: mixed, carried_in_gallons: carriedIn } = load;
    if (!isGallons(mixed) || !isGallons(carriedIn) || !Number.isFinite(mixed + carriedIn)) {
      throw new Error('Invalid field load gallons');
    }
    const savedLeftoverGallons = savedFinishGallons(load);
    if (savedLeftoverGallons === undefined) throw new UnreadableTankFinishError('Invalid saved field load finish');
    return { tankGallons: mixed + carriedIn, savedLeftoverGallons };
  } catch (error) {
    const refusal = fieldLoadSizeRefusalMessage(error);
    if (refusal === null) {
      Sentry.captureException(error, { tags: { source: 'fetch', action: 'applicator_phone_tank_gallons' } });
    }
    const readProblem = error instanceof UnreadableTankFinishError ? TANK_FINISH_READ_PROBLEM : TANK_SIZE_READ_PROBLEM;
    return { ...UNREADABLE_TANK, tankSizeProblem: refusal ?? readProblem };
  }
}

// Keep each read failure with its tank so other tanks can still be used.
export async function loadTankSizes(loadIds: string[]): Promise<Map<string, TankSize>> {
  const tanks = await Promise.all(loadIds.map(async (loadId) => [loadId, await readTank(loadId)] as const));
  return new Map(tanks);
}
