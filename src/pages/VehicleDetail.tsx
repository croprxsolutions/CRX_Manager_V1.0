import { useEffect, useRef, useState , useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Save } from 'lucide-react';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import UnsavedChangesModal from '../components/ui/UnsavedChangesModal';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { logActivity } from '../lib/activityLogger';
import { sanitizeError, supabase, checkMutationResult } from '../lib/db';
import { isServerRefusal } from '../lib/pendingRepeatSource';
import { Sentry } from '../lib/sentry';
import type { Vehicle, VehicleType, VehicleStatus } from '../types';
import { toSentryError } from '../lib/sentryError';
import { loadVehicleCarrierDefault, VEHICLE_CARRIER_DEFAULT_DB_READY } from '../lib/vehicleCarrierDefaults';
import { loaderNumberError } from '../components/jobs/jobMassEdit';

const CATEGORY_SUGGESTIONS = ['Sprayer', 'Tender', 'Spreader', 'Drone', 'Other'];

/** The rate to save: left out when it is the saved one, null when it is not a usable number (a half-typed "1e" reads as blank). */
function carrierRateToSave(rate: string, savedRate: string | null, halfTyped: boolean): { default_carrier_gpa?: number | null } | null {
  if (halfTyped) return null;
  if (rate === savedRate) return {};
  // Same range as a tank capacity: unlike a job's own rate, a vehicle's normal rate cannot be 0.
  if (loaderNumberError(rate, 'capacity')) return null;
  return { default_carrier_gpa: rate.trim() ? Number(rate.trim()) : null };
}

/** A fresh page per vehicle, as for jobs (JobDetailRoute): nothing on one vehicle's form can reach another's, or a new one. */
export default function VehicleDetailRoute() {
  const { id } = useParams();
  return <VehicleDetail key={id} id={id} />;
}

