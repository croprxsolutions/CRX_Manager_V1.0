/**
 * Fetch static satellite map images for the selected fields on one job.
 *
 * This module intentionally has no React or PDF dependency. It gets geometry from
 * the job-scoped RPC, fits the overlay within Mapbox's static-image
 * URL limit, and returns PNG data URLs that a PDF renderer can draw directly.
 */
import { supabase, assertRpcResult } from './db';
import { fieldObstaclePinIdentity, isFieldObstaclePoint } from './fieldObstacles';
import type { FieldObstacle } from '../types';

const MAPBOX_STYLE = 'mapbox/satellite-streets-v12';
const MAPBOX_STATIC_URL = `https://api.mapbox.com/styles/v1/${MAPBOX_STYLE}/static`;
const MAX_STATIC_URL_LENGTH = 8_000;
const SIMPLIFY_TOLERANCES = [0, 0.00005, 0.0001, 0.0005, 0.001];
const MAPBOX_FETCH_TIMEOUT_MS = 10_000;
const JOB_MAP_DEADLINE_MS = 25_000;

interface JobMapImageOptions {
  overview?: boolean;
  perField?: boolean;
  widthPx?: number;
  heightPx?: number;
  hazards: ReadonlyMap<string, Promise<{ markers: readonly Pick<FieldObstacle, 'id' | 'point_geojson'>[] } | undefined>>;
}

export interface JobFieldMapImage {
  fieldId: string;
  hazardPins?: Array<{ identity: string; label: string }>;
  /** Spray order on this job, 1-based (from job_fields.sort_order; restarts per job). */
  sprayNumber?: number;
  fieldName: string;
  customerName: string | null;
  acres: number | null;
  centroidLat: number | null;
  centroidLng: number | null;
  dataUrl: string;
}

export interface JobMapImages {
  overview: string | null;
  overviewTooDetailed?: boolean;
  perField: JobFieldMapImage[];
  tooDetailedFields?: string[];
}

/** Exactly the columns get_job_fields_with_geojson returns. */
interface JobMapFieldRow {
  id: string;
  customer_id: string;
  field_name: string;
  total_acres: number | null;
  measured_acres: number | null;
  override_acres: number | null;
  centroid_geojson: string | null;
  boundary_geojson: string | null;
  sort_order: number | null;
}

interface JobFieldAcresRow {
  field_id: string | null;
  acres_to_treat: number | null;
}

type Position = [number, number, ...number[]];

interface PointGeometry {
  type: 'Point';
  coordinates: Position;
}

interface LineStringGeometry {
  type: 'LineString';
  coordinates: Position[];
}

interface PolygonGeometry {
  type: 'Polygon';
  coordinates: Position[][];
}

interface MultiPointGeometry {
  type: 'MultiPoint';
  coordinates: Position[];
}

interface MultiLineStringGeometry {
  type: 'MultiLineString';
  coordinates: Position[][];
}

interface MultiPolygonGeometry {
  type: 'MultiPolygon';
  coordinates: Position[][][];
}

interface GeometryCollectionGeometry {
  type: 'GeometryCollection';
  geometries: GeoJsonGeometry[];
}

type GeoJsonGeometry =
  | PointGeometry
  | LineStringGeometry
  | PolygonGeometry
  | MultiPointGeometry
  | MultiLineStringGeometry
  | MultiPolygonGeometry
  | GeometryCollectionGeometry;

interface BoundaryFeature {
  type: 'Feature';
  properties: Record<string, string | number>;
  geometry: GeoJsonGeometry;
}

interface BoundaryFeatureCollection {
  type: 'FeatureCollection';
  features: BoundaryFeature[];
}

interface ParsedJobField {
  id: string;
  sprayNumber: number;
  name: string;
  customerId: string;
  acres: number | null;
  centroidLat: number | null;
  centroidLng: number | null;
  geometry: GeoJsonGeometry;
}

interface BuildStaticUrlOptions {
  width: number;
  height: number;
  padding: number;
  token: string;
}

interface StaticImageBuild {
  url: string;
  /** The exact simplified GeoJSON encoded in `url`. */
  features: BoundaryFeature[];
}

interface GeometryBounds {
  minLongitude: number;
  maxLongitude: number;
  minMercatorLatitude: number;
  maxMercatorLatitude: number;
}

