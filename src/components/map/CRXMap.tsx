import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import Map, { NavigationControl, type MapRef } from 'react-map-gl/maplibre';
import type { MapLibreEvent } from 'maplibre-gl';
import './maplibreSetup';
import { Loader2, AlertTriangle, RefreshCw } from 'lucide-react';
import LayerToggle from './LayerToggle';
import LocateMe from './LocateMe';
import MapPictureAttribution from './MapPictureAttribution';
import { MapPictureContext } from './MapPictureContext';
import MapPictureNotice from './MapPictureNotice';
import { type MapPicture } from './mapPreferences';
import { useMapPicture } from './useMapPicture';

const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN as string | undefined;

export type BaseLayerType = MapPicture;

export interface CRXMapProps {
  center?: [number, number];
  zoom?: number;
  /** An explicit camera move from a user action such as choosing a search result. */
  cameraTarget?: { center: [number, number]; zoom: number } | null;
  baseLayer?: BaseLayerType;
  interactive?: boolean;
  showLayerToggle?: boolean;
  showLocateMe?: boolean;
  /** Shows Follow me beside Locate me. Only screens that pause it for their own map tools opt in. */
  showFollowMe?: boolean;
  /** Pauses Follow me while another map task (drawing, measuring, pin placement) is active. */
  followMePaused?: boolean;
  printMode?: boolean;
  bounds?: [number, number, number, number] | null; // [minLng, minLat, maxLng, maxLat]
  boundsOptions?: { padding?: number; maxZoom?: number };
  className?: string;
  children?: ReactNode;
  onMapLoad?: (map: MapRef) => void;
  /** Whether the map can be used now: true after load or after a hung picture falls back to USDA. */
  onReadyChange?: (ready: boolean) => void;
  /** Fired after navigation settles so consumers can cheaply refresh viewport-dependent work. */
  onMapMoveEnd?: (center: [number, number]) => void;
  /** Fired when the map surface is clicked. Marker/layer handlers may stop propagation. */
  onMapClick?: (longitude: number, latitude: number) => void;
}

const DEFAULT_CENTER: [number, number] = [-89.0, 40.0];
const DEFAULT_ZOOM = 7;

function resolveBoundsOptions({ padding = 60, maxZoom = 16 }: NonNullable<CRXMapProps['boundsOptions']> = {}) {
  return { padding, maxZoom };
}

