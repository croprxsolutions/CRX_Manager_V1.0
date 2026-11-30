import { useEffect, useMemo, useState } from 'react';
import { Layer, Source, useMap } from 'react-map-gl/maplibre';
import type { FeatureCollection } from 'geojson';
import { Ruler } from 'lucide-react';
import { formatDistance, groundDistanceFeet, type LngLat } from './mapMeasure';


interface MeasureToolProps {
  /** Another map tool (drawing, pin placement, USDA adopt) is active. */
  disabled: boolean;
  onActiveChange: (active: boolean) => void;
}

/** Two-tap ground distance. Kept in component memory only; nothing is saved. */
export default function MeasureTool({ disabled, onActiveChange }: MeasureToolProps) {
  const { current: mapRef } = useMap();
  const [active, setActive] = useState(false);
  const [points, setPoints] = useState<LngLat[]>([]);

  const setMeasuring = (next: boolean) => {
    setActive(next);
    setPoints([]);
    onActiveChange(next);
  };

  // Another tool took over: end the measurement (and clear it).
  useEffect(() => {
    if (disabled && active) {
      setActive(false);
      setPoints([]);
      onActiveChange(false);
    }
  }, [disabled, active, onActiveChange]);

  // Report "not measuring" if the screen closes mid-measurement.
  useEffect(() => () => { if (active) onActiveChange(false); }, [active, onActiveChange]);

  useEffect(() => {
    const map = mapRef?.getMap();
    if (!map || !active) return;
    const onClick = (event: { lngLat: { lng: number; lat: number } }) => {
      const point: LngLat = [event.lngLat.lng, event.lngLat.lat];
      setPoints((prev) => (prev.length === 1 ? [prev[0], point] : [point]));
    };
    map.on('click', onClick);
    return () => { map.off('click', onClick); };
  }, [mapRef, active]);

  const data = useMemo<FeatureCollection>(() => ({
    type: 'FeatureCollection',
    features: [
      ...points.map((coordinates) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates } })),
      ...(points.length === 2
        ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: points } }]
        : []),
    ],
  }), [points]);

  const message = points.length === 0
    ? 'Tap two points to measure'
    : points.length === 1
      ? 'Tap the second point'
      : `Distance: ${formatDistance(groundDistanceFeet(points[0], points[1]))}`;

  return (
    <>
      <div className="crx-map-measure-control absolute top-36 right-4 z-10 max-[480px]:top-[146px] max-[480px]:right-auto max-[480px]:left-2.5">
        <button
          type="button"
          onClick={() => setMeasuring(!active)}
          disabled={disabled && !active}
          aria-pressed={active}
          aria-label="Measure distance"
          title={disabled ? 'Finish the current map task to measure' : 'Measure a distance in feet'}
          className={`rounded-lg p-2.5 shadow-md transition-colors disabled:opacity-50 ${active ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
        >
          <Ruler className="w-5 h-5" />
        </button>
      </div>
      {active && (
        <>
          <Source id="crx-measure" type="geojson" data={data}>
            <Layer id="crx-measure-line" type="line" filter={['==', '$type', 'LineString']}
              layout={{ 'line-cap': 'round' }} paint={{ 'line-color': '#2563eb', 'line-width': 3, 'line-dasharray': [2, 1.5] }} />
            <Layer id="crx-measure-points" type="circle" filter={['==', '$type', 'Point']}
              paint={{ 'circle-radius': 6, 'circle-color': '#2563eb', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }} />
          </Source>
          <div className="absolute top-36 left-4 right-16 z-20 flex justify-end max-[480px]:top-[146px] max-[480px]:left-[58px] max-[480px]:right-2.5 max-[480px]:justify-start pointer-events-none">
            <div role="status" className="pointer-events-auto inline-flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-nav-dark shadow-md">
              {message}
              <button type="button" onClick={() => setMeasuring(false)} className="text-xs font-medium text-crx-green hover:underline">
                Done measuring
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