interface AcreageLabel {
  lat: number;
  lng: number;
  text: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPosition(value: unknown): value is Position {
  return Array.isArray(value)
    && value.length >= 2
    && typeof value[0] === 'number'
    && Number.isFinite(value[0])
    && typeof value[1] === 'number'
    && Number.isFinite(value[1])
    && value.slice(2).every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate));
}

function isPositionArray(value: unknown): value is Position[] {
  return Array.isArray(value) && value.every(isPosition);
}

function isPositionArrayArray(value: unknown): value is Position[][] {
  return Array.isArray(value) && value.every(isPositionArray);
}

function isPositionArrayArrayArray(value: unknown): value is Position[][][] {
  return Array.isArray(value) && value.every(isPositionArrayArray);
}

function parseGeometry(value: unknown): GeoJsonGeometry | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;

  switch (value.type) {
    case 'Point':
      return isPosition(value.coordinates) ? { type: 'Point', coordinates: value.coordinates } : null;
    case 'LineString':
      return isPositionArray(value.coordinates) && value.coordinates.length >= 2
        ? { type: 'LineString', coordinates: value.coordinates }
        : null;
    case 'Polygon':
      return isPositionArrayArray(value.coordinates) && value.coordinates.every((ring) => ring.length >= 4)
        ? { type: 'Polygon', coordinates: value.coordinates }
        : null;
    case 'MultiPoint':
      return isPositionArray(value.coordinates) ? { type: 'MultiPoint', coordinates: value.coordinates } : null;
    case 'MultiLineString':
      return isPositionArrayArray(value.coordinates) && value.coordinates.every((line) => line.length >= 2)
        ? { type: 'MultiLineString', coordinates: value.coordinates }
        : null;
    case 'MultiPolygon':
      return isPositionArrayArrayArray(value.coordinates)
        && value.coordinates.every((polygon) => polygon.every((ring) => ring.length >= 4))
        ? { type: 'MultiPolygon', coordinates: value.coordinates }
        : null;
    case 'GeometryCollection': {
      if (!Array.isArray(value.geometries)) return null;
      const geometries = value.geometries.map(parseGeometry).filter((geometry): geometry is GeoJsonGeometry => geometry !== null);
      return geometries.length > 0 ? { type: 'GeometryCollection', geometries } : null;
    }
    default:
      return null;
  }
}

function parseGeoJsonGeometry(raw: string | null): GeoJsonGeometry | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && parsed.type === 'Feature') return parseGeometry(parsed.geometry);
    return parseGeometry(parsed);
  } catch {
    return null;
  }
}

function centroidFromGeoJson(raw: string | null): { lat: number | null; lng: number | null } {
  const geometry = parseGeoJsonGeometry(raw);
  if (!geometry || geometry.type !== 'Point') return { lat: null, lng: null };
  return { lat: geometry.coordinates[1], lng: geometry.coordinates[0] };
}

function distanceToSegment(point: Position, start: Position, end: Position): number {
  const deltaX = end[0] - start[0];
  const deltaY = end[1] - start[1];
  if (deltaX === 0 && deltaY === 0) return Math.hypot(point[0] - start[0], point[1] - start[1]);
  const ratio = Math.max(0, Math.min(1, ((point[0] - start[0]) * deltaX + (point[1] - start[1]) * deltaY) / (deltaX * deltaX + deltaY * deltaY)));
  return Math.hypot(point[0] - (start[0] + ratio * deltaX), point[1] - (start[1] + ratio * deltaY));
}

/** A small local Douglas-Peucker implementation; @turf/simplify is not installed. */
function simplifyLine(points: Position[], tolerance: number): Position[] {
  if (points.length <= 2 || tolerance <= 0) return points;
  let greatestDistance = 0;
  let greatestIndex = 0;
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = distanceToSegment(points[index], points[0], points[points.length - 1]);
    if (distance > greatestDistance) {
      greatestDistance = distance;
      greatestIndex = index;
    }
  }
  if (greatestDistance <= tolerance) return [points[0], points[points.length - 1]];
  return [
    ...simplifyLine(points.slice(0, greatestIndex + 1), tolerance).slice(0, -1),
    ...simplifyLine(points.slice(greatestIndex), tolerance),
  ];
}

function samePosition(first: Position, second: Position): boolean {
  return first[0] === second[0] && first[1] === second[1];
}

