import Button from '../ui/Button';
import type { ServiceRig } from '../../hooks/useServiceRig';

interface Props {
  serviceRig: ServiceRig;
  /** True while a service pick is still to fill Vehicle. Save waits for it. */
  filling: boolean;
  /** The vehicle chosen on the form, or ''. */
  vehicleId: string;
  /** Name of a chosen vehicle that is no longer active, unless the job was already saved with it. */
  retiredName: string | null;
  /** The chosen vehicle's normal carrier rate could not be read, and the job needs one. */
  rateLoadFailed: boolean;
}

/**
 * What the person should know about Vehicle before saving. It never blocks. The database puts the service's own
 * vehicle on a job whose service is new (20270419180000), so an empty Vehicle may not stay empty.
 */
export default function JobVehicleNotice({ serviceRig, filling, vehicleId, retiredName, rateLoadFailed }: Props) {
  if (serviceRig.status === 'loading' && filling) {
    return <Note>Looking up the vehicle for this service. Save waits for it, or pick a vehicle yourself.</Note>;
  }
  if (vehicleId) {
    return (
      <>
        {retiredName && <Warning>{retiredName} is no longer active. Pick another vehicle, or save with it if that is right.</Warning>}
        {rateLoadFailed && <Warning>Couldn't load this rig's default rate — enter it by hand.</Warning>}
      </>
    );
  }
  if (serviceRig.status === 'loading') {
    return <Note>Checking which vehicle goes with this service. If you save now with Vehicle empty, it may be added to this job.</Note>;
  }
  if (serviceRig.status === 'failed') {
    return (
      <div role="alert" className="mt-1 space-y-1 text-xs text-red-700">
        <p>Couldn't check which vehicle goes with this service. If you save now with Vehicle empty, that vehicle may be added to this job.</p>
        <Button size="sm" variant="secondary" onClick={serviceRig.ask}>Try again</Button>
      </div>
    );
  }
  if (!serviceRig.rig || filling) return null;
  return (
    <Note>
      Saving will put {serviceRig.rig.name} on this job, because it goes with this service. To leave Vehicle empty, save first, then clear it and save again.
    </Note>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p role="status" className="mt-1 text-xs text-secondary">{children}</p>;
}

function Warning({ children }: { children: React.ReactNode }) {
  return <p role="status" className="mt-1 text-xs text-red-700">{children}</p>;
}
