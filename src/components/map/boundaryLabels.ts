import centroid from '@turf/centroid';
import type { Polygon as GeoJSONPolygon } from 'geojson';

export interface BoundaryLabel {
  key: string;
  text: string;
  longitude: number;
  latitude: number;
}

/** The parts of a field-boundary FeatureCollection that labels need. */
export interface BoundaryLabelInput {
  features: Array<{
    properties: { id: string; label: string };
    geometry: { type: string; coordinates?: unknown };
  }>;
}

function interiorPoint(rings: GeoJSONPolygon['coordinates'], point: number[]): number[] | null {
  if (!Array.isArray(rings) || !rings.length || rings.some((ring) => !Array.isArray(ring) || ring.length < 4 || ring.some((p) => !Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])))) return null;
  const ys = [...new Set(rings.flatMap((ring) => ring.map((p) => p[1])))].sort((a, b) => a - b);
  for (const y of [point[1], ...ys.slice(1).map((value, i) => (value + ys[i]) / 2)]) {
    const xs: number[] = [];
    // Spans of this scanline that lie on a ring: horizontal edges and single vertices.
    const onRing: Array<[number, number]> = [];
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j], b = ring[i];
        if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
        if (a[1] === y) onRing.push(b[1] === y ? [Math.min(a[0], b[0]), Math.max(a[0], b[0])] : [a[0], a[0]]);
      }
    }
    xs.sort((a, b) => a - b);
    let best: number[] | null = null;
    let width = 0;
    const onBoundary = (x: number) => onRing.some(([left, right]) => x >= left && x <= right);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (y === point[1] && point[0] > xs[i] && point[0] < xs[i + 1] && !onBoundary(point[0])) return point;
      const midpoint = (xs[i] + xs[i + 1]) / 2;
      if (xs[i + 1] - xs[i] > width && !onBoundary(midpoint)) {
        width = xs[i + 1] - xs[i];
        best = [midpoint, y];
      }
    }
    if (best) return best;
  }
  return null;
}

export function createBoundaryLabels(geojson: BoundaryLabelInput): BoundaryLabel[] {
  return geojson.features.flatMap((feature) => {
    const geometry = feature.geometry;
    const polygons: GeoJSONPolygon['coordinates'][] = geometry.type === 'Polygon'
      ? [geometry.coordinates as GeoJSONPolygon['coordinates']]
      : geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates) ? geometry.coordinates as GeoJSONPolygon['coordinates'][] : [];
    return polygons.flatMap((coordinates: GeoJSONPolygon['coordinates'], index: number) => {
      // A stored outline with no usable corners gets no label instead of crashing the whole map.
      let point: number[];
      try {
        point = centroid({
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates },
        }).geometry.coordinates;
      } catch {
        return [];
      }
      if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return [];
      point = interiorPoint(coordinates, point) ?? [];
      if (!point.length) return [];
      return [{
        key: `${feature.properties.id}:${index}`,
        text: feature.properties.label,
        longitude: point[0],
        latitude: point[1],
      }];
    });
  });
}