function simplifyRing(ring: Position[], tolerance: number): Position[] {
  const closed = ring.length > 1 && samePosition(ring[0], ring[ring.length - 1]);
  const openRing = closed ? ring.slice(0, -1) : ring;
  const simplified = simplifyLine(openRing, tolerance);
  // A polygon ring must retain at least three vertices plus the closing vertex.
  if (simplified.length < 3) return ring;
  return [...simplified, simplified[0]];
}

function simplifyGeometry(geometry: GeoJsonGeometry, tolerance: number): GeoJsonGeometry {
  switch (geometry.type) {
    case 'LineString':
      return { ...geometry, coordinates: simplifyLine(geometry.coordinates, tolerance) };
    case 'Polygon':
      return { ...geometry, coordinates: geometry.coordinates.map((ring) => simplifyRing(ring, tolerance)) };
    case 'MultiLineString':
      return { ...geometry, coordinates: geometry.coordinates.map((line) => simplifyLine(line, tolerance)) };
    case 'MultiPolygon':
      return {
        ...geometry,
        coordinates: geometry.coordinates.map((polygon) => polygon.map((ring) => simplifyRing(ring, tolerance))),
      };
    case 'GeometryCollection':
      return { ...geometry, geometries: geometry.geometries.map((child) => simplifyGeometry(child, tolerance)) };
    default:
      return geometry;
  }
}

function positionsInGeometry(geometry: GeoJsonGeometry): Position[] {
  switch (geometry.type) {
    case 'Point':
      return [geometry.coordinates];
    case 'LineString':
    case 'MultiPoint':
      return geometry.coordinates;
    case 'Polygon':
    case 'MultiLineString':
      return geometry.coordinates.flat();
    case 'MultiPolygon':
      return geometry.coordinates.flat(2);
    case 'GeometryCollection':
      return geometry.geometries.flatMap(positionsInGeometry);
  }
}

function boundaryFeature(field: ParsedJobField, includeFill: boolean, tolerance = 0): BoundaryFeature {
  const properties: Record<string, string | number> = {
    stroke: '#FFD700',
    'stroke-width': 3,
  };
  if (includeFill) {
    properties.fill = '#FFD700';
    properties['fill-opacity'] = 0.15;
  }
  return { type: 'Feature', properties, geometry: simplifyGeometry(field.geometry, tolerance) };
}

function staticImageUrl(features: BoundaryFeature[], options: BuildStaticUrlOptions): string {
  const collection: BoundaryFeatureCollection = { type: 'FeatureCollection', features };
  const encodedOverlay = encodeURIComponent(JSON.stringify(collection));
  return `${MAPBOX_STATIC_URL}/geojson(${encodedOverlay})/auto/${options.width}x${options.height}?access_token=${encodeURIComponent(options.token)}&padding=${options.padding}`;
}

function buildStaticImageUrl(
  fields: ParsedJobField[],
  obstacleFeatures: BoundaryFeature[],
  options: BuildStaticUrlOptions,
): StaticImageBuild | null {
  for (const tolerance of SIMPLIFY_TOLERANCES) {
    const filledBoundaries = fields.map((field) => boundaryFeature(field, true, tolerance));
    // Obstacle points are useful but expendable. Under URL pressure, remove them
    // before removing the field fill, then simplify the boundary as a last resort.
    if (tolerance === 0 && obstacleFeatures.length > 0) {
      const features = [...filledBoundaries, ...obstacleFeatures];
      const url = staticImageUrl(features, options);
      if (url.length <= MAX_STATIC_URL_LENGTH) return { url, features };
    }
    const filledUrl = staticImageUrl(filledBoundaries, options);
    if (filledUrl.length <= MAX_STATIC_URL_LENGTH) return { url: filledUrl, features: filledBoundaries };

    const outlineBoundaries = fields.map((field) => boundaryFeature(field, false, tolerance));
    const outlineUrl = staticImageUrl(outlineBoundaries, options);
    if (outlineUrl.length <= MAX_STATIC_URL_LENGTH) return { url: outlineUrl, features: outlineBoundaries };
  }
  return null;
}

function clampDimension(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(1280, Math.round(value));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error('Map image could not be converted to a data URL'));
    reader.onerror = () => reject(reader.error ?? new Error('Map image could not be read'));
    reader.readAsDataURL(blob);
  });
}

async function decodeMapDataUrl(blob: Blob): Promise<string> {
  const url = await blobToDataUrl(blob);
  const image = new Image();
  image.src = url;
  await image.decode();
  return url;
}

