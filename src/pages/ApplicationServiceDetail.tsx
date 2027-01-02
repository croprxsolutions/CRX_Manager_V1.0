import { toSentryError } from '../lib/sentryError';
import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Save, Plus, Trash2 } from 'lucide-react';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Badge from '../components/ui/Badge';
import ApplicationServiceBillingFields from '../components/application-services/ApplicationServiceBillingFields';
import ConfirmModal from '../components/ui/ConfirmModal';
import UnsavedChangesModal from '../components/ui/UnsavedChangesModal';
import CustomerSearchPicker from '../components/customers/CustomerSearchPicker';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { logActivity } from '../lib/activityLogger';
import { supabase, checkMutationResult, assertRpcResult, sanitizeError, hasRpcCode, RpcErrorCodes } from '../lib/db';
import { readDollarEntry } from '../lib/parseCents';
import { Sentry } from '../lib/sentry';
import { isServerRefusal } from '../lib/pendingRepeatSource';
import {
  formatApplicationServiceCostDollars,
  parseApplicationServiceCostCents,
} from '../lib/applicationServiceCosts';
import {
  APPLICATION_SERVICE_BILLING_DB_READY,
  loadActiveApplicationServiceVendors,
  loadApplicationServiceBillingForm,
  saveApplicationService,
  type ApplicationServiceBillingWrite,
  type ApplicationServiceSaveArgs,
  type ApplicationServiceSaveResult,
  type ApplicationServiceVendorChoice,
} from '../lib/applicationServiceBilling';
import type { Vehicle, CustomerApplicationRate } from '../types';
import { computeSeason } from '../utils/season';

// Every column of application_services EXCEPT cost_per_acre_cents. That column is
// our internal per-acre cost — margin, once subtracted from the customer rate —
// and migration 20260729015706 revoked it from `authenticated` at the column-grant
// level, because PostgreSQL has no column-level RLS and every app user shares the
// one `authenticated` DB role. A `select('*')` here would now fail outright with
// "permission denied for column"; admins reach the cost through the two
// admin-gated RPCs below instead.
const SERVICE_COLUMNS = 'id, name, vehicle_id, default_rate_per_acre_cents, is_active, sort_order, updated_at';
const SERVICE_CHANGED_MESSAGE = 'Nothing was saved. This service was changed since you opened it. Reload it and make your changes again.';
const EARLIER_SAVE_MESSAGE = 'This save was not stored, but your earlier one may have been. Reload the service, check it, and make your later changes again.';
const EMPTY_FORM = {
  name: '', vehicle_id: '', default_rate_per_acre: '', cost_per_acre: '', is_active: true, sort_order: '0',
  bills_customer: true, outside_vendor_id: '',
};

// Sends only what the user changed. "CRX bills the customer" is locked on the page, so it is always sent as
// "keep" (null). An unchanged vendor is sent as "no vendor, don't clear" (= keep) so the call never relies on RPC defaults.
// A null `savedVendorId` means the stored company is not known, so the form's own answer is sent whatever it is.
function changedBillingWrite(vendorId: string, savedVendorId: string | null): ApplicationServiceBillingWrite {
  const billsCustomer = null;
  if (vendorId === savedVendorId) return { billsCustomer, outsideVendorId: null, clearOutsideVendor: false };
  return { billsCustomer, outsideVendorId: vendorId || null, clearOutsideVendor: vendorId === '' };
}

function createOverrideDraft() {
  const initialSeason = computeSeason().toString();
  return { customer_id: '', rate: '', season: initialSeason, notes: '', initialSeason };
}

function hasUnsavedServiceChanges(
  isDirty: boolean,
  saving: boolean,
  draft: ReturnType<typeof createOverrideDraft>,
): boolean {
  return Boolean(
    isDirty
    || saving
    || draft.customer_id
    || draft.rate
    || draft.season !== draft.initialSeason
    || draft.notes,
  );
}

