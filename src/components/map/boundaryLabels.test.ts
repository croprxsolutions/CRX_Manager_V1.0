import { describe, expect, it } from 'vitest';
import { createBoundaryLabels } from './boundaryLabels';

type LabelInput = Parameters<typeof createBoundaryLabels>[0];

function collection(coordinates: number[][][]): LabelInput {
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { id: 'field-1', label: 'North\n10 ac' },
      geometry: { type: 'Polygon', coordinates },
    }],
  } as unknown as LabelInput;
}

describe('createBoundaryLabels', () => {
  it('places a U-shaped field label inside an arm', () => {
    const [label] = createBoundaryLabels(collection([[[0, 0], [4, 0], [4, 4], [3, 4], [3, 1], [1, 1], [1, 4], [0, 4], [0, 0]]]));
    expect(label.latitude).toBeGreaterThan(1);
    expect(label.longitude < 1 || label.longitude > 3).toBe(true);
  });

  it('places a label inside a normal outline', () => {
    const [label] = createBoundaryLabels(collection([[[0, 0], [0.02, 0], [0.02, 0.02], [0, 0.02], [0, 0]]]));
    expect(label.longitude).toBeCloseTo(0.01, 6);
    expect(label.latitude).toBeCloseTo(0.01, 6);
  });

  it('places a label strictly inside the field when its centroid is on a horizontal hole edge', () => {
    const [label] = createBoundaryLabels(collection([
      [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
      [[3, 2], [7, 2], [7, 4], [3, 4], [3, 2]],
    ]));
    // The vertex centroid is (5, 4), on the upper hole edge.
    expect(label.latitude).toBeGreaterThan(0);
    expect(label.latitude).toBeLessThan(10);
    expect(label.longitude).toBeGreaterThan(0);
    expect(label.longitude).toBeLessThan(10);
    expect(label.latitude < 2 || label.latitude > 4 || label.longitude < 3 || label.longitude > 7).toBe(true);
  });

  it('does not place a label on the tip of a hole', () => {
    const [label] = createBoundaryLabels(collection([
      [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
      [[4, 2], [6, 2], [5, 4], [4, 2]],
    ]));
    // The vertex centroid is (5, 4), the hole's top corner.
    expect([label.longitude, label.latitude]).not.toEqual([5, 4]);
    expect(label.latitude).toBeGreaterThan(0);
    expect(label.latitude).toBeLessThan(10);
    // Not inside the hole and not on any of its edges (the hole is 2 wide at y = 2, narrowing to its tip at y = 4).
    const inOrOnHole = label.latitude >= 2 && label.latitude <= 4 && Math.abs(label.longitude - 5) <= (4 - label.latitude) / 2;
    expect(inOrOnHole).toBe(false);
  });

  it('skips an outline with no usable corners instead of producing a bad map position', () => {
    expect(createBoundaryLabels(collection([]))).toEqual([]);
    expect(createBoundaryLabels(collection([[]]))).toEqual([]);
  });
});