/**
 * Web-Mercator Y scaled to the same 360-degree world width as longitude. Using
 * this scale (rather than normalized 0..1 Y) keeps X/Y bbox aspect ratios valid.
 */
function mapMercatorY(latitude: number): number {
  const clampedLatitude = Math.max(-85.051129, Math.min(85.051129, latitude));
  const radians = clampedLatitude * Math.PI / 180;
  return 180 - (180 * Math.log(Math.tan(radians) + 1 / Math.cos(radians))) / Math.PI;
}

function geometryBounds(features: BoundaryFeature[]): GeometryBounds | null {
  const positions = features.flatMap((feature) => positionsInGeometry(feature.geometry));
  if (positions.length === 0) return null;

  const longitudes = positions.map((position) => position[0]);
  const mercatorLatitudes = positions.map((position) => mapMercatorY(position[1]));
  const bounds: GeometryBounds = {
    minLongitude: Math.min(...longitudes),
    maxLongitude: Math.max(...longitudes),
    minMercatorLatitude: Math.min(...mercatorLatitudes),
    maxMercatorLatitude: Math.max(...mercatorLatitudes),
  };
  return bounds.minLongitude === bounds.maxLongitude
    || bounds.minMercatorLatitude === bounds.maxMercatorLatitude
    ? null
    : bounds;
}

/**
 * Pick a viewport whose usable (post-padding) area has the rendered geometry's
 * Mercator aspect ratio. Mapbox's `auto` camera then needs no letterboxing, so a
 * linear coordinate-to-pixel conversion maps precisely into the padded content box.
 */
function overviewOptionsForFeatures(
  features: BoundaryFeature[],
  baseOptions: Pick<BuildStaticUrlOptions, 'padding' | 'token'>,
): BuildStaticUrlOptions {
  const maxDimension = 1280;
  const maxContent = maxDimension - baseOptions.padding * 2;
  const minContentSide = 240;
  const bounds = geometryBounds(features);
  if (!bounds) {
    return { ...baseOptions, width: maxDimension, height: maxDimension };
  }

  const mercatorWidth = bounds.maxLongitude - bounds.minLongitude;
  const mercatorHeight = bounds.maxMercatorLatitude - bounds.minMercatorLatitude;
  const aspect = mercatorWidth / mercatorHeight;
  if (!Number.isFinite(aspect) || aspect <= 0) {
    return { ...baseOptions, width: maxDimension, height: maxDimension };
  }

  let contentWidth: number;
  let contentHeight: number;
  if (aspect >= 1) {
    contentHeight = Math.max(minContentSide, maxContent / aspect);
    contentWidth = Math.min(maxContent, contentHeight * aspect);
  } else {
    contentWidth = Math.max(minContentSide, maxContent * aspect);
    contentHeight = Math.min(maxContent, contentWidth / aspect);
  }

  return {
    ...baseOptions,
    width: Math.min(maxDimension, Math.max(1, Math.round(contentWidth + baseOptions.padding * 2))),
    height: Math.min(maxDimension, Math.max(1, Math.round(contentHeight + baseOptions.padding * 2))),
  };
}

/**
 * Mapbox expands the shorter camera axis when an exceptionally thin bbox cannot
 * match the 240px minimum. Derive that camera bbox from the rendered geometry so
 * labels remain correct even in that otherwise-impossible floor/max-dimension case.
 */
function viewportBoundsForOptions(
  bounds: GeometryBounds,
  options: Pick<BuildStaticUrlOptions, 'width' | 'height' | 'padding'>,
): GeometryBounds {
  const geometryWidth = bounds.maxLongitude - bounds.minLongitude;
  const geometryHeight = bounds.maxMercatorLatitude - bounds.minMercatorLatitude;
  const contentWidth = options.width - options.padding * 2;
  const contentHeight = options.height - options.padding * 2;
  const geometryAspect = geometryWidth / geometryHeight;
  const viewportAspect = contentWidth / contentHeight;

  if (geometryAspect > viewportAspect) {
    const viewportHeight = geometryWidth / viewportAspect;
    const extraHeight = (viewportHeight - geometryHeight) / 2;
    return {
      ...bounds,
      minMercatorLatitude: bounds.minMercatorLatitude - extraHeight,
      maxMercatorLatitude: bounds.maxMercatorLatitude + extraHeight,
    };
  }
  if (geometryAspect < viewportAspect) {
    const viewportWidth = geometryHeight * viewportAspect;
    const extraWidth = (viewportWidth - geometryWidth) / 2;
    return {
      ...bounds,
      minLongitude: bounds.minLongitude - extraWidth,
      maxLongitude: bounds.maxLongitude + extraWidth,
    };
  }
  return bounds;
}

