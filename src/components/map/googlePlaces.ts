const PLACES_URL = 'https://places.googleapis.com/v1/places';

export interface GooglePlacePrediction {
  placeId: string;
  label: string;
}

async function requestPlaces(key: string, url: string, fields: string, signal: AbortSignal, body?: object) {
  const headers = new Headers({ 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields });
  if (body) headers.set('Content-Type', 'application/json');
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
    });
    if (response.ok) return await response.json();
  } catch {
    // Provider/browser errors can carry the entered address or API URL.
  }
  throw new Error('Google Places search is unavailable');
}

export async function autocompleteGooglePlaces(key: string, input: string, sessionToken: string, signal: AbortSignal) {
  const payload = await requestPlaces(key, `${PLACES_URL}:autocomplete`,
    'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text', signal,
    { input, sessionToken, includedRegionCodes: ['us'] }) as {
      suggestions?: { placePrediction?: { placeId?: unknown; text?: { text?: unknown } } }[];
    } | null;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Google Places returned an invalid search result');
  if (payload.suggestions === undefined) return [];
  if (!Array.isArray(payload.suggestions)) throw new Error('Google Places returned invalid suggestions');
  const results: GooglePlacePrediction[] = [];
  for (const entry of payload.suggestions) {
    const prediction = entry?.placePrediction;
    const placeId = prediction?.placeId;
    const label = prediction?.text?.text;
    if (typeof placeId === 'string' && placeId.trim() && placeId !== '.' && placeId !== '..' && typeof label === 'string' && label.trim()) {
      results.push({ placeId, label });
    }
  }
  if (payload.suggestions.length && !results.length) throw new Error('Google Places returned no valid suggestions');
  return results;
}

export async function locateGooglePlace(key: string, placeId: string, sessionToken: string, signal: AbortSignal) {
  const url = `${PLACES_URL}/${encodeURIComponent(placeId)}?${new URLSearchParams({ sessionToken })}`;
  const place = await requestPlaces(key, url, 'id,location,attributions', signal) as {
    id?: string;
    location?: { longitude?: number; latitude?: number };
    attributions?: { provider?: unknown; providerUri?: unknown }[];
  } | null;
  const lng = place?.location?.longitude;
  const lat = place?.location?.latitude;
  if (place?.id !== placeId || typeof lng !== 'number' || typeof lat !== 'number' || !isSearchLocation(lng, lat)) {
    throw new Error('Google Places returned an invalid location');
  }
  const attributions = (Array.isArray(place.attributions) ? place.attributions : []).flatMap((credit) => {
    if (typeof credit?.provider !== 'string' || !credit.provider.trim()) return [];
    const url = typeof credit.providerUri === 'string' && /^https?:\/\//i.test(credit.providerUri) ? credit.providerUri : undefined;
    return [{ name: credit.provider, url }];
  });
  return { lng, lat, attributions };
}

export function isSearchLocation(lng: unknown, lat: unknown): boolean {
  return typeof lng === 'number' && Number.isFinite(lng) && Math.abs(lng) <= 180
    && typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) <= 90;
}