export default function CRXMap({
  center = DEFAULT_CENTER,
  zoom = DEFAULT_ZOOM,
  cameraTarget,
  baseLayer = 'satellite',
  interactive = true,
  showLayerToggle = false,
  showLocateMe = false,
  showFollowMe = false,
  followMePaused = false,
  bounds = null,
  boundsOptions,
  printMode = false,
  className = 'h-[500px] w-full',
  children,
  onMapLoad,
  onReadyChange,
  onMapMoveEnd,
  onMapClick,
}: CRXMapProps) {
  const [viewState, setViewState] = useState({
    longitude: center[0],
    latitude: center[1],
    zoom,
  });
  const { padding, maxZoom } = resolveBoundsOptions(boundsOptions);
  const mapPicture = useMapPicture({ token: MAPBOX_TOKEN, googleToken: import.meta.env.VITE_GOOGLE_MAP_TILES_KEY, baseLayer, printMode });
  const attachPictureMap = mapPicture.onMapLoad;
  const handlePictureError = mapPicture.onError;

  const mapRef = useRef<MapRef | null>(null);
  const setMapRef = useCallback((ref: MapRef | null) => {
    mapRef.current = ref;
    if (ref) attachPictureMap(ref.getMap());
  }, [attachPictureMap]);
  useEffect(() => {
    if (cameraTarget) mapRef.current?.getMap().jumpTo(cameraTarget, { crxSearchMove: true });
  }, [cameraTarget]);

  // Map load lifecycle: show a spinner until the first load, and a retryable error state if
  // the map never loads. Transient tile/network errors AFTER a successful load are ignored.
  const [mapStatus, setMapStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const loadedRef = useRef(false);
  useEffect(() => { onReadyChange?.(mapStatus === 'ready'); }, [mapStatus, onReadyChange]);

  const handleLoad = useCallback(
    (evt: MapLibreEvent) => {
      loadedRef.current = true;
      setMapStatus('ready');
      attachPictureMap(evt.target);
      if (mapRef.current) onMapLoad?.(mapRef.current);
      // If bounds were set before map loaded, apply now
      if (bounds) {
        evt.target.fitBounds(
          [[bounds[0], bounds[1]], [bounds[2], bounds[3]]],
          { padding, maxZoom }
        );
      }
    },
    [onMapLoad, bounds, padding, maxZoom, attachPictureMap]
  );

  const handleError = useCallback((evt?: { sourceId?: string; tile?: unknown; error?: { status?: number; statusCode?: number } }) => {
    if (evt) handlePictureError(evt);
    if (loadedRef.current) return;
    // Ignore transient tile/source-scoped errors before first load (a flaky rural connection can
    // drop a tile while the map is still coming up). Only a fatal style/auth load failure — which
    // is NOT source-scoped — should surface the retry overlay; a later successful 'load' clears it.
    if (evt && (evt.sourceId || evt.tile)) return;
    setMapStatus('error');
  }, [handlePictureError]);

  const handleRetry = useCallback(() => {
    loadedRef.current = false;
    setMapStatus('loading');
    setReloadKey((k) => k + 1); // remount the Map to retry the style/tile load
  }, []);

  // A hung Mapbox picture falls back to USDA; the spinner must not outlive that fallback.
  const { mapboxAvailable, displayedPicture, notice } = mapPicture;
  useEffect(() => {
    const fellBackToUsda = mapboxAvailable && displayedPicture === 'usda' && !!notice;
    const map = mapRef.current?.getMap();
    if (!fellBackToUsda || !map) return;
    // Only once the map itself has a loaded style; otherwise the spinner stays until the real load.
    // getStyle() is undefined until the style JSON loads; unlike isStyleLoaded() it ignores tiles, so a hung tile cannot pin the spinner.
    const clear = () => setMapStatus((status) => (status === 'loading' ? 'ready' : status));
    if (map.getStyle()) return clear();
    map.once('styledata', clear); // style arrives after the fallback: clear then, still without waiting on tiles
    return () => { map.off('styledata', clear); };
  }, [mapboxAvailable, displayedPicture, notice]);

  // Re-fit bounds when they change after initial load
  useEffect(() => {
    if (!bounds || !mapRef.current) return;
    mapRef.current.fitBounds(
      [[bounds[0], bounds[1]], [bounds[2], bounds[3]]],
      { padding, maxZoom }
    );
  }, [bounds, padding, maxZoom]);

  const handleLocate = useCallback((longitude: number, latitude: number) => {
    setViewState((prev) => ({ ...prev, longitude, latitude, zoom: 15 }));
  }, []);

  const handleMoveEnd = useCallback((evt: { viewState: { longitude: number; latitude: number } }) => {
    onMapMoveEnd?.([evt.viewState.longitude, evt.viewState.latitude]);
  }, [onMapMoveEnd]);

  return (
    <div className={`${className} relative rounded-lg overflow-hidden`}>
      <Map
        key={reloadKey}
        ref={setMapRef}
        {...viewState}
        onMove={(evt) => setViewState(evt.viewState)}
        onMoveEnd={handleMoveEnd}
        onClick={(evt) => onMapClick?.(evt.lngLat.lng, evt.lngLat.lat)}
        mapStyle={mapPicture.mapStyle}
        style={{ width: '100%', height: '100%' }}
        interactive={interactive}
        attributionControl={false}
        onLoad={handleLoad}
        onError={handleError as unknown as (e: unknown) => void}
      >
        <MapPictureAttribution picture={mapPicture.displayedPicture} googleCredit={mapPicture.googleCredit} />
        {interactive && <NavigationControl position="top-right" />}
        {showLocateMe && <LocateMe onLocate={handleLocate} showFollow={showFollowMe} paused={followMePaused} />}
        <MapPictureContext.Provider value={mapPicture.displayedPicture}>{children}</MapPictureContext.Provider>
      </Map>
      {showLayerToggle && !printMode && (
        <LayerToggle
          activeLayer={mapPicture.displayedPicture}
          mapboxAvailable={mapPicture.mapboxAvailable}
          googleAvailable={mapPicture.googleAvailable}
          onChange={mapPicture.selectPicture}
        />
      )}
      <MapPictureNotice message={mapPicture.notice} onRetry={mapPicture.retryGoogle} />
      {mapStatus === 'loading' && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-gray-100/80 pointer-events-none">
          <div className="flex items-center gap-2 text-sm text-secondary">
            <Loader2 className="w-5 h-5 animate-spin text-crx-green" />
            Loading map...
          </div>
        </div>
      )}
      {mapStatus === 'error' && (
        <button
          type="button"
          onClick={handleRetry}
          className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-gray-100 px-4 text-center"
        >
          <AlertTriangle className="w-6 h-6 text-amber-500" />
          <p className="text-sm font-medium text-gray-600">Map could not load</p>
          <span className="flex items-center gap-1.5 text-xs font-medium text-crx-green">
            <RefreshCw className="w-3.5 h-3.5" />
            Tap to retry
          </span>
        </button>
      )}
    </div>
  );
}