/** Fit the overview to the exact overlay sent to Mapbox. */
function buildOverviewStaticImage(
  fields: ParsedJobField[],
  token: string,
): (StaticImageBuild & { options: BuildStaticUrlOptions }) | null {
  let options: BuildStaticUrlOptions = { width: 1280, height: 1280, padding: 40, token };
  // Width/height contribute only a few URL characters, but repeat until the URL
  // overlay choice and aspect calculation agree so labels use the exact
  // geometry Mapbox receives.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const built = buildStaticImageUrl(fields, [], options);
    if (!built) return null;
    const matchedOptions = overviewOptionsForFeatures(built.features, options);
    if (matchedOptions.width === options.width && matchedOptions.height === options.height) {
      return { ...built, options };
    }
    options = matchedOptions;
  }
  return null;
}

function formatAcreageLabel(acres: number | null): string | null {
  if (acres == null || !Number.isFinite(acres)) return null;
  return `${(Math.round(acres * 100) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })} ac`;
}

/**
 * The Static Images API does not render text labels from GeoJSON. On browsers that
 * support bitmap decoding, draw acreage labels at the field centroids after the
 * satellite PNG is fetched. Older browsers still receive the outlined map.
 */
async function addAcreageLabels(
  blob: Blob,
  fallbackDataUrl: string,
  fields: ParsedJobField[],
  renderedFeatures: BoundaryFeature[],
  options: Pick<BuildStaticUrlOptions, 'width' | 'height' | 'padding'>,
): Promise<string> {
  const labels: AcreageLabel[] = fields.flatMap((field) => {
    const acres = formatAcreageLabel(field.acres);
    const text = acres ? `${field.sprayNumber} · ${acres}` : String(field.sprayNumber);
    return field.centroidLat != null && field.centroidLng != null
      ? [{ lat: field.centroidLat, lng: field.centroidLng, text }]
      : [];
  });
  if (labels.length === 0 || typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return fallbackDataUrl;
  }

  const bounds = geometryBounds(renderedFeatures);
  if (!bounds) return fallbackDataUrl;
  const viewportBounds = viewportBoundsForOptions(bounds, options);

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = options.width;
    canvas.height = options.height;
    const context = canvas.getContext('2d');
    if (!context) return fallbackDataUrl;
    context.drawImage(bitmap, 0, 0, options.width, options.height);
    context.font = 'bold 18px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const contentWidth = options.width - options.padding * 2;
    const contentHeight = options.height - options.padding * 2;
    labels.forEach((label) => {
      const x = options.padding + ((label.lng - viewportBounds.minLongitude) / (viewportBounds.maxLongitude - viewportBounds.minLongitude)) * contentWidth;
      const y = options.padding + ((mapMercatorY(label.lat) - viewportBounds.minMercatorLatitude) / (viewportBounds.maxMercatorLatitude - viewportBounds.minMercatorLatitude)) * contentHeight;
      const textWidth = context.measureText(label.text).width;
      context.fillStyle = 'rgba(0, 0, 0, 0.72)';
      context.fillRect(x - textWidth / 2 - 6, y - 12, textWidth + 12, 24);
      context.fillStyle = '#FFD700';
      context.fillText(label.text, x, y);
    });
    return canvas.toDataURL('image/png');
  } catch (error) {
    console.warn('Unable to draw field acreage labels on the overview map.', error);
    return fallbackDataUrl;
  } finally {
    bitmap?.close();
  }
}

