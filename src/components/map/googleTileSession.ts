const TILE_ORIGIN = 'https://tile.googleapis.com';
const REFRESH_BUFFER_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const TILE_TIMEOUT_MS = 8_000;

export interface GoogleTileSession {
  generation: number;
  token: string;
  expiresAt: number;
  tileSize: number;
}

export interface GoogleTileViewport {
  credit: string;
  maxZoom: number;
}

export type GoogleTileRaster = GoogleTileViewport & { session: GoogleTileSession };

interface GoogleTileBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

type GoogleZoomRect = Partial<GoogleTileBounds> & { maxZoom?: unknown };

function longitudeSpan(west: number, east: number): number {
  return east >= west ? east - west : east - west + 360;
}

function coversViewport(rect: GoogleZoomRect, viewport: GoogleTileBounds): boolean {
  const { north, south, west, east } = rect;
  if (typeof north !== 'number' || typeof south !== 'number' || !(north >= viewport.north && north <= 90 && south <= viewport.south && south >= -90)
    || typeof west !== 'number' || typeof east !== 'number' || !(west >= -180 && west <= 180 && east >= -180 && east <= 180)) return false;
  const width = longitudeSpan(west, east);
  const offset = (viewport.west - west + 360) % 360;
  return width === 360 || offset + longitudeSpan(viewport.west, viewport.east) <= width;
}

function viewportMaxZoom(rects: unknown, viewport: GoogleTileBounds): number {
  if (!Array.isArray(rects)) throw new GoogleTileRequestError(200);
  let fullCoverage = -1;
  for (const rect of rects as (GoogleZoomRect | null)[]) {
    const zoom = rect?.maxZoom;
    if (rect && typeof zoom === 'number' && Number.isInteger(zoom) && zoom >= 0 && coversViewport(rect, viewport)) {
      fullCoverage = Math.max(fullCoverage, zoom);
    }
  }
  // A partial rectangle cannot establish a safe zoom limit for the whole view.
  if (fullCoverage < 0) throw new GoogleTileRequestError(200);
  return Math.min(fullCoverage, 22);
}

export class GoogleTileRequestError extends Error {
  constructor(readonly status: number | null, readonly expired = false, readonly generation?: number) {
    super('Google map imagery is unavailable');
    this.name = 'GoogleTileRequestError';
  }
}

let active: { key: string; session?: GoogleTileSession; pending?: Promise<GoogleTileSession> } | undefined;
let generation = 0;

function providerError(status: number, payload: unknown, tileGeneration?: number): GoogleTileRequestError {
  const errors = (payload as { error?: { errors?: { reason?: unknown }[] } } | null)?.error?.errors;
  const expired = Array.isArray(errors) && errors.some((detail) => detail?.reason === 'expired');
  return new GoogleTileRequestError(status, expired, tileGeneration);
}

async function loadJson(url: URL, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (init?.signal?.aborted) throw new GoogleTileRequestError(null);
  init?.signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, timeoutMs);
  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(url, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    });
    payload = await response.json().catch(() => null);
  } catch {
    // Browser and provider errors can carry the request URL, including credentials.
    throw new GoogleTileRequestError(null);
  } finally {
    clearTimeout(timeout);
    init?.signal?.removeEventListener('abort', abort);
  }
  if (!response.ok) throw providerError(response.status, payload);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new GoogleTileRequestError(response.status);
  }
  return payload as Record<string, unknown>;
}

async function createSession(key: string): Promise<GoogleTileSession> {
  const url = new URL('/v1/createSession', TILE_ORIGIN);
  url.searchParams.set('key', key);
  const { session, expiry, tileWidth, tileHeight } = await loadJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mapType: 'satellite', layerTypes: ['layerRoadmap'], overlay: false, language: 'en-US', region: 'US',
    }),
  });
  // createSession returns expiry as a string containing Unix seconds.
  const expiresAt = typeof expiry === 'string' && /^\d+$/.test(expiry) ? Number(expiry) * 1000 : NaN;
  if (typeof session !== 'string' || !session.trim() || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()
    || typeof tileWidth !== 'number' || !Number.isSafeInteger(tileWidth) || tileWidth <= 0 || tileWidth !== tileHeight) {
    throw new GoogleTileRequestError(200);
  }
  return { generation: ++generation, token: session, expiresAt, tileSize: tileWidth };
}

export function getGoogleTileSession(key: string, rejected?: GoogleTileSession): Promise<GoogleTileSession> {
  if (!key.trim()) return Promise.reject(new GoogleTileRequestError(null));
  const entry = active?.key === key ? active : (active = { key });
  if (entry.pending) return entry.pending;
  if (entry.session && entry.session !== rejected && entry.session.expiresAt > Date.now() + REFRESH_BUFFER_MS) {
    return Promise.resolve(entry.session);
  }
  entry.session = undefined;
  entry.pending = createSession(key).then((session) => {
    entry.session = session;
    return session;
  }).finally(() => {
    entry.pending = undefined;
  });
  return entry.pending;
}

