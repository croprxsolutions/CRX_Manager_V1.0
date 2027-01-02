import { toSentryError } from '../../lib/sentryError';
import { useId, useState, useEffect, useRef, useMemo } from 'react';
import { Plus, Trash2, Save, AlertCircle, Beaker } from 'lucide-react';
import Button from '../ui/Button';
import Card from '../ui/Card';
import Input from '../ui/Input';
import NumberBox from '../quotes/NumberBox';
import SearchableSelect from '../ui/SearchableSelect';
import { supabase, assertRpcResult } from '../../lib/db';
import { useAuth } from '../../contexts/AuthContext';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { getIdempotencyBindingRejection, isDefinitiveRpcRejection } from '../../lib/idempotency';
import { validateBlendMath, type BlendMathWarning } from '../../lib/blendMathValidator';
import { localToday } from '../../lib/dateUtils';
import type { Customer, Product, BlendRecipe, BlendRecipeItem, UnitConversion } from '../../types';
import { Sentry } from '../../lib/sentry';
import { PRODUCT_COLUMNS } from '../../lib/costFields';
import { fetchAllRows } from '../../lib/pagedRead';
import { blockedUnitSaveMessage, type UnitLoadState } from '../../lib/units';
import { ProductOptionDetails, productOptionLabel, type ProductOptionPresentationModel } from '../products/ProductOptionPresentation';
import UnitSelect from './UnitSelect';
import { useTicketWeights } from './useTicketWeights';
import { warnWeightsChangedWhileSaving } from '../../lib/blendTicketWeights';
import { useToast } from '../ui/Toast';

type PickerProduct = Product & ProductOptionPresentationModel;

interface ManualTicketCreateProps {
  customers: Customer[];
  onComplete: () => void;
}

interface ManualProduct {
  tempId: string;
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit: string;
  rate_per_acre: number | null;
  rate_per_acre_unit: string;
  lot_number: string;
}

/** A rate with no unit: the invoice would work it out in the product's usual unit, which is a guess. */
const rateNeedsUnit = (p: ManualProduct) => (p.rate_per_acre ?? 0) > 0 && !p.rate_per_acre_unit.trim();

interface ManualTicketPayload {
  [key: string]: string | number | null;
  customer_id: string;
  ticket_date: string | null;
  ticket_time: string | null;
  job_number: string | null;
  invoice_number: string | null;
  driver_name: string | null;
  applicator_name: string | null;
  mixer_name: string | null;
  tank_number: string | null;
  vehicle_info: string | null;
  field_names: string | null;
  total_acres: number | null;
  application_rate: string | null;
  total_volume: number | null;
  total_volume_unit: string | null;
  notes: string | null;
}

interface ManualTicketProductPayload {
  [key: string]: string | number | null;
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit: string | null;
  rate_per_acre: number | null;
  rate_per_acre_unit: string | null;
  lot_number: string | null;
  sequence_order: number;
}