function VehicleDetail({ id }: { id: string | undefined }) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { role, profile } = useAuth();
  const isNew = id === 'new';
  const isAdmin = role === 'admin';

  const [form, setForm] = useState<{
    vehicle_name: string;
    vehicle_type: VehicleType;
    category: string;
    capacity_gallons: string;
    capacity_unit: string;
    default_carrier_gpa: string;
    registration: string;
    status: VehicleStatus;
    notes: string;
  }>({
    vehicle_name: '',
    vehicle_type: 'ground',
    category: '',
    capacity_gallons: '',
    capacity_unit: 'gallons',
    default_carrier_gpa: '',
    registration: '',
    status: 'active',
    notes: '',
  });

  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  // A rate that could not be read is not a blank rate: the field locks and the save leaves it alone.
  const [carrierRateKnown, setCarrierRateKnown] = useState(true);
  const carrierRateInputRef = useRef<HTMLInputElement>(null);
  // The rate as last read or saved. Only a rate the user changed is sent, so another tab's newer rate survives.
  // Null after a save that changed it got no answer: either rate may be stored, so the next save always sends it.
  const savedCarrierRateRef = useRef<string | null>('');
  const [isDirty, setIsDirty] = useState(false);
  const initialLoadDone = useRef(false);
  // initialLoadDone's timer can fire before the effect below sees a read, and a read is not an edit.
  const loadedFormRef = useRef<typeof form | null>(null);
  // Lets the navigate() right after a successful save past the prompt (see useUnsavedChanges).
  const skipUnsavedPromptRef = useRef(false);
  const blocker = useUnsavedChanges(isDirty, skipUnsavedPromptRef);

  useEffect(() => {
    if (!initialLoadDone.current || form === loadedFormRef.current) return;
    setIsDirty(true);
  }, [form]);

  const fetchVehicle = useCallback(async (isCurrent: () => boolean) => {
    // The register view does not return the normal carrier rate, so it is read from the vehicle itself.
    const [{ data, error }, carrier] = await Promise.all([
      supabase.from('admin_vehicle_register').select('*').eq('id', id!).single(),
      loadVehicleCarrierDefault(id!),
    ]);
    if (!isCurrent()) return;

    if (error || !data) {
      toast('error', 'Vehicle not found');
      navigate('/vehicles');
      return;
    }

    const v = data as Vehicle;
    const loaded = {
      vehicle_name: v.vehicle_name,
      vehicle_type: v.vehicle_type,
      category: v.category || '',
      capacity_gallons: v.capacity_gallons?.toString() || '',
      capacity_unit: v.capacity_unit || 'gallons',
      default_carrier_gpa: carrier.defaultGpa?.toString() ?? '',
      registration: v.registration || '',
      status: v.status,
      notes: v.notes || '',
    };
    loadedFormRef.current = loaded;
    savedCarrierRateRef.current = loaded.default_carrier_gpa;
    setCarrierRateKnown(carrier.available);
    setForm(loaded);
    setLoading(false);
    setTimeout(() => { initialLoadDone.current = true; }, 0);
  }, [id, toast, navigate]);

  useEffect(() => {
    let current = true;
    if (!isNew && id) {
      void fetchVehicle(() => current);
    } else {
      setTimeout(() => { initialLoadDone.current = true; }, 0);
    }
    return () => { current = false; };
  }, [id, isNew, fetchVehicle]);

  const handleSave = async () => {
    if (!form.vehicle_name.trim()) {
      toast('error', 'Vehicle name is required');
      return;
    }
    if (!isAdmin) {
      toast('error', 'Only admins can manage vehicles');
      return;
    }

    const carrierRate = carrierRateToSave(
      form.default_carrier_gpa, savedCarrierRateRef.current, !!carrierRateInputRef.current?.validity.badInput,
    );
    if (!carrierRate) {
      toast('error', 'Normal carrier rate must be blank, or a number from 0.001 to 1,000,000.');
      return;
    }

    setSaving(true);
    const payload = {
      vehicle_name: form.vehicle_name.trim(),
      vehicle_type: form.vehicle_type,
      category: form.category || null,
      capacity_gallons: form.capacity_gallons ? parseFloat(form.capacity_gallons) : null,
      capacity_unit: form.capacity_unit || 'gallons',
      ...carrierRate,
      registration: form.registration || null,
      status: form.status,
      notes: form.notes || null,
      ...(isNew ? { created_by: profile?.id } : {}),
    };

    try {
      if (isNew) {
        const result = await supabase.from('vehicles').insert(payload).select('id').single();
        checkMutationResult(result, 'Create vehicle');
        if (profile) logActivity({ event: 'vehicle_created', description: `Vehicle "${form.vehicle_name}" created`, performedBy: profile.id });
        toast('success', 'Vehicle created');
        setIsDirty(false);
        skipUnsavedPromptRef.current = true;
        navigate(`/vehicles/${result.data!.id}`);
      } else {
        const result = await supabase.from('vehicles').update(payload).eq('id', id!).select('id').single();
        checkMutationResult(result, 'Update vehicle');
        if (profile) logActivity({ event: 'vehicle_updated', description: `Vehicle "${form.vehicle_name}" updated`, performedBy: profile.id });
        savedCarrierRateRef.current = form.default_carrier_gpa;
        toast('success', 'Vehicle saved');
        setIsDirty(false);
      }
    } catch (err: unknown) {
      if ('default_carrier_gpa' in carrierRate && !isServerRefusal(err as { code?: unknown })) savedCarrierRateRef.current = null;
      Sentry.captureException(toSentryError(err), { extra: { context: 'save_vehicle' } });
      toast('error', sanitizeError(err));
    }
    setSaving(false);
  };

  const updateField = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 bg-gray-100 rounded w-48 animate-pulse" />
        <div className="h-64 bg-gray-100 rounded animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <UnsavedChangesModal
        open={blocker.state === 'blocked'}
        onStay={() => blocker.reset?.()}
        onLeave={() => blocker.proceed?.()}
      />

      {/* Header */}
      <div className="flex items-center gap-4">
        <button
          onClick={() => navigate('/vehicles')}
          className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
          aria-label="Back to vehicles"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-nav-dark">
            {isNew ? 'New Vehicle' : form.vehicle_name}
          </h1>
          {!isNew && (
            <p className="text-sm text-secondary mt-0.5">
              {form.vehicle_type === 'air' ? 'Aircraft' : 'Ground Vehicle'} &middot; {form.status}
            </p>
          )}
        </div>
        {isAdmin && (
          <Button icon={<Save className="w-4 h-4" />} onClick={handleSave} loading={saving}>
            {isNew ? 'Create Vehicle' : 'Save Changes'}
          </Button>
        )}
      </div>

      {/* Form */}
      {/* Edits made during a save would miss its payload and lose their unsaved warning. */}
      <fieldset disabled={saving} className="min-w-0">
      <Card>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Input
            label="Vehicle Name"
            value={form.vehicle_name}
            onChange={(e) => updateField('vehicle_name', e.target.value)}
            required
            placeholder="e.g. Hagie STS-16"
          />
          <div>
            <label htmlFor="vehicle-type" className="block text-sm font-medium text-nav-dark mb-1">Type</label>
            <select
              id="vehicle-type"
              value={form.vehicle_type}
              onChange={(e) => updateField('vehicle_type', e.target.value as VehicleType)}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
            >
              <option value="ground">Ground</option>
              <option value="air">Air</option>
            </select>
          </div>
          <div>
            <Input
              id="vehicle-category"
              label="Category"
              value={form.category}
              onChange={(e) => updateField('category', e.target.value)}
              list="vehicle-category-suggestions"
              placeholder="e.g. Tender"
            />
            <datalist id="vehicle-category-suggestions">
              {CATEGORY_SUGGESTIONS.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
          </div>
          <div className="flex gap-3">
            <Input
              label="Capacity"
              type="number"
              value={form.capacity_gallons}
              onChange={(e) => updateField('capacity_gallons', e.target.value)}
              placeholder="e.g. 1000"
              min={0}
              className="flex-1"
            />
            <div className="w-32">
              <label htmlFor="vehicle-unit" className="block text-sm font-medium text-nav-dark mb-1">Unit</label>
              <select
                id="vehicle-unit"
                value={form.capacity_unit}
                onChange={(e) => updateField('capacity_unit', e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="gallons">Gallons</option>
                <option value="lbs">Lbs</option>
                <option value="tons">Tons</option>
              </select>
            </div>
          </div>
          {VEHICLE_CARRIER_DEFAULT_DB_READY && <div>
            <Input
              ref={carrierRateInputRef}
              id="vehicle-carrier-rate"
              label="Normal carrier rate (gal/acre)"
              type="number"
              step="any"
              min={0}
              value={form.default_carrier_gpa}
              onChange={(e) => updateField('default_carrier_gpa', e.target.value)}
              placeholder={carrierRateKnown ? 'e.g. 15' : 'Unavailable'}
              disabled={!carrierRateKnown}
              error={carrierRateKnown ? undefined : 'Could not load the current rate, so it is locked and stays as it is. Reload to try again.'}
            />
            <p className="mt-1 text-xs text-secondary">Water plus product. Picking this vehicle on a job fills an empty carrier rate with it.</p>
          </div>}
          <Input
            label="Registration / ID"
            value={form.registration}
            onChange={(e) => updateField('registration', e.target.value)}
            placeholder={form.vehicle_type === 'air' ? 'FAA N-number (e.g. N12345)' : 'DOT# or internal ID'}
          />
          <div>
            <label htmlFor="vehicle-status" className="block text-sm font-medium text-nav-dark mb-1">Status</label>
            <select
              id="vehicle-status"
              value={form.status}
              onChange={(e) => updateField('status', e.target.value as VehicleStatus)}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="maintenance">Maintenance</option>
            </select>
          </div>
        </div>
        <div className="mt-5">
          <label htmlFor="vehicle-notes" className="block text-sm font-medium text-nav-dark mb-1">Notes</label>
          <textarea
            id="vehicle-notes"
            value={form.notes}
            onChange={(e) => updateField('notes', e.target.value)}
            rows={3}
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green resize-none"
            placeholder="Maintenance schedule, special considerations..."
          />
        </div>
      </Card>
      </fieldset>
    </div>
  );
}