// Money safety: all pricing stored as bigint cents, display divided by 100.
// Typed dollars are read by the hardened canonical lib/parseCents
// (positive-only, rejects scientific notation / multi-dot — no parseFloat).
function formatCentsToDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

export default function ApplicationServiceDetail() {
  const { id } = useParams();
  const routeGenerationRef = useRef(0);
  const navigate = useNavigate();
  const { toast } = useToast();
  const { role, profile } = useAuth();
  const isNew = id === 'new';
  const isAdmin = role === 'admin';

  const [form, setForm] = useState(EMPTY_FORM);

  const [vehicles, setVehicles] = useState<Pick<Vehicle, 'id' | 'vehicle_name'>[]>([]);
  const [billingReadAvailable, setBillingReadAvailable] = useState(false);
  const [activeVendors, setActiveVendors] = useState<ApplicationServiceVendorChoice[] | null>(null);
  const [vendorListFailed, setVendorListFailed] = useState(false);
  const [existingOutsideVendor, setExistingOutsideVendor] = useState<ApplicationServiceVendorChoice | null>(null);
  const [overrides, setOverrides] = useState<(CustomerApplicationRate & { _dirty?: boolean })[]>([]);
  const [overridesLoadFailed, setOverridesLoadFailed] = useState(false);
  // Farm name of the customer picked for a new override (the picker searches; no list is loaded).
  const [newOverrideCustomerName, setNewOverrideCustomerName] = useState('');
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [newOverride, setNewOverride] = useState(createOverrideDraft);
  // "We could not read the cost" is NOT the same fact as "the cost is $0.00", and
  // conflating them loses money: the form would show 0.00, and saving any other
  // field would then push that 0 back through saveCost and destroy the real cost.
  // A new service has nothing to read, so its cost is known by construction.
  const [costKnown, setCostKnown] = useState(true);
  const [isDirty, setIsDirty] = useState(false);
  const initialLoadDone = useRef(false);
  // initialLoadDone's timer can fire before the effect below sees a read, and a read is not an edit.
  const loadedFormRef = useRef<typeof form | null>(null);
  // The version this form was read or last saved at. A save on an older one is refused, so an old tab cannot put an old rate back.
  const loadedVersionRef = useRef<string | null>(null);
  // True while an edit of this service got no answer, so a later refusal may be about that one.
  const unansweredEditRef = useRef(false);
  // Lets the navigate() right after a successful save past the prompt (see useUnsavedChanges).
  const skipUnsavedPromptRef = useRef(false);
  const blocker = useUnsavedChanges(hasUnsavedServiceChanges(isDirty, saving, newOverride), skipUnsavedPromptRef);
  const saveIdem = useIdempotencyKey('admin_save_application_service', profile?.id || '');
  // The form of a create whose reply never came, or 'several' once two different forms went unanswered. The retry key
  // then returns whichever saved. It lives as long as that key (saveIdem), so leaving this record must not clear it.
  const unconfirmedCreateRef = useRef<string | null>(null);
  // The company as last read or saved. Null after a save that changed it got no answer: either one may be stored.
  const savedVendorRef = useRef<string | null>('');
  const [deleteOverrideId, setDeleteOverrideId] = useState<string | null>(null);

  const billingControlsAvailable = APPLICATION_SERVICE_BILLING_DB_READY && billingReadAvailable;
  const outsideVendorControlAvailable = billingControlsAvailable && activeVendors !== null;

  useEffect(() => { if (!initialLoadDone.current || form === loadedFormRef.current) return; setIsDirty(true); }, [form]);

  useEffect(() => {
    if (blocker.state !== 'blocked' || !saving) return;
    toast('info', 'Saving — please wait');
    blocker.reset?.();
  }, [blocker, saving, toast]);

  useEffect(() => {
    supabase.from('vehicles').select('id, vehicle_name').eq('status', 'active').order('vehicle_name')
      .then(({ data }) => setVehicles((data || []) as Pick<Vehicle, 'id' | 'vehicle_name'>[]));
  }, []);

  const fetchService = useCallback(async (isCurrent: () => boolean) => {
    const serviceId = id;
    if (!serviceId || serviceId === 'new') return;
    const { data, error } = await supabase.from('application_services').select(SERVICE_COLUMNS).eq('id', serviceId).single();
    if (!isCurrent()) return;
    if (error || !data) { toast('error', 'Service not found'); navigate('/application-services'); return; }
    const billingForm = await loadApplicationServiceBillingForm(serviceId, APPLICATION_SERVICE_BILLING_DB_READY);
    if (!isCurrent()) return;
    setBillingReadAvailable(billingForm.available);
    setExistingOutsideVendor(billingForm.existingVendor);
    setActiveVendors(billingForm.activeVendors);
    setVendorListFailed(billingForm.activeVendors === null);
    // cost_per_acre_cents is admin-only at the column-grant level (migration
    // 20260729015706), so it never comes back on the table read — it is fetched
    // through the admin-gated RPC instead.
    //
    // ADMINS ONLY. The RPC raises 42501 for every other role, so calling it
    // unconditionally would fire a guaranteed-denied request on every non-admin
    // page load. A non-admin gets costKnown = false, which makes any save send
    // NULL ("leave the cost alone"), and the field is not rendered for them.
    //
    // A cost failure is reported but not fatal, and deliberately: returning here
    // would leave the form stuck on its loading state over one admin-only field.
    // The rest of the service still loads. The cost field is left BLANK and
    // flagged unknown — never defaulted to 0.00 — so nothing can be saved back
    // over the real value. The read is wrapped because assertRpcResult THROWS on
    // a null payload; uncaught, that throw would escape fetchService, skip the
    // setLoading(false) below and leave the form spinning its skeleton forever.
    let costCents: bigint | null = null;
    if (isAdmin) {
      const { data: costRows, error: costError } = await supabase
        .rpc('admin_get_application_service_costs', { p_service_id: serviceId });
      if (!isCurrent()) return;
      try {
        if (costError) throw costError;
        const rawCost = assertRpcResult<{ service_id: string; cost_per_acre_cents: unknown }[]>(
          costRows, 'admin_get_application_service_costs',
        )[0]?.cost_per_acre_cents;
        if (rawCost === undefined) throw new Error('Application service cost RPC returned no row.');
        costCents = parseApplicationServiceCostCents(rawCost);
      } catch (costErr: unknown) {
        costCents = null;
        Sentry.captureException(costErr, { extra: { context: 'fetch_application_service_cost' } });
        toast('error', 'Failed to load service cost — the cost field is locked until it loads');
      }
    }
    setCostKnown(costCents !== null);
    const loaded = {
      name: data.name,
      vehicle_id: data.vehicle_id || '',
      default_rate_per_acre: formatCentsToDollars(data.default_rate_per_acre_cents),
      cost_per_acre: costCents === null ? '' : formatApplicationServiceCostDollars(costCents),
      is_active: data.is_active,
      sort_order: String(data.sort_order),
      bills_customer: billingForm.billsCustomer,
      outside_vendor_id: billingForm.outsideVendorId,
    };
    loadedFormRef.current = loaded;
    // Read with the first query, before the cost and billing ones: a change in between then refuses the save.
    loadedVersionRef.current = data.updated_at;
    unansweredEditRef.current = false;
    savedVendorRef.current = loaded.outside_vendor_id;
    setForm(loaded);
    setTimeout(() => { if (isCurrent()) initialLoadDone.current = true; }, 0);
  }, [id, toast, navigate, isAdmin]);

  const fetchOverrides = useCallback(async (isCurrent: () => boolean) => {
    if (isNew || !id) return;
    try {
      const { data, error } = await supabase.from('customer_application_rates').select('*, customer:customers(farm_name)').eq('application_service_id', id).order('season', { ascending: false });
      if (!isCurrent()) return;
      if (error) throw error;
      setOverrides((data || []) as (CustomerApplicationRate & { _dirty?: boolean })[]);
      setOverridesLoadFailed(false);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      Sentry.captureException(toSentryError(err), {
        extra: { context: 'load_application_service_overrides', serviceId: id },
      });
      setOverridesLoadFailed(true);
    }
  }, [id, isNew]);

  useLayoutEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled;
    routeGenerationRef.current += 1;
    initialLoadDone.current = false;
    loadedFormRef.current = null;
    loadedVersionRef.current = null;
    unansweredEditRef.current = false;
    setLoading(!isNew && Boolean(id));
    setSaving(false);
    setIsDirty(false);
    setForm({ ...EMPTY_FORM });
    setCostKnown(isNew);
    setOverrides([]);
    setOverridesLoadFailed(false);
    savedVendorRef.current = '';
    setBillingReadAvailable(false);
    setActiveVendors(null);
    setVendorListFailed(false);
    setExistingOutsideVendor(null);
    setNewOverride(createOverrideDraft());
    setNewOverrideCustomerName('');
    setDeleteOverrideId(null);
    if (!isNew && id) {
      void Promise.all([fetchService(isCurrent), fetchOverrides(isCurrent)]).then(() => {
        if (isCurrent()) setLoading(false);
      }).catch((err: unknown) => {
        if (!isCurrent()) return;
        Sentry.captureException(toSentryError(err), { extra: { context: 'load_application_service_detail', serviceId: id } });
        toast('error', 'Failed to load application service');
        navigate('/application-services');
      });
    } else {
      setLoading(false);
      setTimeout(() => { if (isCurrent()) initialLoadDone.current = true; }, 0);
      setBillingReadAvailable(APPLICATION_SERVICE_BILLING_DB_READY);
      setActiveVendors(null);
      if (APPLICATION_SERVICE_BILLING_DB_READY) {
        void loadActiveApplicationServiceVendors().then((vendors) => {
          if (!isCurrent()) return;
          setActiveVendors(vendors);
          setVendorListFailed(vendors === null);
        });
      }
    }
    return () => {
      cancelled = true;
      routeGenerationRef.current += 1;
    };
  }, [id, isNew, fetchService, fetchOverrides, navigate, toast]);

  // ONE call writes the whole service, cost_per_acre_cents included, inside a
  // single database transaction. This used to be a PostgREST insert/update
  // followed by a separate cost RPC, because `authenticated` holds no write grant
  // on that column — but two calls are two transactions with no rollback between
  // them: if the second failed, a brand-new service stayed committed at cost 0
  // (zero cost reads as infinite margin), and the admin's natural retry created a
  // DUPLICATE service, since idx_application_services_active_name is not unique.
  // Migration 20260729035923 collapsed both writes into
  // admin_save_application_service so they land together or not at all.
  const saveService = async (args: ApplicationServiceSaveArgs) => {
    const serviceScope = id ?? 'new';
    const attempt = async () => {
      const billing = billingControlsAvailable ? changedBillingWrite(form.outside_vendor_id, savedVendorRef.current) : null;
      return saveApplicationService(args, billing, saveIdem.getKeyFor(serviceScope), APPLICATION_SERVICE_BILLING_DB_READY);
    };
    let result: ApplicationServiceSaveResult;
    try {
      result = await attempt();
    } catch (err: unknown) {
      if (!hasRpcCode(err, RpcErrorCodes.IDEMPOTENCY_CROSS_OP_KEY_REUSE)) throw err;
      // ROTATE ONLY ON THE EDIT PATH. This asymmetry mirrors the RPC's, which
      // scopes the two paths differently on purpose — see the long comment in
      // migration 20260729035923. The two halves are a pair; changing one alone
      // reintroduces a bug.
      //
      // EDIT — the RPC hashes the whole payload, so a *corrected* form retried
      // under the same key is a different operation and is rejected. That loud
      // rejection is deliberate (it beats silently discarding a corrected money
      // figure), but useIdempotencyKey only clears its key on success, so without
      // a rotation here the admin would hit the same rejection on every further
      // attempt and stay wedged until a page reload. Rotating once is safe: the
      // service already exists, the write is an absolute SET rather than a delta,
      // and the end state we want is simply the form just submitted. When the unanswered
      // save did go through, the version check refuses this one and asks for a reload.
      //
      // CREATE — rotating is the exact step that manufactures a duplicate service,
      // so we must not. The RPC's create scope is a constant, which makes one key
      // create at most one service; a fresh key defeats that and nothing in the
      // schema would stop the second row (idx_application_services_active_name is
      // not unique). Reaching this branch on a create would mean the key had
      // already been spent on some other operation, which cannot happen for a
      // freshly mounted new-service form — so surface it rather than paper over it.
      if (args.p_service_id === null) throw err;
      saveIdem.resetKeyFor(serviceScope);
      result = await attempt();
    }
    saveIdem.resetKeyFor(serviceScope);
    return result;
  };

  // The create is confirmed. When an unanswered try sent a different form, the service may hold that one, so, as on a job
  // or field invoice, open it and ask for the later changes again. The activity entry then claims no name.
  const finishCreate = (serviceId: string) => {
    const mayBeEarlier = unconfirmedCreateRef.current !== null && unconfirmedCreateRef.current !== JSON.stringify(form);
    unconfirmedCreateRef.current = null;
    if (profile) logActivity({ event: 'app_service_created', description: mayBeEarlier ? 'Application service created' : `Application service "${form.name}" created`, performedBy: profile.id, entityType: 'application_service', entityId: serviceId });
    if (mayBeEarlier) toast('warning', 'An earlier save may already have created this service. Opening it now: check it, and re-enter any later changes.');
    else toast('success', 'Application service created');
    setIsDirty(false); skipUnsavedPromptRef.current = true; navigate(`/application-services/${serviceId}`);
  };
  // A save with no answer may or may not have been stored.
  const rememberUnanswered = (err: unknown) => {
    if (isServerRefusal(err as { code?: unknown })) return;
    if (isNew) {
      const sent = JSON.stringify(form);
      unconfirmedCreateRef.current = (unconfirmedCreateRef.current ?? sent) === sent ? sent : 'several';
    } else {
      unansweredEditRef.current = true;
      if (form.outside_vendor_id !== savedVendorRef.current) savedVendorRef.current = null;
    }
  };

  const reportSaveFailure = (err: unknown) => {
    if (hasRpcCode(err, RpcErrorCodes.APPLICATION_SERVICE_CHANGED)) {
      toast('error', unansweredEditRef.current ? EARLIER_SAVE_MESSAGE : SERVICE_CHANGED_MESSAGE);
      return;
    }
    rememberUnanswered(err);
    Sentry.captureException(toSentryError(err), { extra: { context: 'save_application_service' } });
    toast('error', sanitizeError(err));
  };
  // The next edit starts from what was just saved.
  const rememberSaved = (saved: ApplicationServiceSaveResult) => {
    loadedFormRef.current = form;
    loadedVersionRef.current = saved.updated_at ?? null;
    savedVendorRef.current = form.outside_vendor_id;
    unansweredEditRef.current = false;
    setIsDirty(false);
  };

  const handleSave = async () => {
    if (saving) return;
    if (!form.name.trim()) { toast('error', 'Service name is required'); return; }
    if (!isAdmin) { toast('error', 'Only admins can manage application services'); return; }
    // Both money fields are refused unless they are a plain dollar amount. Neither may
    // reach the RPC as 0 by mistake: that would reprice the service to $0/acre.
    const { cents: defaultRateCents, problem: rateProblem } = readDollarEntry(form.default_rate_per_acre);
    if (defaultRateCents === null) { toast('error', `Default rate: ${rateProblem}`); return; }
    // NULL means "leave the cost alone" — it is NOT a synonym for zero. If the
    // cost RPC failed on load, form.cost_per_acre is blank and would parse to
    // 0, which would silently replace the real cost. Sending NULL carries the
    // costKnown write-lock into the database instead of relying on the client
    // to skip a second call. A refused (mistyped) cost is NOT that null:
    // it stops the save here so it can never overwrite the real cost.
    let costCents: number | null = null;
    if (costKnown) {
      const typedCost = readDollarEntry(form.cost_per_acre);
      if (typedCost.cents === null) { toast('error', `Cost per acre: ${typedCost.problem}`); return; }
      costCents = typedCost.cents;
    }
    const expectedVersion = loadedVersionRef.current;
    if (!isNew && !expectedVersion) { toast('error', SERVICE_CHANGED_MESSAGE); return; }
    const routeGeneration = routeGenerationRef.current;
    setSaving(true);
    try {
      const saved = await saveService({
        p_name: form.name.trim(),
        p_default_rate_per_acre_cents: defaultRateCents,
        p_is_active: form.is_active,
        p_sort_order: parseInt(form.sort_order) || 0,
        p_vehicle_id: form.vehicle_id || null,
        p_cost_per_acre_cents: costCents,
        p_service_id: isNew ? null : id!,
        ...(expectedVersion ? { p_expected_updated_at: expectedVersion } : {}),
      });
      // The audit entry is written even if the user has already left this service.
      if (isNew) {
        finishCreate(saved.service_id);
      } else {
        if (profile) logActivity({ event: 'app_service_updated', description: `Application service "${form.name}" updated`, performedBy: profile.id, entityType: 'application_service', entityId: id! });
        if (routeGeneration === routeGenerationRef.current) rememberSaved(saved);
        toast('success', costKnown ? 'Service saved' : 'Service saved — cost/acre left unchanged (it could not be loaded)');
      }
    } catch (err: unknown) {
      reportSaveFailure(err);
    } finally {
      if (routeGeneration === routeGenerationRef.current) setSaving(false);
    }
  };

  const handleAddOverride = async () => {
    if (!newOverride.customer_id || !newOverride.rate.trim()) { toast('error', 'Customer and rate are required'); return; }
    const dup = overrides.find((o) => o.customer_id === newOverride.customer_id && o.season === (parseInt(newOverride.season) || computeSeason()));
    if (dup) { toast('error', 'This customer already has a rate for this season. Remove the existing one first.'); return; }
    const { cents: overrideRateCents, problem: overrideProblem } = readDollarEntry(newOverride.rate);
    if (overrideRateCents === null) { toast('error', `Rate: ${overrideProblem}`); return; }
    try {
      const result = await supabase.from('customer_application_rates').insert({ customer_id: newOverride.customer_id, application_service_id: id!, rate_per_acre_cents: overrideRateCents, season: parseInt(newOverride.season) || computeSeason(), notes: newOverride.notes || null, created_by: profile?.id }).select('*, customer:customers(farm_name)').single();
      checkMutationResult(result, 'Add customer rate override');
      setOverrides((prev) => [result.data as CustomerApplicationRate, ...prev]);
      setNewOverride(createOverrideDraft());
      setNewOverrideCustomerName('');
      if (profile) logActivity({ event: 'app_rate_override_added', description: `Rate override added`, performedBy: profile.id, entityType: 'customer_application_rate', entityId: result.data!.id });
      toast('success', 'Override added');
    } catch (err: unknown) { toast('error', sanitizeError(err)); }
  };

  const confirmDeleteOverride = async () => {
    if (!deleteOverrideId) return;
    try {
      const result = await supabase.from('customer_application_rates').delete().eq('id', deleteOverrideId).select();
      checkMutationResult(result, 'Delete override');
      setOverrides((prev) => prev.filter((o) => o.id !== deleteOverrideId));
      if (profile) logActivity({ event: 'app_rate_override_removed', description: `Rate override removed`, performedBy: profile.id, entityType: 'customer_application_rate', entityId: deleteOverrideId });
      toast('success', 'Override removed');
    } catch (err: unknown) { toast('error', sanitizeError(err)); }
    setDeleteOverrideId(null);
  };

  const updateField = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  if (loading) return (<div className="space-y-6"><div className="h-8 bg-gray-100 rounded w-48 animate-pulse" /><div className="h-64 bg-gray-100 rounded animate-pulse" /></div>);

  return (
    <div className="space-y-6">
      <UnsavedChangesModal open={blocker.state === 'blocked' && !saving} onStay={() => blocker.reset?.()} onLeave={() => blocker.proceed?.()} />
      <ConfirmModal open={!!deleteOverrideId} title="Remove Rate Override" message="Remove this customer rate override? The default service rate will apply instead." confirmLabel="Remove" variant="danger" onConfirm={confirmDeleteOverride} onClose={() => setDeleteOverrideId(null)} />

      <div className="flex items-center gap-4">
        <button onClick={() => navigate('/application-services')} className="p-2 hover:bg-gray-100 rounded-lg transition-colors" aria-label="Back to application services"><ArrowLeft className="w-5 h-5" /></button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-nav-dark">{isNew ? 'New Application Service' : form.name}</h1>
          {!isNew && <p className="text-sm text-secondary mt-0.5">{form.is_active ? 'Active' : 'Inactive'} &middot; {form.default_rate_per_acre ? `$${form.default_rate_per_acre}/ac` : 'No rate set'}</p>}
        </div>
        {isAdmin && <Button icon={<Save className="w-4 h-4" />} onClick={handleSave} loading={saving} disabled={saving}>{isNew ? 'Create Service' : 'Save Changes'}</Button>}
      </div>

      <fieldset disabled={saving} className="min-w-0">
      <Card><div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Input label="Service Name" value={form.name} onChange={(e) => updateField('name', e.target.value)} required placeholder="e.g. Hagie Y-Drop Nitrogen" />
        <div><label className="block text-sm font-medium text-nav-dark mb-1">Vehicle (optional)</label><select value={form.vehicle_id} onChange={(e) => updateField('vehicle_id', e.target.value)} className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"><option value="">No vehicle linked</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.vehicle_name}</option>)}</select></div>
        <Input label="Default Rate / Acre ($)" type="text" inputMode="decimal" value={form.default_rate_per_acre} onChange={(e) => updateField('default_rate_per_acre', e.target.value)} placeholder="e.g. 12.00" />
        {/* Admin-only: non-admins never load a cost, so the field would render
            permanently blank with a "could not load" error that is not true for
            them — the column is simply not theirs to see. */}
        {isAdmin && <Input label="Cost / Acre ($)" type="text" inputMode="decimal" value={form.cost_per_acre} onChange={(e) => updateField('cost_per_acre', e.target.value)} placeholder={costKnown ? 'e.g. 6.50' : 'Unavailable'} disabled={!costKnown} error={costKnown ? undefined : 'Could not load the current cost — editing is locked so it cannot be overwritten. Reload to try again.'} />}
        <Input label="Sort Order" type="number" value={form.sort_order} onChange={(e) => updateField('sort_order', e.target.value)} placeholder="0" />
        <div><label className="block text-sm font-medium text-nav-dark mb-1">Status</label><select value={form.is_active ? 'active' : 'inactive'} onChange={(e) => updateField('is_active', e.target.value === 'active')} className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
        <ApplicationServiceBillingFields
          billsCustomer={form.bills_customer}
          outsideVendorId={form.outside_vendor_id}
          billingAvailable={billingControlsAvailable}
          outsideVendorAvailable={outsideVendorControlAvailable}
          vendorListFailed={vendorListFailed}
          activeVendors={activeVendors}
          existingOutsideVendor={existingOutsideVendor}
          onOutsideVendorChange={(value) => updateField('outside_vendor_id', value)}
        />
      </div></Card>
      </fieldset>

      <fieldset disabled={saving} className="min-w-0">
      {!isNew && <Card>
        <h3 className="text-lg font-semibold text-nav-dark mb-4">Customer Rate Overrides</h3>
        <p className="text-sm text-secondary mb-4">Special per-acre rates for specific customers. These override the default rate above.</p>
        {/* While the list failed to load, only the error shows, so an admin can't add over an override they can't see. */}
        {overridesLoadFailed ? <p className="text-sm text-red-700" role="alert">Couldn't load customer overrides — reload to try again.</p> : <>
        <div className="flex items-end gap-3 mb-4 pb-4 border-b border-gray-100">
          <div className="flex-1"><label className="block text-xs font-medium text-secondary mb-1">Customer</label><CustomerSearchPicker
            value={newOverride.customer_id}
            selectedLabel={newOverrideCustomerName}
            disabled={saving}
            onSelect={(c) => {
              setNewOverride((p) => ({ ...p, customer_id: c?.id ?? '' }));
              setNewOverrideCustomerName(c?.farm_name ?? '');
            }}
            placeholder="Search customer..."
            ariaLabel="Rate override customer"
          /></div>
          <div className="w-28"><label className="block text-xs font-medium text-secondary mb-1">$/Acre</label><input type="text" inputMode="decimal" aria-label="Customer rate per acre ($)" value={newOverride.rate} onChange={(e) => setNewOverride((p) => ({ ...p, rate: e.target.value }))} placeholder="8.00" className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green" /></div>
          <div className="w-24"><label className="block text-xs font-medium text-secondary mb-1">Season</label><input type="number" value={newOverride.season} onChange={(e) => setNewOverride((p) => ({ ...p, season: e.target.value }))} className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green" /></div>
          <div className="flex-1"><label className="block text-xs font-medium text-secondary mb-1">Notes</label><input type="text" value={newOverride.notes} onChange={(e) => setNewOverride((p) => ({ ...p, notes: e.target.value }))} placeholder="Optional note" className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green" /></div>
          <Button size="sm" icon={<Plus className="w-3 h-3" />} onClick={handleAddOverride}>Add</Button>
        </div>
        {overrides.length === 0 ? <p className="text-sm text-secondary italic">No customer overrides. All customers use the default rate.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-gray-100 text-left text-secondary"><th className="pb-2 font-medium">Customer</th><th className="pb-2 font-medium text-right">Rate/Acre</th><th className="pb-2 font-medium text-center">Season</th><th className="pb-2 font-medium">Notes</th><th className="pb-2 w-10" /></tr></thead><tbody>
            {overrides.map((o) => <tr key={o.id} className="border-b border-gray-50"><td className="py-2 font-medium text-nav-dark">{o.customer?.farm_name || 'Unknown'}</td><td className="py-2 text-right font-mono"><Badge variant="warning">${formatCentsToDollars(o.rate_per_acre_cents)}/ac</Badge></td><td className="py-2 text-center">{o.season}</td><td className="py-2 text-secondary">{o.notes || '-'}</td><td className="py-2"><button onClick={() => setDeleteOverrideId(o.id)} className="p-1 text-gray-400 hover:text-red-500 transition-colors" title="Remove override"><Trash2 className="w-3.5 h-3.5" /></button></td></tr>)}
          </tbody></table></div>
        )}
        </>}
      </Card>}
      </fieldset>
    </div>
  );
}