interface PersistedUncertainManualTicket {
  version: 1;
  userId: string;
  ticketId: string;
  idempotencyKey: string;
  ticketPayload: ManualTicketPayload;
  products: ManualTicketProductPayload[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uncertainManualTicketStorageKey = (userId: string) =>
  `crx:blend-ticket-manual:uncertain:v1:${userId}`;

const initialManualFormData = () => ({
  customer_id: '',
  ticket_date: localToday(),
  ticket_time: '',
  job_number: '',
  invoice_number: '',
  driver_name: '',
  applicator_name: '',
  mixer_name: '',
  tank_number: '',
  vehicle_info: '',
  field_names: '',
  total_acres: '',
  application_rate: '',
  total_volume: '',
  total_volume_unit: '',
  notes: '',
});

// A retry can wait behind its own first send and be cancelled: lock timeout, statement timeout, deadlock,
// serialization. The retry did nothing, but the first send may still finish.
const RETRY_WAIT_CODES = new Set(['55P03', '57014', '40P01', '40001']);

/**
 * True when no send of this ticket can still finish. Only asked once the ticket was looked up and not found.
 * A lost or slow reply is never settled: the first send may save the ticket after the lookup.
 */
function isSettledRefusal(error: { code?: string }, isRetry: boolean): boolean {
  if (getIdempotencyBindingRejection(error)) return true;
  if (isRetry && RETRY_WAIT_CODES.has(error.code ?? '')) return false;
  return isDefinitiveRpcRejection(error);
}

function isNullableBoundedString(value: unknown, maxLength: number): boolean {
  return value === null || (typeof value === 'string' && value.length <= maxLength);
}

function isNullableFiniteNumber(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

// Kept until the ticket is settled, however long that takes: the retry sends the same ticket id, so it can
// never make a second ticket, while dropping an unsettled one invites the operator to enter it again.
function readPersistedUncertainManualTicket(userId: string): PersistedUncertainManualTicket | null {
  const key = uncertainManualTicketStorageKey(userId);
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    if (raw.length > 128 * 1024) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    const value = JSON.parse(raw) as Partial<PersistedUncertainManualTicket>;
    const payload = value.ticketPayload as Partial<ManualTicketPayload> | undefined;
    const products = Array.isArray(value.products) ? value.products : [];
    const validPayload = payload
      && typeof payload.customer_id === 'string'
      && payload.customer_id.length > 0
      && payload.customer_id.length <= 64
      && isNullableBoundedString(payload.ticket_date, 32)
      && isNullableBoundedString(payload.ticket_time, 64)
      && isNullableBoundedString(payload.job_number, 128)
      && isNullableBoundedString(payload.invoice_number, 128)
      && isNullableBoundedString(payload.driver_name, 256)
      && isNullableBoundedString(payload.applicator_name, 256)
      && isNullableBoundedString(payload.mixer_name, 256)
      && isNullableBoundedString(payload.tank_number, 128)
      && isNullableBoundedString(payload.vehicle_info, 512)
      && isNullableBoundedString(payload.field_names, 2_000)
      && isNullableFiniteNumber(payload.total_acres)
      && isNullableBoundedString(payload.application_rate, 128)
      && isNullableFiniteNumber(payload.total_volume)
      && isNullableBoundedString(payload.total_volume_unit, 64)
      && isNullableBoundedString(payload.notes, 10_000);
    const validProducts = products.length <= 200 && products.every((product, index) => product
      && isNullableBoundedString(product.product_id, 64)
      && typeof product.product_name === 'string'
      && product.product_name.length <= 512
      && typeof product.quantity === 'number'
      && Number.isFinite(product.quantity)
      && isNullableBoundedString(product.unit, 64)
      && isNullableFiniteNumber(product.rate_per_acre)
      && isNullableBoundedString(product.rate_per_acre_unit, 64)
      && isNullableBoundedString(product.lot_number, 256)
      && product.sequence_order === index + 1);
    const valid = value.version === 1
      && value.userId === userId
      && typeof value.ticketId === 'string'
      && UUID_PATTERN.test(value.ticketId)
      && typeof value.idempotencyKey === 'string'
      && value.idempotencyKey.length > 0
      && value.idempotencyKey.length <= 256
      && validPayload
      && validProducts;
    if (!valid) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    return value as PersistedUncertainManualTicket;
  } catch {
    try { window.sessionStorage.removeItem(key); } catch { /* best effort */ }
    return null;
  }
}

export function ManualTicketCreate({ customers, onComplete }: ManualTicketCreateProps) {
  const { profile } = useAuth();
  const formId = useId();
  const { toast } = useToast();
  const { getKey: getCreateKey, resetKey: resetCreateKey } = useIdempotencyKey(
    'create_blend_ticket',
    profile?.id || '',
  );
  const persistedAttemptRef = useRef<PersistedUncertainManualTicket | null>(null);
  const loadedUserIdRef = useRef<string | null | undefined>(undefined);
  const customerPickerRef = useRef<HTMLDivElement>(null);
  const [ticketAttemptId, setTicketAttemptId] = useState<string>(() => crypto.randomUUID());

  const [formData, setFormData] = useState(initialManualFormData);

  const [products, setProducts] = useState<ManualProduct[]>([]);
  const [allProducts, setAllProducts] = useState<PickerProduct[]>([]);
  const [catalogLoadFailed, setCatalogLoadFailed] = useState(false);
  const [unitConversions, setUnitConversions] = useState<UnitConversion[]>([]);
  const [unitLoad, setUnitLoad] = useState<UnitLoadState>('pending');
  const [recipes, setRecipes] = useState<(BlendRecipe & { items: BlendRecipeItem[] })[]>([]);
  const [recipeLookupFailed, setRecipeLookupFailed] = useState(false);
  const [selectedRecipeId, setSelectedRecipeId] = useState('');
  const [saving, setSaving] = useState(false);
  const [attemptUncertain, setAttemptUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<BlendMathWarning[]>([]);

  useEffect(() => {
    customerPickerRef.current?.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus();
  }, []);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  /** Forgets this attempt only. Returns false when it was already settled, or another ticket took its place. */
  const clearPersistedAttempt = (attempt: PersistedUncertainManualTicket): boolean => {
    if (persistedAttemptRef.current?.ticketId === attempt.ticketId) persistedAttemptRef.current = null;
    try {
      if (readPersistedUncertainManualTicket(attempt.userId)?.ticketId !== attempt.ticketId) return false;
      window.sessionStorage.removeItem(uncertainManualTicketStorageKey(attempt.userId));
      return true;
    } catch {
      // Storage is a best-effort reload guard; the current mount is still safe.
      return false;
    }
  };

  /** The form was closed, or another user signed in, while this save was out: leave the form open now alone. */
  const isLate = (attempt: PersistedUncertainManualTicket) =>
    !mountedRef.current || loadedUserIdRef.current !== attempt.userId;

  /** Forgets a settled attempt. A late one is reported by pop-up, unless its retry already reported it. */
  const settleAttempt = (attempt: PersistedUncertainManualTicket, kind: 'success' | 'error', lateMessage: string) => {
    const wasUnsettled = clearPersistedAttempt(attempt);
    if (!isLate(attempt)) return 'current';
    if (wasUnsettled && loadedUserIdRef.current === attempt.userId) toast(kind, lateMessage);
    return 'late';
  };

  const persistAttempt = (attempt: PersistedUncertainManualTicket) => {
    persistedAttemptRef.current = attempt;
    try {
      window.sessionStorage.setItem(
        uncertainManualTicketStorageKey(attempt.userId),
        JSON.stringify(attempt),
      );
    } catch {
      // Privacy/quota settings must not interrupt creation. The exact attempt
      // remains frozen in memory for retry while this component stays mounted.
    }
  };

  useEffect(() => {
    const userId = profile?.id || null;
    const isFirstUserLoad = loadedUserIdRef.current === undefined;
    const userChanged = !isFirstUserLoad && loadedUserIdRef.current !== userId;
    loadedUserIdRef.current = userId;

    if (userChanged) {
      persistedAttemptRef.current = null;
      resetCreateKey();
      setTicketAttemptId(crypto.randomUUID());
      setFormData(initialManualFormData());
      setProducts([]);
      setSelectedRecipeId('');
      setAttemptUncertain(false);
      setError(null);
    }
    if (!userId) return;

    const persisted = readPersistedUncertainManualTicket(userId);
    if (!persisted) return;
    persistedAttemptRef.current = persisted;
    setTicketAttemptId(persisted.ticketId);
    setFormData({
      customer_id: persisted.ticketPayload.customer_id,
      ticket_date: persisted.ticketPayload.ticket_date || localToday(),
      ticket_time: persisted.ticketPayload.ticket_time || '',
      job_number: persisted.ticketPayload.job_number || '',
      invoice_number: persisted.ticketPayload.invoice_number || '',
      driver_name: persisted.ticketPayload.driver_name || '',
      applicator_name: persisted.ticketPayload.applicator_name || '',
      mixer_name: persisted.ticketPayload.mixer_name || '',
      tank_number: persisted.ticketPayload.tank_number || '',
      vehicle_info: persisted.ticketPayload.vehicle_info || '',
      field_names: persisted.ticketPayload.field_names || '',
      total_acres: persisted.ticketPayload.total_acres?.toString() || '',
      application_rate: persisted.ticketPayload.application_rate || '',
      total_volume: persisted.ticketPayload.total_volume?.toString() || '',
      total_volume_unit: persisted.ticketPayload.total_volume_unit || '',
      notes: persisted.ticketPayload.notes || '',
    });
    setProducts(persisted.products.map((product) => ({
      tempId: crypto.randomUUID(),
      product_id: product.product_id,
      product_name: product.product_name,
      quantity: product.quantity,
      unit: product.unit || '',
      rate_per_acre: product.rate_per_acre,
      rate_per_acre_unit: product.rate_per_acre_unit || '',
      lot_number: product.lot_number || '',
    })));
    setAttemptUncertain(true);
    setError('A previous manual ticket save may have completed. Retry this exact ticket before creating another.');
  }, [profile?.id, resetCreateKey]);

  useEffect(() => {
    supabase.from('unit_conversions').select('*').order('unit').then(({ data, error }) => {
      if (error) {
        // The unit fields are pickers, not free text, so an empty list leaves the
        // operator no way to enter a unit at all. Say so instead of failing quietly.
        Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_unit_conversions' } });
        setUnitLoad('failed');
        // A recovered uncertain attempt does not need the list; keep its own instruction on screen.
        setError((current) => (persistedAttemptRef.current ? current : 'Failed to load Units. Retry before creating this ticket.'));
        return;
      }
      setUnitConversions((data || []) as UnitConversion[]);
      setUnitLoad('loaded');
    });
  }, []);

  useEffect(() => {
    const loadData = async () => {
      // Goal 4: the catalog is read whole, page by page; one request would stop
      // silently at the server's row cap.
      const { data: prodData, error: prodError } = await fetchAllRows((from, to) => supabase
        .from('products')
        .select(`${PRODUCT_COLUMNS}, product_family:product_families(name)`, { count: 'exact' })
        .eq('is_active', true)
        .order('product_name')
        .order('id')
        .range(from, to));
      if (prodError) {
        Sentry.captureException(toSentryError(prodError), { extra: { context: 'Failed to load products' } });
        // A recovered uncertain attempt does not need the catalog; keep its own instruction on screen.
        setError((current) => (persistedAttemptRef.current ? current : 'Failed to load Products. Close this window and open it again to retry.'));
        // Never keep a previous or partial catalog; products and saving stay blocked.
        setAllProducts([]);
        setCatalogLoadFailed(true);
      } else {
        setAllProducts((prodData || []) as unknown as PickerProduct[]);
        setCatalogLoadFailed(false);
      }

      // Fetch active blend recipes with their items
      try {
        const { data: recipeData, error: recipeError } = await supabase
          .from('blend_recipes')
          .select('*, items:blend_recipe_items(*)')
          .eq('is_active', true)
          .is('deleted_at', null)
          .order('name');
        if (recipeError) throw recipeError;
        if (recipeData) setRecipes(recipeData as unknown as (BlendRecipe & { items: BlendRecipeItem[] })[]);
      } catch (error) {
        Sentry.captureException(toSentryError(error), { extra: { context: 'Failed to load recipes' } });
        setRecipeLookupFailed(true);
      }
    };
    loadData();
  }, []);

  function applyRecipe(recipeId: string) {
    // A recipe line picks its units by the catalog's product form, so it waits for a catalog that loaded.
    if (catalogLoadFailed) return;
    setSelectedRecipeId(recipeId);
    if (!recipeId) return;

    const recipe = recipes.find((r) => r.id === recipeId);
    if (!recipe || !recipe.items) return;

    const recipeProducts: ManualProduct[] = recipe.items
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((item) => ({
        tempId: crypto.randomUUID(),
        product_id: item.product_id,
        product_name: item.product_name,
        quantity: item.quantity,
        unit: item.unit,
        rate_per_acre: item.rate_per_acre,
        // A recipe does not store the unit its rate was written in, so it is asked, never guessed (issue 4784).
        rate_per_acre_unit: '',
        lot_number: '',
      }));

    setProducts(recipeProducts);
  }

  const weightLines = useMemo(() => products.map((p) => ({ product_id: p.product_id, product_name: p.product_name,
    quantity: p.quantity, unit: p.unit || null,
    catalogForm: allProducts.find((candidate) => candidate.id === p.product_id)?.product_form ?? null })), [products, allProducts]);
  const ticketWeights = useTicketWeights({ ticketId: null, pageRead: null, lines: weightLines,
    headerTotal: null, headerUnit: null });

  useEffect(() => {
    const ticketData = {
      total_acres: formData.total_acres ? parseFloat(formData.total_acres) : null,
      total_volume: formData.total_volume ? parseFloat(formData.total_volume) : null,
      total_volume_unit: formData.total_volume_unit || null,
      application_rate: formData.application_rate || null,
    };
    const productData = products.map(p => {
      // The rate check guards a billing path: create_invoice_from_blend_ticket
      // prices each line from rate_per_acre and its unit. This form does not save a
      // rate without its unit, so such a line is left out of the check (no rate)
      // instead of being compared in the product's usual unit, which is a guess.
      const catalog = allProducts.find((candidate) => candidate.id === p.product_id);
      return {
        product_name: p.product_name,
        quantity: p.quantity,
        unit: p.unit || null,
        rate_per_acre: rateNeedsUnit(p) ? null : p.rate_per_acre,
        rate_per_acre_unit: p.rate_per_acre_unit || null,
        product_form: catalog?.product_form ?? null,
        product_rate_unit: catalog?.rate_unit ?? null,
        product_inventory_unit: catalog?.inventory_unit || catalog?.unit_size || null,
      };
    });
    setWarnings(validateBlendMath(ticketData, productData, ticketWeights.options));
    // application_rate belongs in these deps: the tank check reads it, so leaving
    // it out would freeze the warning at whatever it was before the operator typed.
  }, [products, allProducts, formData.total_acres, formData.total_volume, formData.total_volume_unit, formData.application_rate, ticketWeights.options]);

  function addProduct() {
    if (catalogLoadFailed) return;
    setProducts([
      ...products,
      {
        tempId: crypto.randomUUID(),
        product_id: null,
        product_name: '',
        quantity: 0,
        unit: '',
        rate_per_acre: null,
        rate_per_acre_unit: '',
        lot_number: '',
      },
    ]);
  }

  function updateProduct(tempId: string, field: keyof ManualProduct, value: string | number | null) {
    // Functional updater: the product-select onChange fires updateProduct twice back-to-back
    // (product_id then product_name). Reading `products` from the closure made the second call
    // overwrite the first (product_id was lost -> $0 pricing / FK crash on create-order). Using
    // the previous-state form composes both updates correctly.
    setProducts(prev => prev.map(p => (p.tempId === tempId ? { ...p, [field]: value } : p)));
  }

  function removeProduct(tempId: string) {
    setProducts(products.filter(p => p.tempId !== tempId));
  }

  // The message box is at the top of a long form; the pop-up is seen from the Create Ticket button.
  function showSaveError(message: string) {
    setError(message);
    toast('error', message);
  }

  async function handleSave() {
    if (!profile) return;
    setError(null);

    if (!formData.customer_id) {
      showSaveError('Please select a customer before saving.');
      return;
    }

    // A recovered uncertain attempt re-sends its frozen payload and does not read the catalog.
    if (catalogLoadFailed && !attemptUncertain) {
      showSaveError('Failed to load Products. Close this window and open it again to retry.');
      return;
    }

    // Only block when the missing list is actually costing the ticket a unit. A recovered uncertain
    // attempt re-sends its frozen payload unchanged, so neither unit check applies to it.
    const unitBlock = attemptUncertain ? null : blockedUnitSaveMessage(
      unitLoad,
      unitConversions,
      products.some((p) => !p.unit || rateNeedsUnit(p)),
    );
    if (unitBlock) {
      showSaveError(unitBlock);
      return;
    }

    // The invoice reads a blank rate unit as the product's usual unit, so a rate is not saved without one.
    const missingRateUnit = attemptUncertain ? [] : products.filter(rateNeedsUnit);
    if (missingRateUnit.length > 0) {
      const names = missingRateUnit.map((p) => p.product_name || 'unnamed product').join(', ');
      showSaveError(`Pick the rate unit (per acre) for: ${names}. The invoice is worked out from the rate and its unit.`);
      return;
    }

    setSaving(true);
    let sent: PersistedUncertainManualTicket | null = null;

    try {
      const ticketPayload: ManualTicketPayload = {
        customer_id: formData.customer_id,
        ticket_date: formData.ticket_date || null,
        ticket_time: formData.ticket_time || null,
        job_number: formData.job_number || null,
        invoice_number: formData.invoice_number || null,
        driver_name: formData.driver_name || null,
        applicator_name: formData.applicator_name || null,
        mixer_name: formData.mixer_name || null,
        tank_number: formData.tank_number || null,
        vehicle_info: formData.vehicle_info || null,
        field_names: formData.field_names || null,
        total_acres: formData.total_acres ? parseFloat(formData.total_acres) : null,
        application_rate: formData.application_rate || null,
        total_volume: formData.total_volume ? parseFloat(formData.total_volume) : null,
        total_volume_unit: formData.total_volume_unit || null,
        notes: formData.notes || null,
      };
      const productPayload: ManualTicketProductPayload[] = products.map((product, index) => ({
        product_id: product.product_id,
        product_name: product.product_name,
        quantity: product.quantity,
        unit: product.unit || null,
        rate_per_acre: product.rate_per_acre,
        rate_per_acre_unit: product.rate_per_acre_unit || null,
        lot_number: product.lot_number || null,
        sequence_order: index + 1,
      }));
      const attempt: PersistedUncertainManualTicket = attemptUncertain && persistedAttemptRef.current
        ? persistedAttemptRef.current
        : {
            version: 1,
            userId: profile.id,
            ticketId: ticketAttemptId,
            idempotencyKey: getCreateKey(),
            ticketPayload,
            products: productPayload,
          };

      // Persist before the request so a reload while the RPC is in flight still
      // recovers the exact identity and payload instead of creating a duplicate.
      persistAttempt(attempt);
      sent = attempt;
      const { data, error: createError } = await supabase.rpc('create_blend_ticket', {
        p_ticket_id: attempt.ticketId,
        p_ticket_payload: attempt.ticketPayload,
        p_products: attempt.products,
        p_images: [],
        p_enqueue_ocr: false,
        p_performed_by: profile.id,
        p_idempotency_key: attempt.idempotencyKey,
      });

      if (createError) {
        const lookup = await supabase
          .from('blend_tickets')
          .select('id')
          .eq('id', attempt.ticketId)
          .maybeSingle();
        if (lookup.error || (!lookup.data && !isSettledRefusal(createError, attemptUncertain))) {
          throw new Error(`Save outcome is uncertain. Retry this same ticket without editing: ${createError.message}`);
        }
        if (!lookup.data) {
          if (settleAttempt(attempt, 'error', 'The blend ticket from the form you closed was not saved. Enter it again.') === 'late') return;
          resetCreateKey();
          setTicketAttemptId(crypto.randomUUID());
          setAttemptUncertain(false);
          throw createError;
        }
      } else {
        const result = assertRpcResult<{
          success: boolean;
          ticket_id: string;
          ticket_number: string;
        }>(data, 'create_blend_ticket');
        if (!result.success || result.ticket_id !== attempt.ticketId) {
          throw new Error('Blend ticket retry identity mismatch');
        }
      }

      if (settleAttempt(attempt, 'success', 'The blend ticket from the form you closed was saved. Refresh the page to see it in the list.') === 'late') return;
      resetCreateKey();
      setTicketAttemptId(crypto.randomUUID());
      setAttemptUncertain(false);
      // DM-2: the ticket keeps the weight in use at save; say so when that differs from the preview.
      void warnWeightsChangedWhileSaving(attempt.ticketId, weightLines, ticketWeights,
        (message) => toast('warning', message), 'manual_ticket_saved_weights');
      onComplete();
    } catch (err: unknown) {
      Sentry.captureException(
        toSentryError(err),
        { extra: { context: 'Error creating manual ticket' } },
      );
      // Still unsettled: its record stays, and the form offers the retry when it is opened again.
      if (sent && isLate(sent)) return;
      const message = err instanceof Error ? err.message : 'Failed to create ticket';
      if (persistedAttemptRef.current) {
        setAttemptUncertain(true);
        showSaveError(message.toLowerCase().includes('outcome is uncertain')
          ? message
          : `Save outcome is uncertain. Retry this same ticket without editing: ${message}`);
      } else {
        showSaveError(message);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <fieldset disabled={saving || attemptUncertain} className="contents">
      <Card className="p-6">
        <h2 className="text-lg font-semibold mb-4">Create Manual Blend Ticket</h2>

        {error && (
          <div className="mb-4 bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 text-sm">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div ref={customerPickerRef} className="md:col-span-2">
            <label htmlFor={formId + '-customer'} className="block text-sm font-medium text-gray-700 mb-1">Customer</label>
            <SearchableSelect
              id={formId + '-customer'}
              options={customers.map((customer) => ({ value: customer.id, label: customer.farm_name }))}
              value={formData.customer_id}
              onChange={(value) => setFormData({ ...formData, customer_id: value })}
              placeholder="Select Customer"
            />
          </div>

          <div>
            <label htmlFor={formId + '-date'} className="block text-sm font-medium text-gray-700 mb-1">Ticket Date</label>
            <Input
              id={formId + '-date'}
              type="date"
              value={formData.ticket_date}
              onChange={(e) => setFormData({ ...formData, ticket_date: e.target.value })}
            />
          </div>

          <div>
            <label htmlFor={formId + '-time'} className="block text-sm font-medium text-gray-700 mb-1">Ticket Time</label>
            <Input
              id={formId + '-time'}
              type="text"
              value={formData.ticket_time}
              onChange={(e) => setFormData({ ...formData, ticket_time: e.target.value })}
              placeholder="e.g. 2:30 PM"
            />
          </div>

          <div>
            <label htmlFor={formId + '-job'} className="block text-sm font-medium text-gray-700 mb-1">Job #</label>
            <Input
              id={formId + '-job'}
              type="text"
              value={formData.job_number}
              onChange={(e) => setFormData({ ...formData, job_number: e.target.value })}
              placeholder="Job / work order number"
            />
          </div>

          <div>
            <label htmlFor={formId + '-invoice'} className="block text-sm font-medium text-gray-700 mb-1">Invoice #</label>
            <Input
              id={formId + '-invoice'}
              type="text"
              value={formData.invoice_number}
              onChange={(e) => setFormData({ ...formData, invoice_number: e.target.value })}
              placeholder="Invoice reference"
            />
          </div>

          <div>
            <label htmlFor={formId + '-driver'} className="block text-sm font-medium text-gray-700 mb-1">Driver Name</label>
            <Input
              id={formId + '-driver'}
              type="text"
              value={formData.driver_name}
              onChange={(e) => setFormData({ ...formData, driver_name: e.target.value })}
              placeholder="Enter driver name"
            />
          </div>

          <div>
            <label htmlFor={formId + '-applicator'} className="block text-sm font-medium text-gray-700 mb-1">Applicator Name</label>
            <Input
              id={formId + '-applicator'}
              type="text"
              value={formData.applicator_name}
              onChange={(e) => setFormData({ ...formData, applicator_name: e.target.value })}
              placeholder="Enter applicator name"
            />
          </div>

          <div>
            <label htmlFor={formId + '-mixer'} className="block text-sm font-medium text-gray-700 mb-1">Mixer Name</label>
            <Input
              id={formId + '-mixer'}
              type="text"
              value={formData.mixer_name}
              onChange={(e) => setFormData({ ...formData, mixer_name: e.target.value })}
              placeholder="Person who mixed the blend"
            />
          </div>

          <div>
            <label htmlFor={formId + '-tank'} className="block text-sm font-medium text-gray-700 mb-1">Tank #</label>
            <Input
              id={formId + '-tank'}
              type="text"
              value={formData.tank_number}
              onChange={(e) => setFormData({ ...formData, tank_number: e.target.value })}
              placeholder="Enter tank number"
            />
          </div>

          <div>
            <label htmlFor={formId + '-vehicle'} className="block text-sm font-medium text-gray-700 mb-1">Vehicle</label>
            <Input
              id={formId + '-vehicle'}
              type="text"
              value={formData.vehicle_info}
              onChange={(e) => setFormData({ ...formData, vehicle_info: e.target.value })}
              placeholder="Vehicle / rig description"
            />
          </div>

          <div>
            <label htmlFor={formId + '-fields'} className="block text-sm font-medium text-gray-700 mb-1">Field Names / Locations</label>
            <Input
              id={formId + '-fields'}
              type="text"
              value={formData.field_names}
              onChange={(e) => setFormData({ ...formData, field_names: e.target.value })}
              placeholder="Comma-separated field names"
            />
          </div>

          <div>
            <label htmlFor={formId + '-acres'} className="block text-sm font-medium text-gray-700 mb-1">Total Acres</label>
            <Input
              id={formId + '-acres'}
              type="number"
              step="0.01"
              value={formData.total_acres}
              onChange={(e) => setFormData({ ...formData, total_acres: e.target.value })}
              placeholder="0"
            />
          </div>

          <div>
            <label htmlFor={formId + '-application-rate'} className="block text-sm font-medium text-gray-700 mb-1">Application Rate</label>
            <Input
              id={formId + '-application-rate'}
              type="text"
              value={formData.application_rate}
              onChange={(e) => setFormData({ ...formData, application_rate: e.target.value })}
              placeholder="e.g. 10 gal/acre"
            />
          </div>

          <div>
            <label htmlFor={formId + '-volume'} className="block text-sm font-medium text-gray-700 mb-1">Total Volume</label>
            <div className="flex gap-2">
              <Input
                type="number"
                step="0.01"
                id={formId + '-volume'}
                value={formData.total_volume}
                onChange={(e) => setFormData({ ...formData, total_volume: e.target.value })}
                placeholder="0"
              />
              <Input
                type="text"
                aria-label="Total volume unit"
                value={formData.total_volume_unit}
                onChange={(e) => setFormData({ ...formData, total_volume_unit: e.target.value })}
                placeholder="gal"
                className="w-24"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <label htmlFor={formId + '-notes'} className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
            <textarea
              id={formId + '-notes'}
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              placeholder="Add notes..."
              rows={3}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
        </div>
      </Card>

      {/* Recipe Quick-Fill */}
      {recipeLookupFailed && (
        <p role="status" className="text-sm text-red-700">Saved recipes could not be loaded. You can still add products manually.</p>
      )}
      {recipes.length > 0 && (
        <Card className="p-6">
          <div className="flex items-center gap-2 mb-3">
            <Beaker className="h-5 w-5 text-crx-green" />
            <h2 className="text-lg font-semibold">Apply Saved Recipe</h2>
          </div>
          <p className="text-sm text-gray-500 mb-3">
            Select a saved blend recipe to pre-fill the products list below.
          </p>
          <select
            aria-label="Saved recipe"
            value={selectedRecipeId}
            onChange={(e) => applyRecipe(e.target.value)}
            disabled={catalogLoadFailed}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          >
            <option value="">-- Choose a recipe --</option>
            {recipes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.crop_type ? ` (${r.crop_type})` : ''}
                {r.timing ? ` - ${r.timing}` : ''}
                {` — ${r.items?.length || 0} products`}
              </option>
            ))}
          </select>
        </Card>
      )}

      <Card className="p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">Products</h2>
          <Button size="sm" onClick={addProduct} disabled={catalogLoadFailed}>
            <Plus className="h-4 w-4" />
            Add Product
          </Button>
        </div>

        <div className="space-y-4">
          {ticketWeights.status !== 'loading' && products.length > 0 && (
            <p className="text-sm text-gray-600" data-testid="ticket-total-weight">
              {ticketWeights.total}. Current approved weights; the weight in use when you save is kept with the ticket.
            </p>
          )}
          {products.map((product, index) => {
            const catalog = allProducts.find((candidate) => candidate.id === product.product_id);
            const productForm = catalog?.product_form ?? null;
            return (
            <div key={product.tempId} className="grid grid-cols-12 gap-3 items-start p-4 bg-gray-50 rounded-lg">
              <div className="col-span-12 md:col-span-3">
                <label htmlFor={product.tempId + '-product'} className="block text-xs font-medium text-gray-700 mb-1">Product</label>
                <SearchableSelect
                  id={product.tempId + '-product'}
                  options={allProducts.map((p) => ({ value: p.id, label: productOptionLabel(p) }))}
                  value={product.product_id || ''}
                  onChange={(value) => {
                    updateProduct(product.tempId, 'product_id', value || null);
                    // The rate unit was picked for another product, or for none; ask again.
                    if ((product.product_id || '') !== value) updateProduct(product.tempId, 'rate_per_acre_unit', '');
                    const selected = allProducts.find(p => p.id === value);
                    if (selected) {
                      updateProduct(product.tempId, 'product_name', selected.product_name);
                    }
                  }}
                  placeholder="Select Product"
                />
                {allProducts.find((candidate) => candidate.id === product.product_id) && (
                  <ProductOptionDetails product={allProducts.find((candidate) => candidate.id === product.product_id)!} />
                )}
              </div>

              <div className="col-span-4 md:col-span-1">
                <label htmlFor={product.tempId + '-qty'} className="block text-xs font-medium text-gray-700 mb-1">Qty</label>
                <NumberBox
                  id={product.tempId + '-qty'}
                  step="0.01"
                  value={product.quantity || ''}
                  onText={(text) => updateProduct(product.tempId, 'quantity', parseFloat(text) || 0)}
                  className="w-full px-3 py-2.5 text-sm text-nav-dark bg-white border border-gray-300 rounded-lg placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:opacity-50 disabled:bg-gray-50 transition-colors duration-150"
                />
              </div>

              <div className="col-span-4 md:col-span-1">
                <label className="block text-xs font-medium text-gray-700 mb-1">Unit</label>
                <UnitSelect
                  unitConversions={unitConversions}
                  form={productForm}
                  inventoryUnit={catalog?.inventory_unit}
                  value={product.unit}
                  onChange={(value) => updateProduct(product.tempId, 'unit', value)}
                  disabled={saving || attemptUncertain}
                  ariaLabel={`Quantity unit for ${product.product_name || 'product'}`}
                />
              </div>

              <div className="col-span-4 md:col-span-2">
                <label htmlFor={product.tempId + '-rate'} className="block text-xs font-medium text-gray-700 mb-1">Rate/Acre</label>
                <Input
                  id={product.tempId + '-rate'}
                  type="number"
                  step="0.01"
                  value={product.rate_per_acre ?? ''}
                  onChange={(e) => updateProduct(product.tempId, 'rate_per_acre', e.target.value ? parseFloat(e.target.value) : null)}
                />
              </div>

              <div className="col-span-4 md:col-span-1">
                <label className="block text-xs font-medium text-gray-700 mb-1">Rate unit (per acre)</label>
                <UnitSelect
                  unitConversions={unitConversions}
                  form={productForm}
                  inventoryUnit={catalog?.inventory_unit || catalog?.unit_size}
                  value={product.rate_per_acre_unit}
                  onChange={(value) => updateProduct(product.tempId, 'rate_per_acre_unit', value)}
                  disabled={saving || attemptUncertain}
                  ariaLabel={`Rate unit per acre for ${product.product_name || 'product'}`}
                />
              </div>

              <div className="col-span-6 md:col-span-3">
                <label htmlFor={product.tempId + '-lot'} className="block text-xs font-medium text-gray-700 mb-1">Lot Number</label>
                <Input
                  id={product.tempId + '-lot'}
                  type="text"
                  value={product.lot_number}
                  onChange={(e) => updateProduct(product.tempId, 'lot_number', e.target.value)}
                  placeholder="Lot #"
                />
              </div>

              <div className="col-span-2 md:col-span-1 flex items-end">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove product ${index + 1}`}
                  onClick={() => removeProduct(product.tempId)}
                  className="text-red-600 hover:text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {ticketWeights.lines[index] && (
                <p className="col-span-12 text-xs text-gray-600" data-testid="ticket-line-weight">
                  Weight: {ticketWeights.lines[index].text}
                </p>
              )}
            </div>
            );
          })}

          {products.length === 0 && (
            <p className="text-center text-gray-500 py-8">
              No products added yet. Click "Add Product" to get started.
            </p>
          )}
        </div>
      </Card>

      </fieldset>

      {/* Two tiers, deliberately. A "couldn't check this" note is the COMMON case
          on a real ticket, and rendering it in the same alarmed amber as a genuine
          mismatch is how a banner gets trained into wallpaper. Only a comparison
          that actually ran and disagreed gets the warning styling. */}
      {warnings.some((w) => w.level === 'mismatch') && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 space-y-1">
          <div className="flex items-center gap-2 text-yellow-800 font-medium text-sm">
            <AlertCircle className="h-4 w-4" />
            Math Validation Warnings
          </div>
          {warnings.filter((w) => w.level === 'mismatch').map((w, i) => (
            <p key={i} className="text-sm text-yellow-700 ml-6">- {w.message}</p>
          ))}
        </div>
      )}

      {warnings.some((w) => w.level === 'unchecked') && (
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 space-y-1">
          <div className="text-gray-600 font-medium text-sm">Not automatically checked</div>
          {warnings.filter((w) => w.level === 'unchecked').map((w, i) => (
            <p key={i} className="text-sm text-gray-500 ml-2">- {w.message}</p>
          ))}
        </div>
      )}

      <div className="flex justify-end gap-3">
        <Button variant="secondary" onClick={onComplete}>
          Cancel
        </Button>
        <Button onClick={handleSave} disabled={saving || (catalogLoadFailed && !attemptUncertain)}>
          <Save className="h-4 w-4" />
          {saving ? 'Saving...' : attemptUncertain ? 'Retry Same Ticket' : 'Create Ticket'}
        </Button>
      </div>
    </div>
  );
}
