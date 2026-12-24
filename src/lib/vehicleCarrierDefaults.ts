import { supabaseUntyped } from './db';

// On since the service screens shipped: vehicles.default_carrier_gpa is in 20270419180000.
export const VEHICLE_CARRIER_DEFAULT_DB_READY = true;
const DEFAULT_CARRIER_COLUMN = 'default_carrier_gpa' as const;

export type CarrierRateOrigin = 'rig_default' | 'manual' | 'loaded' | null;

export interface VehicleCarrierDefaultRead {
  available: boolean;
  defaultGpa: number | null;
  /** True when the rig is no longer active, whatever a vehicle list read earlier says. */
  retired?: boolean;
}

export interface CarrierRateDefaultResult {
  value: string;
  autoFilled: boolean;
  origin: CarrierRateOrigin;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function loadVehicleCarrierDefault(vehicleId: string): Promise<VehicleCarrierDefaultRead> {
  try {
    const { data, error } = await supabaseUntyped
      .from('vehicles')
      .select(`${DEFAULT_CARRIER_COLUMN}, status`)
      .eq('id', vehicleId)
      .maybeSingle();
    const row = record(data);
    if (error || !row || !(DEFAULT_CARRIER_COLUMN in row)) {
      return { available: false, defaultGpa: null };
    }
    const value = row[DEFAULT_CARRIER_COLUMN];
    const defaultGpa = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
    return { available: true, defaultGpa, retired: row.status !== 'active' };
  } catch {
    return { available: false, defaultGpa: null };
  }
}

/** `available: false` means the lookup failed, which is not the same as a service with no rig. */
export type ServiceRigRead = { available: true; rig: { id: string; name: string } | null } | { available: false };

/** The rig the database gives a job from this service: only an active service's active rig, as in its trigger. */
export async function loadApplicationServiceRig(serviceId: string): Promise<ServiceRigRead> {
  try {
    const { data, error } = await supabaseUntyped
      .from('application_services')
      .select('is_active, vehicle:vehicles(id, vehicle_name, status)')
      .eq('id', serviceId)
      .maybeSingle();
    const row = record(data);
    if (error || !row || typeof row.is_active !== 'boolean') return { available: false };
    const rig = record(row.vehicle);
    return {
      available: true,
      rig: row.is_active && rig?.status === 'active' ? { id: String(rig.id), name: String(rig.vehicle_name) } : null,
    };
  } catch {
    return { available: false };
  }
}

/**
 * Mirrors the database rule (20270419180000 a0_copy_job_application_service): picking a service
 * fills the job's rig only when the job has none and the service's rig is active. The screen fills
 * it too so the rig's carrier default is offered before the save.
 */
export function serviceRigToFill(
  currentVehicleId: string,
  serviceRigId: string | null,
  activeVehicleIds: readonly string[],
): string | null {
  if (currentVehicleId || !serviceRigId || !activeVehicleIds.includes(serviceRigId)) return null;
  return serviceRigId;
}

export function applyRigCarrierDefault(
  currentValue: string,
  wasAutoFilled: boolean,
  defaultGpa: number | null,
): CarrierRateDefaultResult {
  if (defaultGpa == null || !Number.isFinite(defaultGpa) || defaultGpa <= 0) {
    return wasAutoFilled
      ? { value: '', autoFilled: false, origin: null }
      : { value: currentValue, autoFilled: false, origin: currentValue.trim() ? 'manual' : null };
  }
  if (currentValue.trim() && !wasAutoFilled) {
    return { value: currentValue, autoFilled: false, origin: 'manual' };
  }
  return { value: String(defaultGpa), autoFilled: true, origin: 'rig_default' };
}

export function carrierRateSourceLabel(
  value: string,
  origin: CarrierRateOrigin,
): '(rig default)' | "(this job's rate)" | null {
  if (!value.trim()) return null;
  return origin === 'rig_default' ? '(rig default)' : "(this job's rate)";
}