export function googleTileTemplate(session: GoogleTileSession): string {
  return `crx-google-tile://imagery/${session.generation}/{z}/{x}/{y}`;
}

export async function loadGoogleTile(templateUrl: string, signal: AbortSignal) {
  const match = /^crx-google-tile:\/\/imagery\/(\d+)\/(\d+\/\d+\/\d+)$/.exec(templateUrl);
  const tileGeneration = Number(match?.[1]);
  const entry = active;
  const session = entry?.session;
  if (!match || !entry || signal.aborted) {
    throw new DOMException('Google tile request cancelled', 'AbortError');
  }
  // Another map can renew the session; let this map join the new session without sending the old token.
  if (!session || session.generation !== tileGeneration) throw new GoogleTileRequestError(null, true, tileGeneration);
  const url = new URL(`/v1/2dtiles/${match[2]}`, TILE_ORIGIN);
  url.search = new URLSearchParams({ key: entry.key, session: session.token }).toString();
  const request = new AbortController();
  const abort = () => request.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, TILE_TIMEOUT_MS);
  let response: Response;
  let data: ArrayBuffer;
  try {
    response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: request.signal });
    if (!response.ok) throw providerError(response.status, await response.json().catch(() => null), tileGeneration);
    if (!/^image\/(?:png|jpeg)(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
      throw new GoogleTileRequestError(response.status, false, tileGeneration);
    }
    data = await response.arrayBuffer();
  } catch (error) {
    if (error instanceof GoogleTileRequestError) throw error;
    if (signal.aborted) throw new DOMException('Google tile request cancelled', 'AbortError');
    throw new GoogleTileRequestError(null, false, tileGeneration);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
  if (!data.byteLength) throw new GoogleTileRequestError(response.status, false, tileGeneration);
  return {
    data,
    cacheControl: response.headers.get('Cache-Control') ?? undefined,
    expires: response.headers.get('Expires') ?? undefined,
  };
}

const MERCATOR_MAX_LATITUDE = 85.0511287798;

/** Rounds bounds outward to the Web Mercator tile grid at this zoom, so Google learns no more than the tiles it serves. */
export function snapToTileGrid(bounds: GoogleTileBounds, zoom: number): GoogleTileBounds {
  const tiles = 2 ** zoom;
  const tileX = (lng: number) => ((lng + 180) / 360) * tiles;
  const lngOf = (x: number) => (x / tiles) * 360 - 180;
  const tileY = (lat: number) => {
    const rad = (Math.max(-MERCATOR_MAX_LATITUDE, Math.min(MERCATOR_MAX_LATITUDE, lat)) * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * tiles;
  };
  const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / tiles))) * 180) / Math.PI;
  return {
    west: lngOf(Math.floor(tileX(bounds.west))),
    east: lngOf(Math.ceil(tileX(bounds.east))),
    north: latOf(Math.max(0, Math.floor(tileY(bounds.north)))),
    south: latOf(Math.min(tiles, Math.ceil(tileY(bounds.south)))),
  };
}

export async function getGoogleTileViewport(
  key: string, session: GoogleTileSession, zoom: number, exactBounds: GoogleTileBounds,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<GoogleTileViewport> {
  // Exact map edges would reveal the Follow Me GPS fix (map centre); tile-aligned edges reveal only the tiles already requested.
  const bounds = snapToTileGrid(exactBounds, zoom);
  const longitude = (value: number) => ((value + 180) % 360 + 360) % 360 - 180;
  const latitude = (value: number) => Math.max(-89.999999, Math.min(89.999999, value));
  const coversWorld = bounds.east - bounds.west >= 360;
  const west = coversWorld ? -180 : longitude(bounds.west);
  const wrappedEast = longitude(bounds.east);
  const east = coversWorld || (wrappedEast === -180 && west > -180) ? 180 : wrappedEast;
  const viewport = { north: latitude(bounds.north), south: latitude(bounds.south), east, west };
  const url = new URL('/tile/v1/viewport', TILE_ORIGIN);
  url.search = new URLSearchParams({
    key, session: session.token, zoom: String(zoom), north: String(viewport.north), south: String(viewport.south),
    east: String(east), west: String(west),
  }).toString();
  const { copyright, maxZoomRects } = await loadJson(url, { signal: options?.signal }, options?.timeoutMs);
  if (typeof copyright !== 'string' || !copyright.trim()) throw new GoogleTileRequestError(200);
  return { credit: copyright, maxZoom: viewportMaxZoom(maxZoomRects, viewport) };
}
