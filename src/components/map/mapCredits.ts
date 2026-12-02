import type { Map as MapLibreMap } from 'maplibre-gl';
import type { MapPicture } from './mapPreferences';

// Same credit set as the step 0 proof: mapbox-gl drew the logo itself, MapLibre does not.
const link = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;

const USDA_ATTRIBUTION = link(
  'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer',
  'USDA, USGS The National Map: Orthoimagery',
);

// MapLibre's credit sanitizer drops data: image sources, so the logo is a CSS background (maplibreSetup.ts).
const MAPBOX_LOGO = `<a class="crx-mapbox-logo" href="https://www.mapbox.com/" target="_blank" rel="noopener noreferrer" title="Mapbox"><span class="crx-mapbox-logo-text">Mapbox</span></a>`;

/** Mapbox's feedback page reads its position hash as lng/lat/zoom, as mapbox-gl's own credit did. */
export function feedbackHref(lng: number, lat: number, zoom: number): string {
  return `https://apps.mapbox.com/feedback/#/${lng}/${lat}/${zoom}`;
}

export function listenForMapFeedback(map: MapLibreMap): () => void {
  const container = map.getContainer();
  const selector = 'a.crx-mapbox-feedback';
  const events = ['pointerdown', 'mousedown', 'click', 'contextmenu', 'focusin', 'keydown'];
  const update = (link: HTMLAnchorElement | null) => {
    if (!link) return;
    const center = map.getCenter();
    link.href = feedbackHref(center.lng, center.lat, map.getZoom());
  };
  const onInput = (event: Event) => update((event.target as Element | null)?.closest?.<HTMLAnchorElement>(selector) ?? null);
  const onMoveEnd = () => update(container.querySelector(selector));
  // Native menus may take the address before click/contextmenu. Refresh it on pointerdown or keydown.
  for (const event of events) container.addEventListener(event, onInput, true);
  map.on('moveend', onMoveEnd);
  onMoveEnd();
  return () => {
    for (const event of events) container.removeEventListener(event, onInput, true);
    map.off('moveend', onMoveEnd);
  };
}

/** Credit HTML for the picture on screen; Satellite adds the Maxar imagery credit. */
export function mapAttribution(picture: Exclude<MapPicture, 'google'>): string {
  if (picture === 'usda') return USDA_ATTRIBUTION;
  return [
    MAPBOX_LOGO,
    link('https://www.mapbox.com/about/maps/', '© Mapbox'),
    link('https://www.openstreetmap.org/copyright', '© OpenStreetMap'),
    ...(picture === 'satellite' ? [link('https://www.maxar.com/', '© Maxar')] : []),
    `<strong><a class="crx-mapbox-feedback" href="https://apps.mapbox.com/feedback/" target="_blank" rel="noopener noreferrer">Improve this map</a></strong>`,
  ].join(' ');
}
