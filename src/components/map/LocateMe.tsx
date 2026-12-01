import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layer, Source, useMap } from 'react-map-gl/maplibre';
import type { FeatureCollection } from 'geojson';
import { LocateFixed, Loader2, Navigation } from 'lucide-react';
import { accuracyRing, locationErrorMessage, type Fix } from './mapMeasure';

interface LocateMeProps {
  onLocate: (longitude: number, latitude: number) => void;
  /** Offer Follow me (off by default; screens without pause wiring keep plain Locate me). */
  showFollow?: boolean;
  /** Another map task (drawing, measuring, pin placement) is active: Follow me pauses. */
  paused?: boolean;
}


const RECENTER_PX = 25;
const FOLLOW_OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };



/**
 * Locate me (one fix, recentres once) and Follow me (keeps the map on the live GPS fix).
 * The fix lives in component memory only: never stored, logged, sent to telemetry, or used
 * as a saved or search coordinate.
 */
export default function LocateMe({ onLocate, showFollow = false, paused = false }: LocateMeProps) {
  const { current: mapRef } = useMap();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [follow, setFollow] = useState<'off' | 'on' | 'paused'>('off');
  const [fix, setFix] = useState<Fix | null>(null);
  const watchIdRef = useRef<number | null>(null);
  // Bumped on every start/stop so a fix delivered after a pause or stop is ignored.
  const generationRef = useRef(0);

  const stopWatch = useCallback((next: 'off' | 'paused') => {
    generationRef.current += 1;
    if (watchIdRef.current !== null) navigator.geolocation?.clearWatch(watchIdRef.current);
    watchIdRef.current = null;
    setFix(null);
    setFollow((prev) => (prev === 'off' ? 'off' : next));
  }, []);

  const startFollow = () => {
    if (!navigator.geolocation) { setError(locationErrorMessage(null)); return; }
    setError(null);
    const generation = ++generationRef.current;
    setFollow('on');
    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        if (generation !== generationRef.current) return;
        const next = { lng: position.coords.longitude, lat: position.coords.latitude, accuracy: position.coords.accuracy };
        setFix(next);
        const map = mapRef?.getMap();
        if (!map) return;
        const projected = map.project([next.lng, next.lat]);
        const centre = map.project(map.getCenter());
        if (Math.hypot(projected.x - centre.x, projected.y - centre.y) > RECENTER_PX) {
          map.easeTo({ center: [next.lng, next.lat] });
        }
      },
      (positionError) => {
        if (generation !== generationRef.current) return;
        setError(locationErrorMessage(positionError.code));
        stopWatch('off');
        setFollow('off');
      },
      FOLLOW_OPTIONS,
    );
  };

  const handleFollowClick = () => {
    if (follow === 'on') { stopWatch('off'); setFollow('off'); }
    else startFollow();
  };

  // Pause when another map task starts, when the person moves the map, or the page is hidden.
  useEffect(() => {
    if (paused && follow === 'on') stopWatch('paused');
  }, [paused, follow, stopWatch]);

  useEffect(() => {
    const map = mapRef?.getMap();
    if (!map || follow !== 'on') return;
    // Only a person's drag, scroll or pinch carries originalEvent; our ease and react-map-gl's
    // internal camera syncs do not, so they never pause following.
    const onMoveStart = (event: object) => {
      const movement = event as { originalEvent?: unknown; crxSearchMove?: boolean };
      if (movement.originalEvent || movement.crxSearchMove) stopWatch('paused');
    };
    // Editing a saved boundary (select to move it, or open its corners) disables map panning, so
    // no movestart fires: pause as soon as a shape is picked for editing.
    const onDrawSelect = (event: object) => {
      if ((event as { features?: unknown[] }).features?.length) stopWatch('paused');
    };
    const onDrawMode = (event: object) => {
      if ((event as { mode?: string }).mode === 'direct_select') stopWatch('paused');
    };
    // Mapbox Draw fires its own event names on the map, which MapLibre's types do not list.
    const drawEvents = map as unknown as { on(type: string, fn: (event: object) => void): void; off(type: string, fn: (event: object) => void): void };
    map.on('movestart', onMoveStart);
    drawEvents.on('draw.selectionchange', onDrawSelect);
    drawEvents.on('draw.modechange', onDrawMode);
    return () => {
      map.off('movestart', onMoveStart);
      drawEvents.off('draw.selectionchange', onDrawSelect);
      drawEvents.off('draw.modechange', onDrawMode);
    };
  }, [mapRef, follow, stopWatch]);

  useEffect(() => {
    if (follow !== 'on') return;
    const onVisibility = () => { if (document.visibilityState === 'hidden') stopWatch('paused'); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [follow, stopWatch]);

  // Stop the watcher on unmount.
  useEffect(() => () => {
    generationRef.current += 1;
    if (watchIdRef.current !== null) navigator.geolocation?.clearWatch(watchIdRef.current);
  }, []);

  const handleLocate = () => {
    if (!navigator.geolocation) { setError(locationErrorMessage(null)); return; }
    setLoading(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        onLocate(position.coords.longitude, position.coords.latitude);
        setLoading(false);
      },
      (positionError) => { setLoading(false); setError(locationErrorMessage(positionError.code)); },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const fixData = useMemo<FeatureCollection | null>(() => fix && ({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [accuracyRing(fix)] } },
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [fix.lng, fix.lat] } },
    ],
  }), [fix]);

  const followLabel = follow === 'on' ? 'Stop following' : follow === 'paused' ? 'Follow me paused, tap to resume' : 'Follow me';

  return (
    <>
      <div className="crx-map-locate-control absolute top-16 left-4 z-10 max-[480px]:top-[50px] max-[480px]:left-2.5">
        <div className="flex items-start gap-2">
          <button
            type="button"
            onClick={handleLocate}
            disabled={loading}
            aria-label="Locate me"
            title="Center map on your location"
            className="bg-white rounded-lg shadow-md p-2.5 text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors"
          >
            {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : <LocateFixed className="w-5 h-5" />}
          </button>
          {showFollow && <button
            type="button"
            onClick={handleFollowClick}
            aria-pressed={follow === 'on'}
            aria-label={followLabel}
            title={followLabel}
            className={`rounded-lg shadow-md p-2.5 transition-colors ${follow === 'on' ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
          >
            <Navigation className="w-5 h-5" />
          </button>}
        {(follow !== 'off' || error) && (
          <div role="status" className={`max-w-[220px] self-center rounded-md bg-white shadow-md px-2 py-1 text-xs ${error ? 'text-red-600' : 'text-nav-dark'}`}>
            {error ?? (follow === 'paused'
              ? 'Follow me paused. Tap it to resume.'
              : fix ? `Following you · ±${Math.round(fix.accuracy)} m` : 'Finding your location…')}
          </div>
        )}
        </div>
      </div>
      {fixData && (
        <Source id="crx-follow" type="geojson" data={fixData}>
          <Layer id="crx-follow-accuracy" type="fill" filter={['==', '$type', 'Polygon']} paint={{ 'fill-color': '#2563eb', 'fill-opacity': 0.12 }} />
          <Layer id="crx-follow-dot" type="circle" filter={['==', '$type', 'Point']}
            paint={{ 'circle-radius': 7, 'circle-color': '#2563eb', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }} />
        </Source>
      )}
    </>
  );
}
