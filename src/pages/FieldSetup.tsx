import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Save, Trash2, MapPin, ChevronDown, ChevronUp, AlertTriangle, Eye, EyeOff, MapPinned, MousePointerSquareDashed, X } from 'lucide-react';
import Card, { CardHeader } from '../components/ui/Card';
import Button from '../components/ui/Button';
import { LoadFailedState } from '../components/ui/EmptyState';
import Input from '../components/ui/Input';
import UnsavedChangesModal from '../components/ui/UnsavedChangesModal';
import ConfirmModal from '../components/ui/ConfirmModal';
import CustomerSearchPicker from '../components/customers/CustomerSearchPicker';
import CRXMap from '../components/map/CRXMap';
import MeasureTool from '../components/map/MeasureTool';
import DrawLayer, { type DrawnPolygon } from '../components/map/DrawLayer';
import AddressSearch from '../components/map/AddressSearch';
import FieldBoundaryLayer from '../components/map/FieldBoundaryLayer';
import FieldObstacleLayer from '../components/map/FieldObstacleLayer';
import FieldMarkerPanel, { MarkerTypeFilter } from '../components/map/FieldMarkerPanel';
import FieldMarkerEditor from '../components/map/FieldMarkerEditor';
import { Layer, Source } from 'react-map-gl/maplibre';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { useFieldMarkers } from '../hooks/useFieldMarkers';
import { useFieldMarkerEditor } from '../hooks/useFieldMarkerEditor';
import { supabase, assertRpcResult, rpcAuthErrorMessage } from '../lib/db';
import { getCachedFieldsGeojson, invalidateFieldsGeojsonCache, type FieldsGeojsonRow } from '../lib/fieldsGeojsonCache';
import { lookupPlss, type PlssLookupResult } from '../lib/plssLookup';
import { CsbLookupError, findCsbFeatureAt, type CsbFeature } from '../lib/csbLookup';
import { CsbAdoptError, csbFeatureToDrawnParts } from '../lib/csbAdopt';
import { canRemoveSingleBoundary } from '../lib/fieldBoundaryState';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { fingerprintIntentPayload, getIdempotencyMismatchResult } from '../lib/idempotency';
import { Sentry } from '../lib/sentry';
import { computeBounds } from '../hooks/useFitBounds';
import {
  buildBoundaryGeometry,
  boundaryRpcGeometry,
  billableAcres,
  isAcreDivergent,
  acreDivergencePct,
  isAcreInBand,
  ACRE_BAND_MIN,
  ACRE_BAND_MAX,
} from '../lib/fieldGeometry';
import turfCentroid from '@turf/centroid';
import turfArea from '@turf/area';
import { JOB_FIELD_PICKER_MAP_LIMIT, mapFieldsForJobPicker } from '../components/jobs/jobFieldPicker';
import { canEnterObstacleMode } from '../lib/fieldObstacles';
import type { Feature, MultiPolygon, Polygon } from 'geojson';
import type { Field } from '../types';
import type { Json } from '../types/supabase';
import { toSentryError } from '../lib/sentryError';
import { localToday } from '../lib/dateUtils';
import FieldSplitHistory from '../components/fields/FieldSplitHistory';
import { loadFieldSplit, type SplitVersion } from '../lib/fieldSplitLoad';
import {
  clearSplitSaveKey,
  evenMicroShares,
  MICRO_100,
  microToExactPct,
  microToPctText,
  payerNoteChanges,
  staleNoteIds,
  pctTextToMicro,
  splitProblem,
  splitSaveErrorMessage,
  savedStateMoved,
  splitSaveKey,
} from '../lib/fieldSplit';

// One payer row of the split being edited: the typed text plus its exact micro-percent (null while blank/invalid).
interface BillingSplit {
  customer_id: string;
  customer_name: string;
  productText: string;
  productMicro: number | null;
  appText: string;
  appMicro: number | null;
}

const splitRowsFrom = (version: SplitVersion | null): BillingSplit[] =>
  (version?.payers ?? []).map((p) => ({
    customer_id: p.customer_id,
    customer_name: p.customer_name,
    productText: microToPctText(p.product_share_micro_pct),
    productMicro: p.product_share_micro_pct,
    appText: microToPctText(p.application_share_micro_pct),
    appMicro: p.application_share_micro_pct,
  }));
const splitShape = (rows: BillingSplit[]) =>
  JSON.stringify(rows.map((r) => [r.customer_id, r.productMicro, r.appMicro]).sort());

const normalizeFieldDetail = (value: string | number | boolean | null | undefined) => value === '' ? null : value ?? null;
// #3095: a field with no stored irrigation value (NULL) is saved as false, so NULL and false are the same value here.
// Otherwise checking then unchecking Irrigation would send it as changed and undo another user's change.
const normalizeFieldColumn = (column: string, value: string | number | boolean | null | undefined) =>
  column === 'irrigation' ? Boolean(value) : normalizeFieldDetail(value);

function fieldPayloadOf(field: Partial<Field>) {
  return {
    customer_id: field.customer_id,
    field_name: field.field_name,
    legal_description: field.legal_description || null,
    county: field.county || null,
    state: field.state || 'IL',
    // Send the loaded (server-authoritative) total_acres — never a client preview/estimate,
    // so we can never persist a value the acreage RPC would reject. The acreage RPCs own the
    // precise total_acres when geometry/override change; a successful one syncs it back below.
    total_acres: field.total_acres ?? null,
    fsa_farm_number: field.fsa_farm_number || null,
    fsa_tract_number: field.fsa_tract_number || null,
    fsa_field_number: field.fsa_field_number || null,
    crop_type: field.crop_type || null,
    soil_type: field.soil_type || null,
    irrigation: field.irrigation || false,
    notes: field.notes || null,
    is_active: field.is_active ?? true,
  };
}

const readFieldDetails = (id: string) => supabase
  .from('fields')
  .select('*, customer:customers!fields_customer_id_fkey(farm_name)')
  .eq('id', id)
  .maybeSingle();

const FIELD_CONTEXT_OVERLAY_STORAGE_KEY = 'crx.fieldSetup.showOtherFieldBoundaries';
const BOUNDS_CHANGE_EPSILON = 0.000001;

interface OverlappingField {
  field_id?: unknown;
  field_name?: unknown;
  overlap_pct?: unknown;
}

function isOverlappingField(value: unknown): value is OverlappingField {
  return typeof value === 'object' && value !== null;
}

