/** Pure maths for the map's measure and Follow me tools (kept apart for fast refresh). */

export type LngLat = [number, number];

const EARTH_RADIUS_M = 6_371_008.8; // @turf/helpers' earth radius, so feet match turf distance
const FEET_PER_METRE = 1 / 0.3048;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Ground (great-circle) distance in feet between two [lng, lat] points. */
export function groundDistanceFeet([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h))) * FEET_PER_METRE;
}

export function formatDistance(feet: number): string {
  const ft = `${Math.round(feet).toLocaleString()} ft`;
  return feet > 5280 ? `${ft} (${(feet / 5280).toFixed(2)} mi)` : ft;
}

export interface Fix { lng: number; lat: number; accuracy: number }

export function locationErrorMessage(code: number | null): string {
  switch (code) {
    case 1: return 'Location is off for this site. Turn it on in your phone or browser settings.';
    case 3: return 'Finding your location took too long. Try again.';
    case null: return 'Location is not available on this device.';
    default: return "Couldn't find your location right now.";
  }
}

/** Accuracy ring as a polygon (circle-radius is in pixels, accuracy is in metres). */
export function accuracyRing({ lng, lat, accuracy }: Fix, steps = 48): number[][] {
  const metresPerDegLat = 111_320;
  const metresPerDegLng = metresPerDegLat * Math.cos((lat * Math.PI) / 180);
  const ring: number[][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = (2 * Math.PI * (i % steps)) / steps;
    ring.push([lng + (accuracy * Math.cos(angle)) / metresPerDegLng, lat + (accuracy * Math.sin(angle)) / metresPerDegLat]);
  }
  return ring;
}