async function fetchImageDataUrl(
  url: string,
  label: 'overview' | 'field',
  jobSignal: AbortSignal,
  overview?: {
    fields: ParsedJobField[];
    features: BoundaryFeature[];
    options: Pick<BuildStaticUrlOptions, 'width' | 'height' | 'padding'>;
  },
): Promise<string | null> {
  if (jobSignal.aborted) return null;
  const controller = new AbortController();
  const abortForJob = () => controller.abort();
  jobSignal.addEventListener('abort', abortForJob, { once: true });
  const timeoutId = setTimeout(() => controller.abort(), MAPBOX_FETCH_TIMEOUT_MS);
  const cutoff = new Promise<null>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  try {
    const response = await Promise.race([fetch(url, { signal: controller.signal }), cutoff]);
    if (!response) {
      console.warn(`Mapbox ${label} print image timed out.`);
      return null;
    }
    if (!response.ok) {
      console.warn(`Mapbox ${label} print image returned ${response.status}.`);
      return null;
    }
    if (response.headers?.has('X-Staticmap-API-Warning')) {
      console.warn(`Mapbox ${label} print image returned a provider warning.`);
      return null;
    }
    const blob = await Promise.race([response.blob(), cutoff]);
    if (!blob) return null;
    if (blob.size === 0 || !/^image\/(?:png|jpeg)(?:\s*;|$)/i.test(blob.type)) {
      console.warn(`Mapbox ${label} print image returned an unusable image type.`);
      return null;
    }
    const dataUrl = await Promise.race([decodeMapDataUrl(blob), cutoff]);
    if (!dataUrl || !overview) return dataUrl;
    return await Promise.race([
      addAcreageLabels(blob, dataUrl, overview.fields, overview.features, overview.options), cutoff,
    ]);
  } catch {
    console.warn(`Mapbox ${label} print image ${controller.signal.aborted ? 'timed out' : 'failed'}.`);
    return null;
  } finally {
    clearTimeout(timeoutId);
    jobSignal.removeEventListener('abort', abortForJob);
  }
}

async function customerNamesById(customerIds: string[], signal: AbortSignal): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (customerIds.length === 0) return names;
  try {
    const { data, error } = await supabase
      .from('customers_crew')
      .select('id, farm_name')
      .in('id', customerIds)
      .abortSignal(signal);
    if (signal.aborted) return names;
    if (error) {
      console.warn('Unable to load field-map customer names.', error);
      return names;
    }
    (data as Array<{ id: string; farm_name: string | null }> | null)?.forEach((customer) => {
      if (customer.farm_name) names.set(customer.id, customer.farm_name);
    });
  } catch (error) {
    if (!signal.aborted) console.warn('Unable to load field-map customer names.', error);
  }
  return names;
}

interface FieldHazardLocation {
  identities: string[];
  feature: BoundaryFeature & { geometry: PointGeometry };
}

const HAZARD_PIN_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// Reserve room for the whole medium pin, including the letter, in the fitted image.
const HAZARD_PIN_SPACING_PX = 56;

function groupFieldHazardLocations(markers: readonly Pick<FieldObstacle, 'id' | 'point_geojson'>[]): FieldHazardLocation[] {
  const pins = new Map<string, FieldHazardLocation>();
  for (const { id, point_geojson } of markers) {
    if (!isFieldObstaclePoint(point_geojson)) continue;
    const [longitude, latitude] = point_geojson.coordinates;
    const identity = fieldObstaclePinIdentity(id, point_geojson);
    const location = JSON.stringify([longitude, latitude]);
    const existing = pins.get(location);
    if (existing) {
      existing.identities.push(identity);
      continue;
    }
    pins.set(location, {
      identities: [identity],
      feature: {
        type: 'Feature',
        properties: { 'marker-color': '#dc2626', 'marker-size': 'medium' },
        geometry: { type: 'Point', coordinates: [longitude, latitude] },
      },
    });
  }
  return [...pins.values()];
}

function fieldObstacleFeatures(
  markers: readonly Pick<FieldObstacle, 'id' | 'point_geojson'>[],
  field: ParsedJobField,
  options: BuildStaticUrlOptions,
) {
  const locations = groupFieldHazardLocations(markers);
  if (locations.length === 0) return [];
  // Fitting all candidates gives a conservative scale. Dropping a point can only shrink the bounds.
  const bounds = geometryBounds([boundaryFeature(field, false), ...locations.map(({ feature }) => feature)]);
  if (!bounds) return [];
  const scale = Math.min(
    (options.width - options.padding * 2) / (bounds.maxLongitude - bounds.minLongitude),
    (options.height - options.padding * 2) / (bounds.maxMercatorLatitude - bounds.minMercatorLatitude),
  );
  if (scale <= 0) return [];

  const selected: Array<FieldHazardLocation & { label: string; x: number; y: number }> = [];
  for (const location of locations) {
    const label = HAZARD_PIN_LABELS[selected.length];
    if (!label) break;
    const [lon, lat] = location.feature.geometry.coordinates;
    const x = (lon - bounds.minLongitude) * scale;
    const y = (mapMercatorY(lat) - bounds.minMercatorLatitude) * scale;
    const overlaps = selected.some((pin) => Math.abs(x - pin.x) < HAZARD_PIN_SPACING_PX
      && Math.abs(y - pin.y) < HAZARD_PIN_SPACING_PX);
    if (overlaps) continue;
    location.feature.properties['marker-symbol'] = label.toLowerCase();
    selected.push({ ...location, label, x, y });
  }
  return selected;
}