function isBoundaryGeometry(value: unknown): value is Polygon | MultiPolygon {
  if (!value || typeof value !== 'object') return false;
  const geometry = value as { type?: unknown; coordinates?: unknown };
  return (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') && Array.isArray(geometry.coordinates);
}

function boundaryPartsFromGeometry(geometry: Polygon | MultiPolygon, fieldId: string): DrawnPolygon[] {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons.map((coordinates, index) => {
    const polygon: Feature<Polygon> = {
      type: 'Feature',
      id: `legacy-${fieldId}-${index}`,
      properties: {},
      geometry: { type: 'Polygon', coordinates },
    };
    return {
      drawId: `legacy-${fieldId}-${index}`,
      polygon,
      acres: Math.round((turfArea(polygon) / 4046.8564224) * 100) / 100,
      label: `Part ${index + 1}`,
    };
  });
}

// One fresh page per field: moving between fields (or to New Field) on the same route would
// otherwise keep the previous field's form, billing splits and in-flight reads, and Save sends
// the whole form and split list.

type SavedPartRow = { id: string; polygon_geojson: object; label: string | null; acres: number | null; sort_order: number };

function savedPartsToDrawn(rows: SavedPartRow[]): DrawnPolygon[] {
  return rows.map((p, i) => ({
    drawId: p.id,
    // id MUST mirror drawId so DrawLayer/MapboxDraw maps a later edit/delete of this
    // saved polygon back to the right row (it matches by feature.id === drawId).
    polygon: { type: 'Feature' as const, id: p.id, properties: {}, geometry: p.polygon_geojson as GeoJSON.Polygon },
    acres: p.acres ?? 0,
    label: p.label || `Part ${i + 1}`,
  }));
}

export default function FieldSetup() {
  const { id } = useParams();
  const { profile } = useAuth();
  return <FieldSetupPage key={(profile?.id ?? '') + ':' + (id ?? 'none')} />;
}

function FieldSetupPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { profile } = useAuth();
  const saveFieldIdem = useIdempotencyKey('save_field', profile?.id || '');
  // Only the latest attempt keeps its retry key: going back to an older edit applies it again instead of
  // replaying a result that a later edit may have replaced.
  const lastFieldSaveScopeRef = useRef<string | null>(null);
  // The details the first attempt of a new field sent: if a retry changes them, its reply may be the earlier field.
  const firstNewAttemptRef = useRef<string | null>(null);
  const saveFieldBoundaryIdem = useIdempotencyKey('set_field_boundary', profile?.id || '');
  const saveFieldOverrideIdem = useIdempotencyKey('set_field_override_acres', profile?.id || '');
  const isNew = id === 'new';

  const [field, setField] = useState<Partial<Field>>({
    field_name: '',
    customer_id: '',
    legal_description: '',
    county: '',
    state: 'IL',
    total_acres: undefined,
    fsa_farm_number: '',
    fsa_tract_number: '',
    fsa_field_number: '',
    crop_type: '',
    soil_type: '',
    irrigation: false,
    notes: '',
    is_active: true,
  });

  const [billingSplits, setBillingSplits] = useState<BillingSplit[]>([]);
  // FP-1: the split is saved as a dated version; notes are per payer and never make a version.
  // Refreshed on every load, so a tab left open overnight labels a version saved today correctly.
  const [today, setToday] = useState(localToday);
  const [payerNotes, setPayerNotes] = useState<Record<string, string>>({});
  const [splitHistory, setSplitHistory] = useState<SplitVersion[]>([]);
  // Notes can be kept for current payers and anyone on a saved version (the database accepts both).
  const notePayerIds = useMemo(
    () => [...billingSplits.map((r) => r.customer_id), ...splitHistory.flatMap((v) => v.payers.map((p) => p.customer_id))],
    [billingSplits, splitHistory],
  );
  // Earlier payers no longer in the split: their notes stay viewable and editable (office only).
  const pastPayers = useMemo(() => {
    const current = new Set(billingSplits.map((r) => r.customer_id));
    const seen = new Map<string, string>();
    for (const v of splitHistory) for (const p of v.payers) {
      if (!current.has(p.customer_id) && !seen.has(p.customer_id)) seen.set(p.customer_id, p.customer_name);
    }
    return [...seen].map(([customer_id, customer_name]) => ({ customer_id, customer_name }));
  }, [billingSplits, splitHistory]);
  const [inForceSplit, setInForceSplit] = useState<SplitVersion | null>(null);
  const loadedNotesRef = useRef<Record<string, string>>({});
  // What the user last saw (stale-save warning baseline): a failed save's refresh must not adopt someone else's newer
  // split or note over the user's own unsaved edit to it, or the retry would replace it without a warning.
  const seenVersionIdRef = useRef<string | null>(null);
  const seenNotesRef = useRef<Record<string, string>>({});
  const [loading, setLoading] = useState(!isNew);
  // The field's read failed: say so, never "Field not found" or a form missing its saved values (To-Do 10.5).
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);

  // Map / geo state
  const [boundaryGeoJSON, setBoundaryGeoJSON] = useState<Feature<Polygon | MultiPolygon> | null>(null);
  const [drawnPolygons, setDrawnPolygons] = useState<DrawnPolygon[]>([]);
  const [geometryDirty, setGeometryDirty] = useState(false);                 // boundary drawn/changed this session?
  const loadedOverrideRef = useRef<number | null>(null);                     // override_acres at load (to detect changes)
  const loadedHadBoundaryRef = useRef(false);                                // did the loaded field have a saved boundary? (read by the async save)
  // Render-side mirror of loadedHadBoundaryRef, so the map's "remove the only part" control
  // re-renders when it changes instead of relying on an unrelated state update.
  const [hasSavedBoundary, setHasSavedBoundary] = useState(false);
  const [mapCenter, setMapCenter] = useState<[number, number] | undefined>(undefined);
  const [mapZoom, setMapZoom] = useState<number | undefined>(undefined);
  const [markerMapReady, setMarkerMapReady] = useState(false);
  const [initialBounds, setInitialBounds] = useState<ReturnType<typeof computeBounds>>(null);
  const [cameraTarget, setCameraTarget] = useState<{ center: [number, number]; zoom: number } | null>(null);
  const [mapSearchFocused, setMapSearchFocused] = useState(false);
  const [overlayMapCenter, setOverlayMapCenter] = useState<[number, number]>([-89, 40]);
  const [otherFields, setOtherFields] = useState<FieldsGeojsonRow[]>([]);
  const [showOtherFieldBoundaries, setShowOtherFieldBoundaries] = useState(() => {
    try {
      return window.localStorage.getItem(FIELD_CONTEXT_OVERLAY_STORAGE_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [partPendingDelete, setPartPendingDelete] = useState<DrawnPolygon | null>(null);
  const [legalLookupLoading, setLegalLookupLoading] = useState(false);
  const [pendingLegalLookup, setPendingLegalLookup] = useState<PlssLookupResult | null>(null);
  const [markerFilter, setMarkerFilter] = useState('');
  const [adoptCsbMode, setAdoptCsbMode] = useState(false);
  const [csbLookupLoading, setCsbLookupLoading] = useState(false);
  const [pendingCsbFeature, setPendingCsbFeature] = useState<CsbFeature | null>(null);
  const [isBoundaryDrawing, setIsBoundaryDrawing] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const csbLookupRequestRef = useRef(0);

  // Owner (customer) name shown by the owner search picker
  const [ownerName, setOwnerName] = useState('');

  // Bumped after each billing-split addition so the add-customer picker starts empty again
  const [splitPickerKey, setSplitPickerKey] = useState(0);

  // Collapsible sections
  const [fsaOpen, setFsaOpen] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);


  const legalLookupPoint = useMemo(() => {
    const geometry = drawnPolygons[0]?.polygon ?? boundaryGeoJSON;
    if (!geometry) return null;
    try {
      const coordinates = turfCentroid(geometry).geometry.coordinates;
      if (typeof coordinates[0] !== 'number' || typeof coordinates[1] !== 'number') return null;
      return { longitude: coordinates[0], latitude: coordinates[1] };
    } catch {
      return null;
    }
  }, [boundaryGeoJSON, drawnPolygons]);

  const overlayFields = useMemo(() => {
    const editedFieldId = field.id ?? (isNew ? null : id);
    return otherFields.filter((otherField) => otherField.id !== editedFieldId);
  }, [field.id, id, isNew, otherFields]);

  const nearbyOverlayFields = useMemo(
    () => mapFieldsForJobPicker(overlayFields, JOB_FIELD_PICKER_MAP_LIMIT, overlayMapCenter),
    [overlayFields, overlayMapCenter],
  );

  const canManageObstacles = profile?.role === 'admin' || profile?.role === 'sales_rep';
  const markerPlacementAllowed = canManageObstacles && canEnterObstacleMode(isBoundaryDrawing) && !adoptCsbMode && !saving && !measuring;
  const markerField = id && !isNew && field.id === id ? { id, name: field.field_name || 'this field' } : null;
  const { forField, refresh: refreshMarkers, revokeField, forgetDeletedMarker, applyEditedMarker } = useFieldMarkers(profile?.id, markerField ? [markerField.id] : []);
  const editor = useFieldMarkerEditor(profile?.id ?? '', canManageObstacles, forField, refreshMarkers,
    { scope: `${profile?.id ?? ''}:${id ?? ''}`, placementAllowed: markerPlacementAllowed, onAccessDenied: revokeField, onDeleted: forgetDeletedMarker, onEdited: applyEditedMarker });
  const read = forField(id ?? '');
  const markersReady = read.status === 'complete';
  const visibleMarkers = markerFilter ? read.markers.filter((marker) => marker.kind === markerFilter) : read.markers;
  // Keep the unsaved placement visible even when saved symbols are filtered.
  const obstaclesForMap = markersReady && editor.preview ? [...visibleMarkers, editor.preview] : visibleMarkers;

  useEffect(() => {
    // Reloading the saved field replaces the map with a loading skeleton.
    if (loading) setMarkerMapReady(false);
  }, [loading]);

  // Mapbox also emits move-end for zooms whose center did not change. Preserve the existing
  // center tuple for those events so the field-drawing subtree keeps its stable inputs.
  const handleMapMoveEnd = useCallback((nextCenter: [number, number]) => {
    setOverlayMapCenter((currentCenter) => (
      currentCenter[0] === nextCenter[0] && currentCenter[1] === nextCenter[1]
        ? currentCenter
        : nextCenter
    ));
  }, []);

  // Duplicate detection
  const [duplicateWarning, setDuplicateWarning] = useState('');

  // Track dirty state
  const [isDirty, setIsDirty] = useState(false);
  const initialLoadDone = useRef(false);
  // initialLoadDone's timer can fire before the effect below sees a read, and a read is not an edit.
  const loadedFieldRef = useRef<typeof field | null>(null);
  const loadedSplitsRef = useRef<typeof billingSplits | null>(null);
  const skipUnsavedPromptRef = useRef(false);
  // A create can sync acres before navigating to the saved field. That state update is not an edit.
  const syncedNewAcresRef = useRef(false);
  const writingMarker = editor.saving && !!(editor.draft || editor.target);
  const writingField = saving || writingMarker;
  const blocker = useUnsavedChanges(isDirty || writingField || !!editor.draft, skipUnsavedPromptRef);
  useEffect(() => {
    if (writingField && blocker.state === 'blocked') {
      blocker.reset?.();
      toast('warning', writingMarker ? 'A marker change is in progress. Wait a moment, then try again.' : 'Saving. Wait a moment, then try again.');
    }
  }, [writingField, writingMarker, blocker, toast]);
  // Post-create navigation happens via this state so it fires on a render where
  // isDirty=false has committed — see the comment at the setter in handleSave.
  const [postSaveNavTarget, setPostSaveNavTarget] = useState<string | null>(null);
  useEffect(() => {
    if (postSaveNavTarget && !isDirty) {
      setPostSaveNavTarget(null); // clear before navigating — route reuse must not replay it
      navigate(postSaveNavTarget, { replace: true });
    }
  }, [postSaveNavTarget, isDirty, navigate]);

  useEffect(() => {
    if (!initialLoadDone.current) return;
    if (syncedNewAcresRef.current) {
      syncedNewAcresRef.current = false;
      loadedFieldRef.current = field;
      loadedSplitsRef.current = billingSplits;
      return;
    }
    const notesSame = payerNoteChanges(notePayerIds, payerNotes, loadedNotesRef.current).length === 0;
    if (field === loadedFieldRef.current && billingSplits === loadedSplitsRef.current && notesSame) return;
    setIsDirty(true);
  }, [field, billingSplits, payerNotes, notePayerIds]);

  // Shows the split saved in the FP-1 tables and makes it the clean state.
  const applySplitData = useCallback((data: Awaited<ReturnType<typeof loadFieldSplit>>) => {
    const rows = splitRowsFrom(data.inForce);
    loadedSplitsRef.current = rows;
    loadedNotesRef.current = data.notes;
    seenVersionIdRef.current = data.history[0]?.id ?? null;
    seenNotesRef.current = data.notes;
    setBillingSplits(rows);
    setPayerNotes(data.notes);
    setSplitHistory(data.history);
    setInForceSplit(data.inForce);
  }, []);

  // Only the newest field read may set the page: moving to another field (or Try again) can
  // start one while an older read is still in flight.
  const fieldLoadSeqRef = useRef(0);
  const partEditsRef = useRef(0); // counts drawn-part edits, so a re-read after a save never overwrites one made meanwhile
  // Returns true when the page shows this field's saved state. afterSave: the save already went through, so a failed
  // read says that instead of "Failed to load field" (one message, not a success plus a load error).
  const fetchField = useCallback(async (afterSave = false): Promise<boolean> => {
    if (!id) return false;
    const seq = ++fieldLoadSeqRef.current;
    const superseded = () => seq !== fieldLoadSeqRef.current;
    // Moving to another field must not leave the previous field's form usable while this one loads.
    setLoading(true);
    // What this read fills in is not an edit: otherwise "Field not found" or the failed state
    // would block leaving the page with no unsaved-changes dialog on screen.
    initialLoadDone.current = false;
    setIsDirty(false);
    const { data, error } = await readFieldDetails(id);
    if (superseded()) return false;

    if (error) {
      Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_field' } });
      toast('error', afterSave ? 'Field updated, but it could not be reloaded.' : 'Failed to load field');
      setLoadError(true);
      setLoading(false);
      return false;
    }
    if (data) {
      const { customer: _customer, ...fieldRow } = data;
      loadedFieldRef.current = fieldRow as Partial<Field>;
      setField(loadedFieldRef.current);
      loadedOverrideRef.current = (fieldRow as Partial<Field>).override_acres ?? null;
      loadedHadBoundaryRef.current = (fieldRow as Partial<Field>).measured_acres != null; // A1 backfilled measured for every boundaried field
      setHasSavedBoundary(loadedHadBoundaryRef.current);

      const cust = data.customer as { farm_name: string } | null;
      setOwnerName(cust?.farm_name || '');

      // Fetch GeoJSON for map display
      let loadedBoundary: Feature<Polygon | MultiPolygon> | null = null;
      const { data: geoData, error: geoError } = await supabase.rpc('get_field_geojson', { p_field_id: id });
      if (superseded()) return false;
      if (geoError || geoData == null) {
        // Show the retry screen, not an endless loading screen (and never a form missing its saved boundary).
        Sentry.captureException(toSentryError(geoError ?? new Error('get_field_geojson returned no data')), { tags: { source: 'fetch', action: 'load_field_geometry' } });
        toast('error', afterSave ? 'Field updated, but it could not be reloaded.' : 'Failed to load field');
        setLoadError(true);
        setLoading(false);
        return false;
      }
      const geoRows = assertRpcResult<Array<{ boundary_geojson?: string; centroid_geojson?: string }>>(geoData, 'get_field_geojson');
      setInitialBounds(null);
      if (geoRows && geoRows.length > 0) {
        const geo = geoRows[0];
        if (geo.boundary_geojson) {
          try {
            const parsed: unknown = JSON.parse(geo.boundary_geojson);
            if (isBoundaryGeometry(parsed)) {
              loadedBoundary = { type: 'Feature', properties: {}, geometry: parsed };
              setBoundaryGeoJSON(loadedBoundary);
              setInitialBounds(computeBounds([JSON.stringify(parsed)]));
            }
            if (geo.centroid_geojson) {
              const centroid = JSON.parse(geo.centroid_geojson);
              if (centroid?.coordinates) {
                setMapCenter([centroid.coordinates[0], centroid.coordinates[1]]);
                setMapZoom(15);
              }
            }
          } catch { /* invalid geojson */ }
        } else if (geo.centroid_geojson) {
          try {
            const centroid = JSON.parse(geo.centroid_geojson);
            if (centroid?.coordinates) {
              setMapCenter([centroid.coordinates[0], centroid.coordinates[1]]);
              setMapZoom(14);
            }
          } catch { /* invalid geojson */ }
        }
      }

      // Load multi-polygon data if available. Older boundaries without field_polygons are
      // converted into the same DrawnPolygon state so adding a second part is additive too.
      const { data: polyData, error: polyError } = await supabase.rpc('get_field_polygons', { p_field_id: id });
      if (superseded()) return false;
      let loadedPolygons: DrawnPolygon[] = [];
      if (!polyError && polyData) {
        const polyRows = assertRpcResult<SavedPartRow[]>(polyData, 'get_field_polygons');
        loadedPolygons = savedPartsToDrawn(polyRows);
      }
      if (loadedPolygons.length === 0 && loadedBoundary) {
        loadedPolygons = boundaryPartsFromGeometry(loadedBoundary.geometry, id);
      }
      setDrawnPolygons(loadedPolygons);

      // Auto-expand sections with data
      if (data.fsa_farm_number || data.fsa_tract_number || data.fsa_field_number) {
        setFsaOpen(true);
      }

      // Split history and payer notes (FP-1 tables). A form shown without the saved split could save over it.
      let splitData: Awaited<ReturnType<typeof loadFieldSplit>>;
      try {
        const day = localToday();
        setToday(day);
        splitData = await loadFieldSplit(id, day);
      } catch (splitError) {
        if (superseded()) return false;
        Sentry.captureException(toSentryError(splitError), { tags: { source: 'fetch', action: 'load_field_split_versions' } });
        toast('error', afterSave ? 'Field updated, but it could not be reloaded.' : 'Failed to load field');
        setLoadError(true);
        setLoading(false);
        return false;
      }
      if (superseded()) return false;
      if (splitData.history.length > 0) setBillingOpen(true);
      applySplitData(splitData);
    } else {
      // No such field: show "Field not found", never the form of the field open before.
      loadedFieldRef.current = {};
      setField(loadedFieldRef.current);
      applySplitData({ history: [], inForce: null, notes: {} });
    }
    setLoadError(false);
    setLoading(false);
    setTimeout(() => { initialLoadDone.current = true; }, 0);
    return true;
  }, [id, toast, applySplitData]);

  useEffect(() => {
    if (!isNew && id) {
      fetchField();
    } else {
      // A new field: a read still in flight for the field open before must not fill this form.
      fieldLoadSeqRef.current += 1;
      setTimeout(() => { initialLoadDone.current = true; }, 0);
    }
  }, [id, isNew, fetchField]);

  // Each field route mounts a fresh page, so a read still in flight when this one unmounts
  // must not toast "Failed to load field" over the next field.
  useEffect(() => () => { fieldLoadSeqRef.current += 1; }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        FIELD_CONTEXT_OVERLAY_STORAGE_KEY,
        showOtherFieldBoundaries ? 'true' : 'false',
      );
    } catch {
      // Local preference is optional; the map still works when storage is unavailable.
    }
  }, [showOtherFieldBoundaries]);

  useEffect(() => {
    if (!showOtherFieldBoundaries) return;
    let active = true;
    const loadOtherFields = async () => {
      try {
        const rows = await getCachedFieldsGeojson();
        if (active) setOtherFields(rows);
      } catch (error: unknown) {
        Sentry.captureException(toSentryError(error), {
          tags: { component: 'FieldSetup', action: 'load_other_field_boundaries' },
        });
        if (active) {
          setOtherFields([]);
          toast('error', 'Could not load other field boundaries.');
        }
      }
    };
    void loadOtherFields();
    return () => { active = false; };
  }, [showOtherFieldBoundaries, toast]);

  const update = (key: string, value: unknown) => setField((f) => ({ ...f, [key]: value }));

  const productTotal = billingSplits.reduce((sum, s) => sum + (s.productMicro ?? 0), 0);
  const appTotal = billingSplits.reduce((sum, s) => sum + (s.appMicro ?? 0), 0);

  // Two-acre model: the polygon area is a client preview of the server-measured acres;
  // the typed override is what actually bills (billable = override ?? measured ?? legacy total).
  const measuredPreview =
    drawnPolygons.length > 0
      ? Math.round(drawnPolygons.reduce((s, p) => s + p.acres, 0) * 100) / 100
      : (field.measured_acres ?? null);
  const billable = billableAcres(field.override_acres, measuredPreview, field.total_acres);

  // Duplicate field name check
  // Only the latest check may set the warning; an older, slower reply is dropped. Typing clears the warning and cancels
  // any check in flight, so a reply for the old name cannot show under a new one; blur re-checks.
  const duplicateCheckRef = useRef(0);
  const checkDuplicate = useCallback(async (name: string, customerId: string) => {
    const requestId = ++duplicateCheckRef.current;
    if (!name || !customerId) {
      setDuplicateWarning('');
      return;
    }
    let duplicateQuery = supabase
      .from('fields')
      .select('id, field_name')
      .eq('customer_id', customerId)
      .ilike('field_name', name);
    if (!isNew && id) duplicateQuery = duplicateQuery.neq('id', id);
    const { data } = await duplicateQuery.limit(1);
    if (requestId !== duplicateCheckRef.current) return;
    if (data && data.length > 0) {
      setDuplicateWarning(`A field named "${data[0].field_name}" already exists for this customer.`);
    } else {
      setDuplicateWarning('');
    }
  }, [id, isNew]);

  const addBillingSplit = (customerId: string, customerName: string) => {
    if (billingSplits.find((s) => s.customer_id === customerId)) {
      toast('error', 'This customer is already in the billing split');
      return;
    }
    setBillingSplits((prev) => [
      ...prev,
      { customer_id: customerId, customer_name: customerName, productText: '0', productMicro: 0, appText: '0', appMicro: 0 },
    ]);
    setSplitPickerKey((k) => k + 1);
  };

  const removeBillingSplit = (idx: number) => {
    setBillingSplits((prev) => prev.filter((_, i) => i !== idx));
  };

  const updateShare = (idx: number, side: 'product' | 'app', text: string) => {
    setBillingSplits((prev) =>
      prev.map((s, i) => (i !== idx ? s
        : side === 'product' ? { ...s, productText: text, productMicro: pctTextToMicro(text) }
        : { ...s, appText: text, appMicro: pctTextToMicro(text) }))
    );
  };

  // Exact thirds etc. in micro-percent on both sides; the screen shows two decimals.
  const distributeEvenly = () => {
    const shares = evenMicroShares(billingSplits.length);
    setBillingSplits((prev) =>
      prev.map((s, i) => ({
        ...s,
        productMicro: shares[i], productText: microToPctText(shares[i]),
        appMicro: shares[i], appText: microToPctText(shares[i]),
      }))
    );
  };

  // Saves the split and payer notes; true = saved, false = refused (already shown to the user).
  const saveSplitAndNotes = async (
    savedFieldId: string,
    splitChanged: boolean,
    notesChanges: Array<{ customer_id: string; notes: string | null }>,
    isNew: boolean,
    ack?: SaveAck,
  ): Promise<boolean | 'stale'> => {
    const request = {
      p_field_id: savedFieldId,
      // shortcut: Mason 2026-11-24, a split change starts today (Central) until FP-4; the date picker returns with FP-4.
      // Today at Save, not at page open (a tab left open overnight).
      p_effective_from: localToday(),
      p_payers: splitChanged
        ? billingSplits.map((r) => ({
          customer_id: r.customer_id,
          product_share_micro_pct: r.productMicro,
          application_share_micro_pct: r.appMicro,
        }))
        : null,
      p_notes: notesChanges.length > 0 ? notesChanges : null,
      p_reason: 'Saved from Field Setup',
    };
    // What this screen last showed (or the newer state the user just chose to replace): the database refuses once more
    // if someone saved since. A new field has nothing to compare against.
    const seen = isNew ? null : {
      version_id: ack?.versionId ?? seenVersionIdRef.current ?? null,
      notes: notesChanges.map((c) => ({ customer_id: c.customer_id, notes: (ack?.notes?.[c.customer_id] ?? seenNotesRef.current[c.customer_id] ?? '').trim() || null })),
    };
    try {
      const { data: sData, error: sErr } = await supabase.rpc('set_field_billing_split', {
        ...request,
        p_seen: seen as unknown as Json,
        p_payers: request.p_payers as unknown as Json, // null = no split change (notes only)
        p_notes: request.p_notes as unknown as Json,
        // Same request, same key, across retries and reloads (contract rule 3).
        // The key also covers the state the edit started from: the same edit over a newer version or newer notes
        // is a new change, not a replay of an old lost reply.
        p_idempotency_key: splitSaveKey(profile!.id, savedFieldId, fingerprintIntentPayload({
          ...request,
          seen,
          base: inForceSplit?.id ?? null,
          baseNotes: Object.entries(loadedNotesRef.current).sort(([a], [b]) => a.localeCompare(b)),
        })),
      });
      if (sErr) throw sErr;
      assertRpcResult(sData, 'set_field_billing_split');
      clearSplitSaveKey(profile!.id, savedFieldId);
    } catch (splitError) {
      const message = splitSaveErrorMessage((splitError as { message?: string } | null)?.message ?? 'Failed to save the billing split.');
      // Someone saved after this screen loaded: the caller shows what changed and lets the user save anyway.
      if (!isNew && /_CHANGED_SINCE_LOADED/.test((splitError as { message?: string } | null)?.message ?? '')) return 'stale';
      Sentry.captureException(toSentryError(splitError), { tags: { source: 'critical_action', action: 'set_field_billing_split' } });
      toast('error', isNew ? `Field created, but its billing split was not saved: ${message} Enter it again and save.` : message);
      return false;
    }
    return true;
  };

  // After a failed split save, compare the user's edit against what is really saved now: a lost reply may have saved
  // it. The edit on screen stays; only the clean state, history and version the next save starts from are refreshed.
  const refreshSplitBaseline = async (fieldId: string) => {
    const seq = fieldLoadSeqRef.current;
    try {
      const data = await loadFieldSplit(fieldId, localToday());
      if (seq !== fieldLoadSeqRef.current) return; // another field (or a fresh read) took over meanwhile
      // What the user did not touch takes the saved value, so a retry never sends an old split or clears a note
      // someone else wrote. The page is locked while saving, so billingSplits and payerNotes are what was sent.
      const rows = splitRowsFrom(data.inForce);
      const splitUntouched = splitShape(billingSplits) === splitShape(loadedSplitsRef.current ?? []);
      if (splitUntouched) setBillingSplits(rows);
      // The warning baseline moves only where the user has no edit, or where the saved value is the user's own
      // (a lost reply that did save it).
      if (splitUntouched || splitShape(splitRowsFrom(data.history[0] ?? null)) === splitShape(billingSplits)) {
        seenVersionIdRef.current = data.history[0]?.id ?? null;
      }
      const seen = { ...seenNotesRef.current };
      for (const cid of new Set([...Object.keys(seen), ...Object.keys(data.notes)])) {
        const mine = (payerNotes[cid] ?? '').trim();
        if (mine === (loadedNotesRef.current[cid] ?? '').trim() || mine === (data.notes[cid] ?? '').trim()) seen[cid] = data.notes[cid] ?? '';
      }
      seenNotesRef.current = seen;
      const oldNotes = loadedNotesRef.current;
      setPayerNotes((current) => {
        const merged = { ...current };
        for (const cid of new Set([...Object.keys(oldNotes), ...Object.keys(data.notes)])) {
          if ((current[cid] ?? '') === (oldNotes[cid] ?? '')) merged[cid] = data.notes[cid] ?? '';
        }
        return merged;
      });
      // The saved state moved (maybe our own lost reply): every earlier unconfirmed retry key is for an older state, so a
      // later identical edit (A to B to A to B) must write again, not replay an old reply.
      if (savedStateMoved(inForceSplit?.id, loadedNotesRef.current, data.inForce?.id, data.notes)) {
        clearSplitSaveKey(profile!.id, fieldId);
      }
      loadedSplitsRef.current = rows;
      loadedNotesRef.current = data.notes;
      setSplitHistory(data.history);
      setInForceSplit(data.inForce);
    } catch (refreshError) {
      // The save error is already on screen; the next save still compares against the last known split.
      Sentry.captureException(toSentryError(refreshError), { tags: { source: 'fetch', action: 'refresh_field_split_after_failed_save' } });
    }
  };

  // Low-friction field rule (Mason, 2026-11-25): someone else's newer split is a warning, never a block.
  // The same rule covers a payer note someone else changed after the page opened (known issue 2026-11-25).
  type SaveAck = { versionId?: string; notes?: Record<string, string> };
  type StaleWarning = { split: SplitVersion | null; notes: Array<{ customer_id: string; name: string; theirs: string }>; ack?: SaveAck };
  const [staleWarning, setStaleWarning] = useState<StaleWarning | null>(null);
  useEffect(() => { setStaleWarning(null); }, [id]); // the warning belongs to the field it was found on

  // ack: the newer version and note texts the user chose to replace; a later change still warns.
  // The server merges overlapping parts on a boundary save, so the part acres and the billed total on screen
  // may be stale: re-read the saved parts. A failed read leaves the (correct) saved acres alone.
  const refreshSavedParts = async (fieldId: string, editsAtSave: number) => {
    try {
      const { data, error } = await supabase.rpc('get_field_polygons', { p_field_id: fieldId });
      if (error) throw error;
      const rows = assertRpcResult<SavedPartRow[]>(data, 'get_field_polygons');
      if (rows.length === 0) throw new Error('get_field_polygons returned no parts after a boundary save');
      if (partEditsRef.current === editsAtSave) setDrawnPolygons(savedPartsToDrawn(rows));
    } catch (partError) {
      toast('warning', 'Boundary saved. The part acres on screen may be out of date until you reload the page.');
      Sentry.captureException(toSentryError(partError), { tags: { source: 'fetch', action: 'reload_field_polygons_after_save' } });
    }
  };

  // Reads the saved split and notes and returns what someone else changed since this screen last showed them, if anything.
  const findStaleWarning = async (
    fieldId: string, splitChanged: boolean, notesChanges: Array<{ customer_id: string; notes: string | null }>, ack?: SaveAck,
  ): Promise<StaleWarning | null> => {
    const now = await loadFieldSplit(fieldId, localToday());
    const latest = now.history[0] ?? null;
    const split = splitChanged && latest && latest.id !== (ack?.versionId ?? seenVersionIdRef.current) ? latest : null;
    const names = new Map([...pastPayers, ...billingSplits].map((p) => [p.customer_id, p.customer_name]));
    const notes = staleNoteIds(notesChanges, seenNotesRef.current, now.notes, ack?.notes).map((cid) => ({
      customer_id: cid, name: names.get(cid) ?? 'a payer', theirs: (now.notes[cid] ?? '').trim(),
    }));
    return split || notes.length > 0 ? { split, notes, ack } : null;
  };

  const openEarlierSavedField = (fieldId: string, message: string) => {
    toast('warning', message);
    skipUnsavedPromptRef.current = true;
    navigate(`/fields/${fieldId}`, { replace: true });
  };

  const finishSave = async (savedFieldId: string, splitSaved: boolean, savedAcres: Partial<Field> | null, saveSeq: number) => {
    if (isNew) {
      if (savedAcres) {
        syncedNewAcresRef.current = true;
        setField({ ...field, ...savedAcres });
      }
      setIsDirty(false);
      toast('success', 'Field created');
      // Defer navigation until isDirty=false commits so the blocker doesn't prompt after a successful create.
      setPostSaveNavTarget(`/fields/${savedFieldId}`);
      return;
    }
    if (splitSaved) {
      // Mason 2026-11-24: reload the page after a split save.
      if (await fetchField(true)) toast('success', 'Field updated');
      return;
    }

    let savedField = { ...field, ...savedAcres };
    try {
      const { data, error } = await readFieldDetails(savedFieldId);
      if (saveSeq !== fieldLoadSeqRef.current) return;
      if (error || !data) throw error ?? new Error('Saved field could not be read');
      const { customer, ...fieldRow } = data;
      savedField = fieldRow as Partial<Field>;
      setOwnerName(customer?.farm_name ?? '');
      // Another user may have changed the owner (or name); check duplicates against what the re-read returned (#3096).
      if (savedField.customer_id !== field.customer_id || savedField.field_name !== field.field_name) {
        void checkDuplicate(savedField.field_name || '', savedField.customer_id || '');
      }
      toast('success', 'Field updated');
    } catch (readError) {
      if (saveSeq !== fieldLoadSeqRef.current) return;
      Sentry.captureException(toSentryError(readError), { tags: { source: 'fetch', action: 'reload_field_details_after_save' } });
      toast('warning', 'Field updated, but the latest details could not be loaded. Reload the page to see changes others made.');
    }
    loadedFieldRef.current = savedField;
    loadedOverrideRef.current = savedField.override_acres ?? null;
    setField(savedField);
    setIsDirty(false);
  };

  const handleSave = async (ack?: SaveAck) => {
    if (!field.field_name) {
      toast('error', 'Field name is required');
      return;
    }
    if (!field.customer_id) {
      toast('error', 'Owner (customer) is required');
      return;
    }

    // Only a changed split (payers, shares or start date) writes a version; a name-only or notes-only save sends none.
    const splitChanged = splitShape(billingSplits) !== splitShape(loadedSplitsRef.current ?? []);
    if (splitChanged) {
      const problem = splitProblem(billingSplits);
      if (problem) {
        toast('error', problem);
        return;
      }
    }
    const notesChanges = payerNoteChanges(notePayerIds, payerNotes, loadedNotesRef.current);

    // Same 0.1–5000 band the import + the measured-boundary path enforce — so a typed override
    // (e.g. "what the monitor showed", with no map drawn) goes through the same safety gate.
    if (field.override_acres != null && !isAcreInBand(field.override_acres)) {
      toast('error', `Billable acres must be between ${ACRE_BAND_MIN} and ${ACRE_BAND_MAX} (leave blank to bill the measured acres).`);
      return;
    }

    setSaving(true);
    const saveSeq = fieldLoadSeqRef.current; // a refresh or warning must not land on another field's screen
    if ((splitChanged || notesChanges.length > 0) && !isNew && id) {
      const seq = fieldLoadSeqRef.current;
      try {
        const warning = await findStaleWarning(id, splitChanged, notesChanges, ack);
        if (seq === fieldLoadSeqRef.current && warning) {
          setStaleWarning(warning);
          setSaving(false);
          return;
        }
      } catch (checkError) {
        // A failed read does not stop the save: the database refuses it once if someone saved since this screen loaded.
        Sentry.captureException(toSentryError(checkError), { tags: { source: 'fetch', action: 'check_field_split_changed' } });
      }
    }
    try {
      const fullPayload = fieldPayloadOf(field);
      const changedColumns = (Object.keys(fullPayload) as Array<keyof typeof fullPayload>).filter(
        (column) => normalizeFieldColumn(column, field[column]) !== normalizeFieldColumn(column, loadedFieldRef.current?.[column]),
      );
      // #2930: an edit names the details this user changed; save_field keeps the saved value of the rest, so an
      // older tab cannot undo another user's change (e.g. of owner). The full payload stays for a database without it.
      const fieldPayload = isNew ? fullPayload : { ...fullPayload, changed_columns: changedColumns };
      const detailsChanged = isNew || changedColumns.length > 0;

      // The split and notes are saved by set_field_billing_split below: save_field gets none (null = field details
      // only, leave the split and notes alone). Never '[]' on an existing field: that clears the split to the owner.
      const billingPayload = isNew ? [] : null;

      // Keep one create key until the outcome is known. An edited retry can return the earlier
      // create's ID in a mismatch receipt. Existing field edits get a key per exact payload.
      const saveScope = isNew ? 'new' : fingerprintIntentPayload([id, fieldPayload, billingPayload]);
      // Acreage is left out: applying the latest acreage to a field with the same details is what the user wants.
      const attempt = fingerprintIntentPayload([fieldPayload]);
      let changedNewRetry = false;
      let data: unknown = id;
      let error: { message: string } | null = null;
      if (detailsChanged) {
        if (lastFieldSaveScopeRef.current && lastFieldSaveScopeRef.current !== saveScope) saveFieldIdem.resetKeyFor(lastFieldSaveScopeRef.current);
        lastFieldSaveScopeRef.current = saveScope;
        if (isNew && !saveFieldIdem.hasKeyFor('new')) firstNewAttemptRef.current = attempt;
        changedNewRetry = isNew && firstNewAttemptRef.current !== attempt;
        ({ data, error } = await supabase.rpc('save_field', {
          p_field_id: (isNew ? null : id) as string,
          p_field_payload: fieldPayload,
          p_billing_defaults: billingPayload as unknown as Json,
          p_performed_by: profile!.id,
          p_idempotency_key: saveFieldIdem.getKeyFor(saveScope),
        }));
      }

      const receiptFieldId = isNew ? getIdempotencyMismatchResult(error, 'save_field')?.field_id : null;
      const earlierFieldId = typeof receiptFieldId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receiptFieldId)
        ? receiptFieldId : null;
      if (error && !earlierFieldId) {
        toast('error', rpcAuthErrorMessage(error as Parameters<typeof rpcAuthErrorMessage>[0]) ?? splitSaveErrorMessage(error.message));
      } else {
        if (detailsChanged) {
          assertRpcResult(earlierFieldId ?? data, 'save_field');
          saveFieldIdem.resetKeyFor(saveScope);
        }
        if (earlierFieldId) {
          openEarlierSavedField(earlierFieldId, 'The first save created this field. Your later edits were not applied. The saved field is opening so you can re-enter your changes.');
          setSaving(false);
          return;
        }
        const savedFieldId = (isNew ? data : id) as string;

        // A changed retry's reply may be a field an earlier attempt created with other details. Read it back:
        // if it holds what this save sent, this save created it and its acreage and split belong on it.
        let createdBySave = !changedNewRetry;
        if (changedNewRetry) {
          const { data: saved } = await supabase
            .from('fields')
            .select('customer_id, field_name, legal_description, county, state, fsa_farm_number, fsa_tract_number, fsa_field_number, crop_type, soil_type, irrigation, notes, is_active')
            .eq('id', savedFieldId)
            .maybeSingle();
          const sent: Record<string, unknown> = { ...fieldPayload };
          createdBySave = !!saved && Object.entries(saved).every(([k, v]) => (v ?? null) === (sent[k] ?? null));
        }
        // Since 20261114200000, an edited retry of a completed create always raises IDEMPOTENCY_INTENT_MISMATCH.
        if (!createdBySave) {
          openEarlierSavedField(savedFieldId, 'An earlier save may already have created this field. Opening it now; check its details and re-enter any acreage, boundary or billing split.');
          setSaving(false);
          return;
        }

        // The field record is saved; now persist its acreage. Track whether any acreage RPC
        // fails so we don't report a misleading success or clear the dirty flag.
        let persistError = false;
        // The acres the acreage RPCs just stored, so a later attribute-only save on this page
        // sends them back instead of the total_acres loaded at the start (KI-31).
        let acresPatch: Partial<Field> | null = null;

        // Persist the boundary via the server-authoritative acreage RPC (measures + 0.1–5000
        // band + field_polygons sync + audit). Only when the geometry was drawn/changed this
        // session, so an attribute-only edit doesn't re-measure or re-audit.
        if (geometryDirty && savedFieldId) {
          const geom = buildBoundaryGeometry(drawnPolygons.map((p) => p.polygon), boundaryGeoJSON);
          if (geom) {
            const boundaryIdemKey = saveFieldBoundaryIdem.getKey();
            const partEditsAtSave = partEditsRef.current;
            try {
              const { data: bData, error: bErr } = await supabase.rpc('set_field_boundary', {
                p_field_id: savedFieldId,
                p_boundary_geojson: JSON.stringify(boundaryRpcGeometry(geom)),
                p_performed_by: profile!.id,
                p_idempotency_key: boundaryIdemKey,
              });
              if (bErr) throw bErr;
              const boundary = assertRpcResult<{ measured_acres: number; billable_acres: number }>(bData, 'set_field_boundary');
              acresPatch = { measured_acres: boundary.measured_acres, total_acres: boundary.billable_acres };
              saveFieldBoundaryIdem.resetKey();
              loadedHadBoundaryRef.current = true; // a newly persisted boundary cannot be removed in this editor
              setHasSavedBoundary(true);
              // boundary persisted — don't re-measure on a later attribute-only save; a part edited mid-save stays unsaved
              setGeometryDirty(partEditsRef.current !== partEditsAtSave);
              await refreshSavedParts(savedFieldId, partEditsAtSave);
            } catch (geoError) {
              Sentry.captureException(toSentryError(geoError), { tags: { source: 'critical_action', action: 'set_field_boundary' } });
              toast('error', 'Field saved but the boundary could not be measured. Please re-draw and save.');
              persistError = true;
            }
          } else if (loadedHadBoundaryRef.current) {
            // A previously-saved measured boundary was deleted down to nothing. v1 cannot clear
            // a measured boundary (the authority columns are RPC-only) — redraw to replace it.
            toast('error', 'A measured boundary cannot be removed here — draw a replacement boundary and save.');
            persistError = true;
          }
          // else: drew-then-deleted on a field that never had a saved boundary → nothing to persist (no-op).
        }

        // Persist the billable-acres override (set or clear) only when it changed — it
        // survives a redraw because set_field_boundary never touches override_acres.
        if (savedFieldId && (field.override_acres ?? null) !== loadedOverrideRef.current) {
          const ovIdemKey = saveFieldOverrideIdem.getKey();
          try {
            const { data: oData, error: oErr } = await supabase.rpc('set_field_override_acres', {
              p_field_id: savedFieldId,
              // NULL intentionally clears the override (reverts to measured acres) — the RPC
              // accepts NULL by design, but Supabase typegen can't express a nullable
              // required arg, so the generated type says `number`. Cast is safe.
              p_override_acres: (field.override_acres ?? null) as unknown as number,
              p_performed_by: profile!.id,
              p_idempotency_key: ovIdemKey,
            });
            if (oErr) throw oErr;
            const override = assertRpcResult<{ billable_acres: number }>(oData, 'set_field_override_acres');
            acresPatch = { ...acresPatch, total_acres: override.billable_acres };
            saveFieldOverrideIdem.resetKey();
            loadedOverrideRef.current = field.override_acres ?? null;
          } catch (ovError) {
            Sentry.captureException(toSentryError(ovError), { tags: { source: 'critical_action', action: 'set_field_override_acres' } });
            toast('error', isNew
              ? `Field saved but the ${field.override_acres} acres to bill could not be applied. Please enter them again and save.`
              : 'Field saved but the billable-acres override could not be applied. Please retry.');
            persistError = true;
          }
        }

        // Split and payer notes: one dated version per split change; notes never make a version.
        // On an existing field a failed earlier step stops here: the split waits for the retry, so the form keeps every
        // unsaved edit. A new field still saves it, because the page moves to the created field either way.
        let splitResult = (isNew || !persistError) && (splitChanged || notesChanges.length > 0)
          ? await saveSplitAndNotes(savedFieldId, splitChanged, notesChanges, isNew, ack)
          : null;
        let staleFound: StaleWarning | null = null;
        if (splitResult === 'stale') {
          // The database refused: show what changed; Save mine anyway resends from that newer state.
          try { staleFound = await findStaleWarning(savedFieldId, splitChanged, notesChanges, ack); } catch { /* shown as a plain refusal below */ }
          if (staleFound) persistError = true;
          else { toast('error', splitSaveErrorMessage('FIELD_SPLIT_CHANGED_SINCE_LOADED')); splitResult = false; }
        }
        const splitSaved = splitResult === true;
        if (splitResult === false) {
          persistError = true;
          if (!isNew) await refreshSplitBaseline(savedFieldId);
        }
        if (persistError) {
          // Details and acreage that already saved must not be sent as edits on retry.
          loadedFieldRef.current = { ...(detailsChanged ? field : loadedFieldRef.current), ...acresPatch };
          if (acresPatch) setField((f) => ({ ...f, ...acresPatch }));
          if (staleFound && saveSeq === fieldLoadSeqRef.current) setStaleWarning(staleFound);
          // An existing field stays dirty so the user retries. A brand-new field moves to the created
          // record so a retry edits it: Stay on /fields/new would create a second field, so the real
          // unsaved-changes prompt must not stop this move. That page reloads from the database.
          if (isNew && savedFieldId) {
            skipUnsavedPromptRef.current = true;
            navigate(`/fields/${savedFieldId}`, { replace: true });
          }
          setSaving(false);
          return;
        }

        await finishSave(savedFieldId, splitSaved, acresPatch, saveSeq);
      }
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'save_field' } });
      toast('error', err instanceof Error ? err.message : 'Failed to save field');
    } finally {
      // A save step can have committed even if its reply or a later step failed.
      invalidateFieldsGeojsonCache();
    }
    setSaving(false);
  };

  const handlePolygonsChange = useCallback((polygons: DrawnPolygon[]) => {
    partEditsRef.current += 1;
    setDrawnPolygons(polygons);
    const combinedGeometry = buildBoundaryGeometry(polygons.map((polygon) => polygon.polygon), null);
    if (!combinedGeometry) {
      setBoundaryGeoJSON(null);
    } else {
      const combinedBoundary: Feature<Polygon | MultiPolygon> = {
        type: 'Feature',
        properties: {},
        geometry: combinedGeometry,
      };
      const nextBounds = computeBounds([JSON.stringify(combinedGeometry)]);
      setBoundaryGeoJSON((current) => {
        if (!current || !nextBounds) return combinedBoundary;
        const currentBounds = computeBounds([JSON.stringify(current.geometry)]);
        const boundsChanged = !currentBounds || currentBounds.some(
          (value, index) => Math.abs(value - nextBounds[index]) > BOUNDS_CHANGE_EPSILON,
        );
        return boundsChanged ? combinedBoundary : current;
      });
    }
    if (initialLoadDone.current) { setGeometryDirty(true); setIsDirty(true); }
  }, []);

  const checkCsbOverlap = useCallback((polygons: DrawnPolygon[]) => {
    if (!field.customer_id) return;
    const geometry = buildBoundaryGeometry(polygons.map((polygon) => polygon.polygon), null);
    if (!geometry) return;

    void (async () => {
      try {
        const { data, error } = await supabase.rpc('find_overlapping_fields', {
          p_boundary_geojson: JSON.stringify(boundaryRpcGeometry(geometry)),
          p_customer_id: field.customer_id,
        });
        if (error) throw error;
        const rows = assertRpcResult<unknown>(data, 'find_overlapping_fields');
        const overlap = Array.isArray(rows)
          ? rows.find((row) => isOverlappingField(row)
            // The field being edited overlaps its own saved boundary ~100% —
            // warn only about OTHER fields.
            && (isNew || row.field_id !== id)
            && typeof row.field_name === 'string'
            && typeof row.overlap_pct === 'number'
            && row.overlap_pct >= 80)
          : undefined;
        if (overlap && typeof overlap.field_name === 'string') {
          toast('warning', `This boundary overlaps ${overlap.field_name} by 80% or more.`);
        }
      } catch (error: unknown) {
        Sentry.captureException(toSentryError(error), {
          tags: { component: 'FieldSetup', action: 'check_csb_boundary_overlap' },
        });
      }
    })();
  }, [field.customer_id, id, isNew, toast]);

  const applyLegalLookup = useCallback((lookup: PlssLookupResult) => {
    setField((current) => ({
      ...current,
      legal_description: lookup.legalDescription,
    }));
  }, []);

  const handleLegalLookup = useCallback(async () => {
    if (!legalLookupPoint) return;
    setLegalLookupLoading(true);
    try {
      const lookup = await lookupPlss(legalLookupPoint);
      const hasLegalDescription = Boolean(field.legal_description?.trim());
      if (hasLegalDescription) {
        setPendingLegalLookup(lookup);
      } else {
        applyLegalLookup(lookup);
        toast('success', 'Legal description filled from the field boundary');
      }
    } catch (error: unknown) {
      Sentry.captureException(toSentryError(error), {
        tags: { component: 'FieldSetup', action: 'legal_lookup' },
      });
      toast('error', 'Legal lookup unavailable');
    } finally {
      setLegalLookupLoading(false);
    }
  }, [applyLegalLookup, field.legal_description, legalLookupPoint, toast]);

  // Address search handler — fly map to selected location
  const handleAddressSelect = useCallback((lng: number, lat: number) => {
    setCameraTarget({ center: [lng, lat], zoom: 16 });
  }, []);

  const clearCsbPreview = useCallback(() => {
    csbLookupRequestRef.current += 1;
    setPendingCsbFeature(null);
    setCsbLookupLoading(false);
  }, []);

  const finishCsbAdopt = useCallback(() => {
    clearCsbPreview();
    setAdoptCsbMode(false);
  }, [clearCsbPreview]);

  const handleCsbMapClick = useCallback(async (longitude: number, latitude: number) => {
    if (saving) return; // no new previews while a save is in flight
    const requestId = csbLookupRequestRef.current + 1;
    csbLookupRequestRef.current = requestId;
    setPendingCsbFeature(null);
    setCsbLookupLoading(true);
    try {
      const result = await findCsbFeatureAt({ lng: longitude, lat: latitude });
      if (csbLookupRequestRef.current !== requestId) return;
      if (result.kind === 'no-coverage') {
        toast('info', 'No USDA boundary data loaded for this area yet.');
      } else if (result.kind === 'no-field') {
        toast('info', 'No USDA field boundary at that spot.');
      } else {
        setPendingCsbFeature(result.feature);
      }
    } catch (error: unknown) {
      if (csbLookupRequestRef.current !== requestId) return;
      Sentry.captureException(toSentryError(error), {
        tags: { component: 'FieldSetup', action: 'lookup_csb_boundary' },
      });
      toast('error', error instanceof CsbLookupError ? 'USDA boundary lookup is unavailable.' : 'Could not look up the USDA boundary.');
    } finally {
      if (csbLookupRequestRef.current === requestId) setCsbLookupLoading(false);
    }
  }, [saving, toast]);

  // Invalidate any in-flight USDA lookup on unmount so a late response can't
  // toast onto whatever page the user navigated to.
  useEffect(() => () => {
    csbLookupRequestRef.current += 1;
  }, []);

  const handleCsbModeToggle = useCallback(() => {
    if (adoptCsbMode) {
      finishCsbAdopt();
      return;
    }
    if (isBoundaryDrawing || editor.draft) return;
    clearCsbPreview();
    setAdoptCsbMode(true);
  }, [adoptCsbMode, clearCsbPreview, editor.draft, finishCsbAdopt, isBoundaryDrawing]);

  const handleAddCsbBoundary = useCallback(() => {
    // Save snapshots the polygon list when it starts and clears the dirty flag
    // when it finishes — a part added mid-save would LOOK saved but never
    // persist. Block geometry adds while a save is in flight.
    if (!pendingCsbFeature || saving) return;
    try {
      const adopted = csbFeatureToDrawnParts(pendingCsbFeature, drawnPolygons.length);
      const nextPolygons = [...drawnPolygons, ...adopted.parts];
      handlePolygonsChange(nextPolygons);
      clearCsbPreview();
      const total = Math.round(nextPolygons.reduce((sum, polygon) => sum + polygon.acres, 0) * 10) / 10;
      toast('success', `USDA boundary added. ${total.toFixed(1)} ac total.`);
      checkCsbOverlap(nextPolygons);
    } catch (error: unknown) {
      Sentry.captureException(toSentryError(error), {
        tags: { component: 'FieldSetup', action: 'adopt_csb_boundary' },
      });
      toast('error', error instanceof CsbAdoptError ? error.message : 'Could not adopt the USDA boundary.');
    }
  }, [checkCsbOverlap, clearCsbPreview, drawnPolygons, handlePolygonsChange, pendingCsbFeature, saving, toast]);

  const handleMapClick = (longitude: number, latitude: number) => {
    if (measuring) return; // MeasureTool owns map taps while it is on
    if (adoptCsbMode) {
      void handleCsbMapClick(longitude, latitude);
      return;
    }
    if (markersReady) editor.place(longitude, latitude);
  };

  // A new field has nothing to load: a superseded read for the field open before may leave `loading` set.
  if (loading && !isNew) {
    return <div className="animate-pulse"><div className="h-64 bg-gray-200 rounded" /></div>;
  }

  if (loadError && !isNew) {
    return (
      <div className="space-y-4">
        <LoadFailedState
          title="This field could not be loaded"
          onRetry={() => {
            setLoadError(false);
            setLoading(true);
            void fetchField();
          }}
        />
        <div className="flex justify-center">
          <Button variant="secondary" onClick={() => navigate('/fields')}>Back to Fields</Button>
        </div>
      </div>
    );
  }

  if (!isNew && !field.id) {
    return (
      <div className="flex flex-col items-center justify-center py-16 space-y-4">
        <p className="text-secondary text-lg">Field not found</p>
        <Button variant="secondary" onClick={() => navigate('/fields')}>Back to Fields</Button>
      </div>
    );
  }

  return (
    <div className="space-y-4" inert={saving} aria-busy={saving}>
      {/* Header */}
      <div className="flex items-center gap-3">
        <button aria-label="Back to fields" onClick={() => navigate('/fields')} className="p-2 rounded-lg hover:bg-white hover:shadow-sm transition-all text-secondary">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <MapPin className="w-5 h-5 text-crx-green" />
        <h2 className="text-lg font-semibold font-heading text-nav-dark">
          {isNew ? 'New Field' : field.field_name}
        </h2>
        {!isNew && (
          <Button variant="ghost" size="sm" onClick={() => navigate(`/fields/${id}/dashboard`)} className="ml-auto">
            View Dashboard
          </Button>
        )}
      </div>

      {/* Two-panel layout: form left, map right on desktop */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Panel — Form */}
        <div className="lg:col-span-7 space-y-4">
          {/* Field Identity */}
          <Card>
            <CardHeader title="Field" accent="Information" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Field Name"
                required
                value={field.field_name || ''}
                onChange={(e) => { update('field_name', e.target.value); checkDuplicate('', field.customer_id || ''); }}
                onBlur={() => checkDuplicate(field.field_name || '', field.customer_id || '')}
                placeholder="e.g. North 80"
              />

              {/* Owner (Customer) selector */}
              <div className="relative">
                <label className="block text-sm font-medium text-secondary mb-1">
                  Owner (Customer) <span className="text-red-500">*</span>
                </label>
                <CustomerSearchPicker
                  value={field.customer_id || ''}
                  selectedLabel={ownerName}
                  onSelect={(c) => {
                    if (c?.id !== field.customer_id) setDuplicateWarning('');
                    update('customer_id', c?.id ?? '');
                    setOwnerName(c?.farm_name ?? '');
                    checkDuplicate(field.field_name || '', c?.id ?? '');
                  }}
                  placeholder="Search customers..."
                  ariaLabel="Owner (Customer)"
                />
              </div>

              {/* Duplicate warning */}
              {duplicateWarning && (
                <div className="sm:col-span-2 flex items-center gap-2 px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-700">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {duplicateWarning}
                </div>
              )}

              <Input
                label="Legal Description"
                value={field.legal_description || ''}
                onChange={(e) => update('legal_description', e.target.value)}
                placeholder="e.g. NW 1/4 Sec 12 T34N R2E"
              />
              <Input
                label="County"
                value={field.county || ''}
                onChange={(e) => update('county', e.target.value)}
              />
              <Input
                label="State"
                value={field.state || ''}
                onChange={(e) => update('state', e.target.value)}
              />
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 px-3 py-2">
                <p className="text-xs text-secondary">Use the drawn field location to fill the legal description.</p>
                <span title={legalLookupPoint ? 'Look up the PLSS legal description from this field boundary' : 'Draw a field boundary before using legal lookup'}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<MapPinned className="h-4 w-4" />}
                    onClick={() => void handleLegalLookup()}
                    disabled={!legalLookupPoint}
                    loading={legalLookupLoading}
                  >
                    Legal lookup
                  </Button>
                </span>
              </div>
              <div>
                <Input
                  label="Acres to bill"
                  type="number"
                  min={0}
                  step={0.01}
                  value={field.override_acres ?? ''}
                  onChange={(e) => update('override_acres', e.target.value ? parseFloat(e.target.value) : null)}
                  placeholder={measuredPreview != null ? `Defaults to measured (${measuredPreview} ac)` : 'Acres to bill (e.g. what the monitor showed)'}
                />
                {billable != null ? (
                  <div className="mt-1.5 rounded-lg bg-crx-green-light border border-crx-green/20 px-3 py-2">
                    <p className="text-sm font-semibold text-crx-green">This field bills {billable} ac</p>
                    <p className="text-xs text-secondary">
                      {field.override_acres != null
                        ? 'from the acres you typed above'
                        : measuredPreview != null
                          ? 'from the map you drew'
                          : 'from the old total on file'}
                      {field.override_acres != null && measuredPreview != null ? ` (map measured ${measuredPreview} ac)` : ''}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-secondary mt-1">
                    No map yet - type the acres your monitor or records show to bill without drawing or importing.
                  </p>
                )}
                {field.override_acres != null && !isAcreInBand(field.override_acres) && (
                  <p className="text-xs text-red-600 mt-1">
                    Billable acres must be between {ACRE_BAND_MIN} and {ACRE_BAND_MAX}.
                  </p>
                )}
                {billable != null && measuredPreview != null && isAcreDivergent(billable, measuredPreview) && (
                  <p className="text-xs text-amber-600 mt-1 flex items-start gap-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      Billable is {Math.round(acreDivergencePct(billable, measuredPreview) ?? 0)}% {billable > measuredPreview ? 'above' : 'below'} the measured acres — double-check this field.
                    </span>
                  </p>
                )}
              </div>
            </div>
          </Card>

          {/* Crop & Soil */}
          <Card>
            <CardHeader title="Crop" accent="& Soil" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">Crop Type</label>
                <select
                  value={field.crop_type || ''}
                  onChange={(e) => update('crop_type', e.target.value || null)}
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                >
                  <option value="">Select crop...</option>
                  <option value="corn">Corn</option>
                  <option value="soybean">Soybean</option>
                  <option value="wheat">Wheat</option>
                  <option value="alfalfa">Alfalfa</option>
                  <option value="hay">Hay</option>
                  <option value="pasture">Pasture</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <Input
                label="Soil Type"
                value={field.soil_type || ''}
                onChange={(e) => update('soil_type', e.target.value)}
                placeholder="e.g. Drummer silty clay loam"
              />
              <div>
                <label className="block text-sm font-medium text-secondary mb-1">Irrigation</label>
                <label className="flex items-center gap-2 mt-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={field.irrigation || false}
                    onChange={(e) => update('irrigation', e.target.checked)}
                    className="w-4 h-4 rounded border-gray-300 text-crx-green focus:ring-crx-green"
                  />
                  <span className="text-sm">Irrigated field</span>
                </label>
              </div>
            </div>
          </Card>

          {/* FSA Numbers — Collapsible */}
          <Card>
            {/* The button lives inside the heading (not the reverse): headings cannot sit inside buttons. */}
            <h3 className="mb-4 text-lg font-semibold font-heading text-nav-dark">
              <button
                type="button"
                onClick={() => setFsaOpen(!fsaOpen)}
                aria-expanded={fsaOpen}
                className="w-full flex items-center justify-between text-left"
              >
                <span>
                  FSA
                  <span className="split-heading-accent"> Numbers</span>
                </span>
                {fsaOpen ? <ChevronUp className="w-4 h-4 text-secondary" /> : <ChevronDown className="w-4 h-4 text-secondary" />}
              </button>
            </h3>
            {fsaOpen && (
              <div className="mt-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <Input
                    label="Farm Number"
                    value={field.fsa_farm_number || ''}
                    onChange={(e) => update('fsa_farm_number', e.target.value)}
                    placeholder="USDA FSA farm #"
                  />
                  <Input
                    label="Tract Number"
                    value={field.fsa_tract_number || ''}
                    onChange={(e) => update('fsa_tract_number', e.target.value)}
                    placeholder="USDA FSA tract #"
                  />
                  <Input
                    label="Field Number"
                    value={field.fsa_field_number || ''}
                    onChange={(e) => update('fsa_field_number', e.target.value)}
                    placeholder="USDA FSA field #"
                  />
                </div>
                <p className="text-xs text-secondary mt-2">
                  FSA (Farm Service Agency) numbers are used for government program tracking.
                </p>
              </div>
            )}
          </Card>

          {/* Billing Splits — Collapsible */}
          <Card>
            {/* The button lives inside the heading (not the reverse): headings cannot sit inside buttons. */}
            <h3 className="mb-4 text-lg font-semibold font-heading text-nav-dark">
              <button
                type="button"
                onClick={() => setBillingOpen(!billingOpen)}
                aria-expanded={billingOpen}
                className="w-full flex items-center justify-between text-left"
              >
                <span>
                  Default Billing
                  <span className="split-heading-accent"> Splits</span>
                </span>
                {billingOpen ? <ChevronUp className="w-4 h-4 text-secondary" /> : <ChevronDown className="w-4 h-4 text-secondary" />}
              </button>
            </h3>
            {billingOpen && (
              // Locked while saving: the save reloads the split afterwards, which would drop an edit made meanwhile.
              <fieldset disabled={saving} className="mt-4 min-w-0">
                {/* Split Evenly lives here, not in the header: a button inside the open/close button is invalid HTML. */}
                <div className="flex items-start justify-between gap-3 mb-4">
                  <p className="text-xs text-secondary">
                    Who pays for this field. Product shares and application shares must each total 100%; a payer can be 0%.
                    Each change is kept in the history below.
                  </p>
                  {billingSplits.length > 1 && (
                    <Button variant="ghost" size="sm" onClick={distributeEvenly}>
                      Split Evenly
                    </Button>
                  )}
                </div>

                {billingSplits.length > 0 && (
                  <div className="space-y-3 mb-4">
                    <div className="flex items-center gap-3 px-3 text-xs text-secondary">
                      <span className="flex-1">Payer</span>
                      <span className="w-24">Product</span>
                      <span className="w-24">Application</span>
                      <span className="w-6" />
                    </div>
                    {billingSplits.map((split, idx) => (
                      <div key={split.customer_id} className="p-3 border border-gray-100 rounded-lg space-y-2">
                        <div className="flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <span className="text-sm font-medium text-nav-dark">{split.customer_name}</span>
                          </div>
                          {(['product', 'app'] as const).map((side) => (
                            <div key={side} className="w-24 relative">
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`${side === 'product' ? 'Product' : 'Application'} share for ${split.customer_name}`}
                                value={side === 'product' ? split.productText : split.appText}
                                onChange={(e) => updateShare(idx, side, e.target.value)}
                                className={`w-full px-3 py-1.5 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green pr-7 ${
                                  (side === 'product' ? split.productMicro : split.appMicro) == null ? 'border-red-300' : 'border-gray-200'
                                }`}
                              />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-secondary">%</span>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() => removeBillingSplit(idx)}
                            aria-label={`Remove ${split.customer_name} from the split`}
                            className="w-6 text-gray-400 hover:text-red-500 p-1"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        <input
                          type="text"
                          aria-label={`Notes for ${split.customer_name}`}
                          value={payerNotes[split.customer_id] ?? ''}
                          onChange={(e) => setPayerNotes((prev) => ({ ...prev, [split.customer_id]: e.target.value }))}
                          maxLength={2000}
                          placeholder="Notes for this payer (optional)"
                          className="w-full px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                        />
                      </div>
                    ))}

                    {(['product', 'app'] as const).map((side) => {
                      const total = side === 'product' ? productTotal : appTotal;
                      return (
                        <div key={side} className={`flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium ${
                          total === MICRO_100 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
                        }`}>
                          <span>{side === 'product' ? 'Product total' : 'Application total'}</span>
                          <span>{total === MICRO_100 ? '100.00' : microToExactPct(total)}%</span>
                        </div>
                      );
                    })}

                    <p className="text-xs text-secondary px-3">A change to who pays starts today.</p>
                  </div>
                )}

                {/* Add customer to split */}
                <CustomerSearchPicker
                  key={splitPickerKey}
                  value=""
                  selectedLabel=""
                  onSelect={(c) => {
                    if (c) addBillingSplit(c.id, c.farm_name);
                  }}
                  excludeIds={billingSplits.map((split) => split.customer_id)}
                  placeholder="Search customer to add to billing split..."
                  ariaLabel="Add customer to billing split"
                />

                {!isNew && pastPayers.length > 0 && (
                  <div className="mt-6 space-y-2">
                    <h4 className="text-sm font-medium text-nav-dark">Notes for earlier payers</h4>
                    {pastPayers.map((p) => (
                      <label key={p.customer_id} className="block text-xs text-secondary">
                        {p.customer_name}
                        <input
                          type="text"
                          aria-label={`Notes for ${p.customer_name}`}
                          value={payerNotes[p.customer_id] ?? ''}
                          onChange={(e) => setPayerNotes((prev) => ({ ...prev, [p.customer_id]: e.target.value }))}
                          maxLength={2000}
                          placeholder="Notes for this payer (optional)"
                          className="mt-1 w-full px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                        />
                      </label>
                    ))}
                  </div>
                )}

                {!isNew && (
                  <div className="mt-6">
                    <h4 className="text-sm font-medium text-nav-dark mb-2">Split history</h4>
                    <FieldSplitHistory history={splitHistory} inForceId={inForceSplit?.id ?? null} today={today} />
                  </div>
                )}
              </fieldset>
            )}
          </Card>

          {/* Notes */}
          <Card>
            <CardHeader title="Notes" accent="" />
            <textarea
              value={field.notes || ''}
              onChange={(e) => update('notes', e.target.value)}
              rows={3}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              placeholder="General notes about this field..."
            />
          </Card>

          {/* Active Status */}
          {!isNew && (
            <Card>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-nav-dark">Field Status</p>
                  <p className="text-xs text-secondary">Inactive fields are hidden from default views</p>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={field.is_active ?? true}
                    onChange={(e) => update('is_active', e.target.checked)}
                    className="w-4 h-4 rounded border-gray-300 text-crx-green focus:ring-crx-green"
                  />
                  <span className="text-sm">{field.is_active ? 'Active' : 'Inactive'}</span>
                </label>
              </div>
            </Card>
          )}

          <div className="flex justify-end">
            <Button icon={<Save className="w-4 h-4" />} onClick={() => void handleSave()} loading={saving} disabled={legalLookupLoading} title={legalLookupLoading ? 'Wait for the legal lookup to finish' : undefined}>
              {isNew ? 'Create Field' : 'Save Changes'}
            </Button>
          </div>
        </div>

        {/* Right Panel — Map */}
        <div className="lg:col-span-5">
          <Card className="lg:sticky lg:top-4">
            <CardHeader
              title="Field"
              accent="Location"
              action={
                <div className="flex items-center gap-1">
                    <span title={isBoundaryDrawing ? 'Finish or cancel the boundary sketch before adopting a USDA boundary' : 'Click a USDA field boundary on the map to preview it'}>
                      <Button
                        type="button"
                        variant={adoptCsbMode ? 'ghost' : 'secondary'}
                        size="sm"
                        icon={adoptCsbMode ? <X className="h-4 w-4" /> : <MousePointerSquareDashed className="h-4 w-4" />}
                        onClick={handleCsbModeToggle}
                        disabled={isBoundaryDrawing || !!editor.draft || measuring}
                        title={editor.draft ? 'Close the marker editor to adopt a boundary' : undefined}
                      >
                        {adoptCsbMode ? 'Cancel USDA' : 'Adopt USDA boundary'}
                      </Button>
                    </span>
                  <button
                    type="button"
                    onClick={() => setShowOtherFieldBoundaries((show) => !show)}
                    title={showOtherFieldBoundaries ? 'Hide other fields on this map' : 'Show other fields on this map'}
                    aria-label={showOtherFieldBoundaries ? 'Hide other fields on this map' : 'Show other fields on this map'}
                    className="rounded-lg p-2 text-secondary transition-colors hover:bg-gray-100 hover:text-nav-dark"
                  >
                    {showOtherFieldBoundaries ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                  </button>
                </div>
              }
            />
            <p className="text-xs text-secondary mb-3">
              {drawnPolygons.length > 0
                ? 'Use Redraw boundary or Add another section below the map. Remove a section from its confirmed list.'
                : 'Use the polygon tool (top-left of map) to draw this field\'s boundary.'}
            </p>
            {markerField && <MarkerTypeFilter value={markerFilter} onChange={setMarkerFilter} />}
            <CRXMap
              center={mapCenter}
              zoom={mapZoom}
              cameraTarget={cameraTarget}
              bounds={initialBounds}
              showLocateMe
              showFollowMe
              followMePaused={mapSearchFocused || isBoundaryDrawing || measuring || editor.placing || adoptCsbMode}
              showLayerToggle
              onReadyChange={setMarkerMapReady}
              onMapMoveEnd={handleMapMoveEnd}
              onMapClick={handleMapClick}
              className={`h-[400px] w-full ${isBoundaryDrawing ? 'crx-field-setup-drawing' : ''} ${editor.placing || adoptCsbMode || measuring ? 'cursor-crosshair' : ''}`}
            >
              {showOtherFieldBoundaries && (
                <FieldBoundaryLayer fields={nearbyOverlayFields} showLabels />
              )}
              {pendingCsbFeature && (
                <Source id="csb-preview" type="geojson" data={pendingCsbFeature}>
                  <Layer
                    id="csb-preview-fill"
                    type="fill"
                    paint={{ 'fill-color': '#f59e0b', 'fill-opacity': 0.22 }}
                  />
                  <Layer
                    id="csb-preview-outline"
                    type="line"
                    layout={{ 'line-cap': 'round', 'line-join': 'round' }}
                    paint={{ 'line-color': '#b45309', 'line-width': 3, 'line-dasharray': [2, 1.5] }}
                  />
                </Source>
              )}
              <AddressSearch onSelect={handleAddressSelect} onFocusChange={setMapSearchFocused} />
              <MeasureTool
                disabled={isBoundaryDrawing || !!editor.draft || editor.placing || adoptCsbMode || saving}
                onActiveChange={setMeasuring}
              />
              <DrawLayer
                initialPolygons={drawnPolygons}
                onPolygonsChange={handlePolygonsChange}
                allowRemoveSinglePart={canRemoveSingleBoundary(hasSavedBoundary)}
                disabled={!!editor.draft || adoptCsbMode || measuring}
                onDrawingStateChange={setIsBoundaryDrawing}
              />
              <FieldObstacleLayer obstacles={obstaclesForMap} interactive={!editor.placing && !adoptCsbMode && !isBoundaryDrawing && !measuring} />
            </CRXMap>
            {adoptCsbMode && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm text-amber-800">Click a field to preview its USDA boundary &mdash; USDA CSB 2016&ndash;2023 (beta)</p>
                {csbLookupLoading && <p className="mt-2 text-xs text-amber-700">Looking up USDA boundary&hellip;</p>}
                {pendingCsbFeature && !csbLookupLoading && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm font-medium text-amber-900">
                      ~{pendingCsbFeature.properties.acres.toFixed(1)} ac &middot; {pendingCsbFeature.properties.crop || 'Unknown crop'}
                    </p>
                    <div className="flex gap-2">
                      <Button type="button" variant="ghost" size="sm" onClick={finishCsbAdopt}>Cancel</Button>
                      <Button type="button" size="sm" onClick={handleAddCsbBoundary} disabled={saving}>Add boundary</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <FieldMarkerEditor editor={editor} fieldName={markerField?.name}
              ready={markersReady && markerPlacementAllowed} unavailable={read.status === 'unavailable'} />
            {/* Polygon list panel */}
            {drawnPolygons.length > 1 && (
              <div className="mt-3 space-y-2">
                <p className="text-xs font-medium text-secondary">Field sections</p>
                {drawnPolygons.map((poly, idx) => (
                  <div key={poly.drawId} className="flex items-center gap-3 p-2 border border-gray-100 rounded-lg">
                    <div className="w-3 h-3 rounded-full bg-crx-green shrink-0" />
                    <span className="flex-1 text-sm text-nav-dark truncate">
                      Part {idx + 1} of {drawnPolygons.length} &mdash; {poly.acres.toFixed(2)} ac
                    </span>
                    <button
                      type="button"
                      onClick={() => setPartPendingDelete(poly)}
                      title={`Delete part ${idx + 1}`}
                      aria-label={`Delete part ${idx + 1}`}
                      className="p-1 text-gray-400 hover:text-red-500"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                <div className="flex justify-between text-xs px-2 pt-1 font-medium text-crx-green">
                  <span>Total</span>
                  <span>{drawnPolygons.reduce((s, p) => s + p.acres, 0).toFixed(2)} acres</span>
                </div>
              </div>
            )}
            <div className="mt-4 border-t border-gray-100 pt-4">
              {markerField ? (
                <FieldMarkerPanel name="Field markers" read={read} refresh={refreshMarkers}
                  actions={markerPlacementAllowed && markersReady && !editor.draft && !editor.target && !editor.saving ? {
                    add: markerMapReady ? () => editor.begin(markerField) : undefined,
                    edit: (marker) => editor.begin(markerField, marker),
                    remove: editor.setTarget,
                    canEdit: editor.canEdit,
                  } : undefined} />
              ) : (
                <p className="text-sm text-secondary">Save this field before adding marker pins.</p>
              )}
            </div>
          </Card>
        </div>
      </div>

      <UnsavedChangesModal
        open={blocker.state === 'blocked' && !writingField}
        onStay={() => blocker.reset?.()}
        onLeave={() => blocker.proceed?.()}
      />

      <ConfirmModal
        open={partPendingDelete !== null}
        onClose={() => setPartPendingDelete(null)}
        onConfirm={() => {
          if (!partPendingDelete) return;
          handlePolygonsChange(drawnPolygons.filter((polygon) => polygon.drawId !== partPendingDelete.drawId));
          setPartPendingDelete(null);
        }}
        title="Delete field section?"
        message="This removes only this section from the field boundary. Save the field to apply the updated boundary."
        confirmLabel="Delete section"
        variant="danger"
      />

      <ConfirmModal
        open={staleWarning !== null}
        onClose={() => setStaleWarning(null)}
        onConfirm={() => {
          const w = staleWarning;
          setStaleWarning(null);
          void handleSave({
            versionId: w?.split?.id ?? w?.ack?.versionId,
            notes: { ...w?.ack?.notes, ...Object.fromEntries((w?.notes ?? []).map((n) => [n.customer_id, n.theirs])) },
          });
        }}
        title={!staleWarning?.split ? 'Note changed since you opened this field'
          : staleWarning.notes.length > 0 ? 'Changed since you opened this field' : 'Split changed since you opened this field'}
        message={staleWarning
          ? [
            staleWarning.split
              ? `A newer billing split (version ${staleWarning.split.version_number}) was saved by ${staleWarning.split.created_by_name ?? 'Unknown'} on ${new Date(staleWarning.split.created_at).toLocaleString()}, after you opened this field.`
              : '',
            ...staleWarning.notes.map((n) => n.theirs
              ? `Someone else changed the note for ${n.name} to "${n.theirs.length > 200 ? `${n.theirs.slice(0, 200)}…` : n.theirs}" after you opened this field.`
              : `Someone else cleared the note for ${n.name} after you opened this field.`),
            `Saving replaces ${(staleWarning.split ? 1 : 0) + staleWarning.notes.length > 1 ? 'them' : 'it'} with yours. To see it first, cancel and reload the page.`,
          ].filter(Boolean).join(' ')
          : ''}
        confirmLabel="Save mine anyway"
        variant="warning"
      />

      <ConfirmModal
        open={pendingLegalLookup !== null}
        onClose={() => setPendingLegalLookup(null)}
        onConfirm={() => {
          if (pendingLegalLookup) applyLegalLookup(pendingLegalLookup);
          setPendingLegalLookup(null);
        }}
        title="Replace legal description?"
        message="Legal lookup found a new Section, Township, and Range. Replace the legal description you entered?"
        confirmLabel="Replace description"
        variant="warning"
      />
    </div>
  );
}
