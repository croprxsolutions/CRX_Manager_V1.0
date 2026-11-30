import { isSearchLocation } from './googlePlaces';

const COORDINATES = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))$/;
const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN as string | undefined;
type SearchCoordinate = [lng: number, lat: number];

export interface MapboxAddressResult {
  label: string;
  center: SearchCoordinate;
}

export function parseAddressCoordinates(text: string): SearchCoordinate | null | undefined {
  const match = COORDINATES.exec(text);
  if (!match) return undefined;
  const [, lat, lng] = match.map(Number);
  return isSearchLocation(lng, lat) ? [lng, lat] : null;
}

export async function searchMapboxAddresses(text: string, signal: AbortSignal): Promise<MapboxAddressResult[]> {
  if (!MAPBOX_TOKEN) throw new Error('Mapbox search is unavailable');
  const url = new URL(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(text)}.json`);
  url.search = new URLSearchParams({ access_token: MAPBOX_TOKEN, country: 'US', limit: '5' }).toString();
  try {
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal });
    if (response.ok) {
      const data = await response.json() as { features?: { place_name?: unknown; center?: number[] }[] } | null;
      if (Array.isArray(data?.features)) return data.features.flatMap((item) => {
        const [lng, lat] = Array.isArray(item?.center) ? item.center : [];
        return typeof item?.place_name === 'string' && isSearchLocation(lng, lat)
          ? [{ label: item.place_name, center: [lng, lat] }] : [];
      });
    }
  } catch {
    // Do not expose provider URLs or addresses in errors.
  }
  throw new Error('Mapbox search is unavailable');
}