/**
 * Each job field's map pin (boundary centroid) for the sheet's directions links.
 * Best effort: a failed read returns an empty map and the sheet prints without links.
 */
export async function fetchJobFieldLocations(jobId: string): Promise<Map<string, { lat: number; lng: number }>> {
  const locations = new Map<string, { lat: number; lng: number }>();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cutoff = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, JOB_MAP_DEADLINE_MS);
  });
  try {
    const rows = await Promise.race([readJobMapFieldRows(jobId, controller.signal), cutoff]);
    rows?.forEach((row) => {
      const { lat, lng } = centroidFromGeoJson(row.centroid_geojson);
      if (lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng)) locations.set(row.id, { lat, lng });
    });
  } catch {
    // Directions are optional; the crew sheet still prints.
  } finally {
    clearTimeout(timer);
  }
  return locations;
}

/**
 * Number one job's fields 1..n in spray order (sort_order, then the RPC's order),
 * counting every job field, mapped or not, so map numbers match the sheet's stops.
 * An unset sort_order counts as 0, exactly as the sheet's fetch does (chemicalApplicationReportFetch).
 */
export function sprayNumbersByFieldId(rows: Array<Pick<JobMapFieldRow, 'id' | 'sort_order'>>): Map<string, number> {
  return new Map(rows
    .map((row, index) => ({ id: row.id, order: row.sort_order ?? 0, index }))
    .sort((first, second) => first.order - second.order || first.index - second.index)
    .map((row, rank) => [row.id, rank + 1] as const));
}

/**
 * Fetch the satellite overview and close-up maps for one saved job.
 *
 * Failures are deliberately non-fatal: a field sheet remains printable without a
 * Mapbox token, map geometry, or a successfully downloaded static image.
 */
