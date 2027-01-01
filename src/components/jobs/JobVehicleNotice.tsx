import Button from '../ui/Button';
import type { ChoiceRead } from '../../hooks/useChoiceRead';
import type { ServiceRigRead, VehicleCarrierDefaultRead } from '../../lib/vehicleCarrierDefaults';

interface Props {
  /** Name of the vehicle chosen on the form, or null when Vehicle is empty. */
  vehicleName: string | null;
  /** The job was already saved with this vehicle, so there is nothing new to say about choosing it. */
  isSavedVehicle: boolean;
  rateBlank: boolean;
  /** True while the chosen vehicle's normal rate is still to be filled in. */
  offeringRate: boolean;
  vehicleRead: ChoiceRead<VehicleCarrierDefaultRead>;
  serviceRig: ChoiceRead<ServiceRigRead>;
  /** True while a service pick is still to fill Vehicle. */
  filling: boolean;
}

/**
 * What the person should know about Vehicle before saving. It never blocks. The database puts the service's own
 * vehicle on a job whose service is new (20270419180000), so an empty Vehicle may not stay empty.
 */
export default function JobVehicleNotice({ vehicleName, isSavedVehicle, rateBlank, offeringRate, vehicleRead, serviceRig, filling }: Props) {
  if (vehicleRead.status !== 'none') {
    return (
      <>
        {vehicleRead.read?.retired && !isSavedVehicle && (
          <Warning>{vehicleName ?? 'This vehicle'} is not active right now. Pick another vehicle, or save with it if that is right.</Warning>
        )}
        {rateBlank && vehicleRead.status === 'failed' && <Warning>Couldn't load this rig's default rate — enter it by hand.</Warning>}
        {rateBlank && vehicleRead.status === 'loading' && offeringRate && (
          <Note>Loading this vehicle's normal carrier rate. If you save now, the carrier rate stays blank.</Note>
        )}
      </>
    );
  }
  if (serviceRig.status === 'loading') {
    return (
      <Note>
        Checking which vehicle goes with this service. If you save now, that vehicle may be added to this job without its normal carrier rate.
      </Note>
    );
  }
  if (serviceRig.status === 'failed') {
    return (
      <div role="alert" className="mt-1 space-y-1 text-xs text-red-700">
        <p>Couldn't check which vehicle goes with this service. If you save now with Vehicle empty, that vehicle may be added to this job.</p>
        <Button size="sm" variant="secondary" onClick={serviceRig.retry}>Try again</Button>
      </div>
    );
  }
  const rig = serviceRig.read?.available ? serviceRig.read.rig : null;
  if (!rig || filling) return null;
  return (
    <Note>
      Saving will put {rig.vehicle_name} on this job, because it goes with this service. To leave Vehicle empty, save first, then clear it and save again.
    </Note>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p role="status" className="mt-1 text-xs text-secondary">{children}</p>;
}

function Warning({ children }: { children: React.ReactNode }) {
  return <p role="status" className="mt-1 text-xs text-red-700">{children}</p>;
}
