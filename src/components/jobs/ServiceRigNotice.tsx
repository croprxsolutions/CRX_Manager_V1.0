import Button from '../ui/Button';
import type { ServiceRig } from '../../hooks/useServiceRig';

interface Props {
  serviceRig: ServiceRig;
  /** The vehicle chosen on the form, or ''. */
  vehicleId: string;
  /** Active vehicles only: the database fills nothing else. */
  vehicles: readonly { id: string; vehicle_name: string }[];
  /** True while the screen is about to fill Vehicle itself. */
  filling: boolean;
}

/**
 * What saving does to an empty Vehicle. The database puts the service's own vehicle on a job whose service is
 * new (20270419180000), so a vehicle the user cleared comes back unless we say so first.
 */
export default function ServiceRigNotice({ serviceRig, vehicleId, vehicles, filling }: Props) {
  if (vehicleId) return null;
  if (serviceRig.status === 'failed') {
    return (
      <div role="alert" className="mt-1 space-y-1 text-xs text-red-700">
        <p>Couldn't check which vehicle goes with this service. If you save now with Vehicle empty, that vehicle may be added to this job.</p>
        <Button size="sm" variant="secondary" onClick={serviceRig.retry}>Try again</Button>
      </div>
    );
  }
  if (serviceRig.status !== 'ready' || filling) return null;
  const rig = vehicles.find((vehicle) => vehicle.id === serviceRig.rigId);
  if (!rig) return null;
  return (
    <p role="status" className="mt-1 text-xs text-secondary">
      Saving will put {rig.vehicle_name} on this job, because it goes with this service. To leave Vehicle empty, save first, then clear it and save again.
    </p>
  );
}