export async function fetchJobMapImages(
  jobId: string,
  opts: JobMapImageOptions,
): Promise<JobMapImages | null> {
  const token = import.meta.env.VITE_MAPBOX_TOKEN as string | undefined;
  if (!jobId || !token?.trim()) {
    console.warn('Skipping applicator-sheet maps because VITE_MAPBOX_TOKEN is not configured.');
    return null;
  }

  const controller = new AbortController();
  const result: JobMapImages = { overview: null, perField: [] };
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const cutoff = new Promise<void>((resolve) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      resolve();
    }, JOB_MAP_DEADLINE_MS);
  });
  try {
    await Promise.race([collectJobMapImages(jobId, opts, token.trim(), controller.signal, result), cutoff]);
    result.perField.sort((first, second) => (first.sprayNumber ?? 0) - (second.sprayNumber ?? 0));
    return result.overview || result.overviewTooDetailed || result.perField.length > 0 || result.tooDetailedFields?.length
      ? result : null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function readJobMapFieldRows(jobId: string, signal: AbortSignal): Promise<JobMapFieldRow[]> {
  const { data, error } = await supabase.rpc('get_job_fields_with_geojson', { p_job_id: jobId }).abortSignal(signal);
  if (signal.aborted) return [];
  if (error) throw error;
  return assertRpcResult<JobMapFieldRow[]>(data, 'get_job_fields_with_geojson');
}

async function loadJobMapFields(jobId: string, signal: AbortSignal): Promise<ParsedJobField[]> {
  const rows = await readJobMapFieldRows(jobId, signal);
  if (signal.aborted) return [];
  const jobAcresByFieldId = new Map<string, number | null>();
  try {
    const { data: jobFields, error: jobFieldsError } = await supabase
      .from('job_fields')
      .select('field_id, acres_to_treat')
      .eq('job_id', jobId)
      .abortSignal(signal);
    if (signal.aborted) return [];
    if (jobFieldsError) {
      console.warn('Unable to load job-specific field acres for applicator-sheet maps.', jobFieldsError);
    } else {
      (jobFields as JobFieldAcresRow[] | null)?.forEach((jobField) => {
        if (jobField.field_id) jobAcresByFieldId.set(jobField.field_id, jobField.acres_to_treat);
      });
    }
  } catch (error) {
    if (!signal.aborted) console.warn('Unable to load job-specific field acres for applicator-sheet maps.', error);
  }
  if (signal.aborted) return [];
  // Spray numbers 1, 2, 3 follow job_fields.sort_order for THIS job only (Sol 86).
  const sprayNumberById = sprayNumbersByFieldId(rows);
  return rows
    .map((row): ParsedJobField | null => {
      const geometry = parseGeoJsonGeometry(row.boundary_geojson);
      if (!geometry || (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon')) return null;
      const centroid = centroidFromGeoJson(row.centroid_geojson);
      return {
        id: row.id,
        sprayNumber: sprayNumberById.get(row.id) ?? 0,
        name: row.field_name,
        customerId: row.customer_id,
        acres: jobAcresByFieldId.get(row.id) ?? null,
        centroidLat: centroid.lat,
        centroidLng: centroid.lng,
        geometry,
      };
    })
    .filter((field): field is ParsedJobField => field !== null)
    .sort((first, second) => first.sprayNumber - second.sprayNumber);
}

async function collectJobMapImages(
  jobId: string,
  opts: JobMapImageOptions,
  token: string,
  signal: AbortSignal,
  result: JobMapImages,
): Promise<void> {
  try {
    const fields = await loadJobMapFields(jobId, signal);
    if (signal.aborted) return;

    if (fields.length === 0) {
      console.warn('Skipping applicator-sheet maps because this job has no field boundaries.');
      return;
    }

    const customerNames = await customerNamesById([...new Set(fields.map((field) => field.customerId))], signal);
    if (signal.aborted) return;
    const widthOverride = opts.widthPx;
    const heightOverride = opts.heightPx;
    const perFieldOptions: BuildStaticUrlOptions = {
      width: clampDimension(widthOverride ?? 1000, 1000),
      height: clampDimension(heightOverride ?? 700, 700),
      padding: 40,
      token,
    };

    async function readOverview() {
      if (opts.overview === false) return;
      const overviewImage = buildOverviewStaticImage(fields, token);
      if (overviewImage) {
        const overview = await fetchImageDataUrl(
          overviewImage.url,
          'overview',
          signal,
          { fields, features: overviewImage.features, options: overviewImage.options },
        );
        if (signal.aborted) return;
        result.overview = overview;
      } else {
        result.overviewTooDetailed = true;
        console.warn('Skipping applicator-sheet overview map because its geometry exceeds Mapbox URL limits.');
      }
    }

    async function readFieldPicture(field: ParsedJobField, markers: readonly Pick<FieldObstacle, 'id' | 'point_geojson'>[]) {
      const fieldObstacles = fieldObstacleFeatures(markers, field, perFieldOptions);
      const image = buildStaticImageUrl([field], fieldObstacles.map((pin) => pin.feature), perFieldOptions);
      if (!image) {
        (result.tooDetailedFields ??= []).push(field.id);
        return;
      }
      const dataUrl = await fetchImageDataUrl(image.url, 'field', signal);
      if (signal.aborted || !dataUrl) return;
      const includedFeatures = new Set(image.features);
      result.perField.push({
        fieldId: field.id,
        hazardPins: fieldObstacles.flatMap(({ feature, identities, label }) => (
          includedFeatures.has(feature) ? identities.map((identity) => ({ identity, label })) : []
        )),
        sprayNumber: field.sprayNumber,
        fieldName: field.name,
        customerName: customerNames.get(field.customerId) ?? null,
        acres: field.acres,
        centroidLat: field.centroidLat,
        centroidLng: field.centroidLng,
        dataUrl,
      });
    }

    const activePictures = new Set<Promise<void>>();
    async function readWhenReady(field: ParsedJobField) {
      const hazards = await opts.hazards.get(field.id);
      while (!signal.aborted && activePictures.size >= 2) await Promise.race(activePictures);
      if (signal.aborted) return;
      const picture = readFieldPicture(field, hazards?.markers ?? []).finally(() => activePictures.delete(picture));
      activePictures.add(picture);
      await picture;
    }
    await Promise.all([readOverview(), ...(opts.perField === false ? [] : fields.map(readWhenReady))]);
  } catch (error) {
    if (!signal.aborted) console.warn('Unable to load applicator-sheet field maps.', error);
  }
}
