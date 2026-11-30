import { describe, expect, it } from 'vitest';
import { undoLastCorner, type DrawPolygonUndoState } from './drawUndo';

const FLOAT = [9, 9];
const corner = (n: number) => [n, n * 10];

function drawing(committed: number, floating: number[] = FLOAT): DrawPolygonUndoState {
  return {
    polygon: { coordinates: [[...Array.from({ length: committed }, (_, i) => corner(i)), floating]] },
    currentVertexPosition: committed,
  };
}

describe('undoLastCorner', () => {
  it('does nothing with 0 committed corners', () => {
    const state = drawing(0);
    expect(undoLastCorner(state)).toBe(false);
    expect(state.polygon.coordinates[0]).toEqual([FLOAT]);
    expect(state.currentVertexPosition).toBe(0);
  });

  it('removes the only corner and leaves the floating vertex alone', () => {
    const state = drawing(1);
    expect(undoLastCorner(state)).toBe(true);
    expect(state.currentVertexPosition).toBe(0);
    expect(state.polygon.coordinates[0]).toEqual([FLOAT]);
  });

  it.each([2, 3])('removes only the last of %i corners and parks the floating vertex on the new last corner', (committed) => {
    const state = drawing(committed);
    expect(undoLastCorner(state)).toBe(true);
    expect(state.currentVertexPosition).toBe(committed - 1);
    expect(state.polygon.coordinates[0]).toEqual([
      ...Array.from({ length: committed - 1 }, (_, i) => corner(i)),
      corner(committed - 2),
    ]);
  });

  it('on touch (floating vertex on the last corner) the undone corner leaves the outline too', () => {
    const state = drawing(4, corner(3));
    expect(undoLastCorner(state)).toBe(true);
    expect(state.polygon.coordinates[0]).toEqual([corner(0), corner(1), corner(2), corner(2)]);
    expect(state.polygon.coordinates[0]).not.toContainEqual(corner(3));
  });

  it('keeps the ring when the floating vertex sits exactly on the first corner', () => {
    const state = drawing(3, corner(0));
    expect(undoLastCorner(state)).toBe(true);
    expect(state.polygon.coordinates[0]).toEqual([corner(0), corner(1), corner(1)]);
    expect(state.currentVertexPosition).toBe(2);
  });

  it('can undo back to an empty sketch one corner at a time', () => {
    const state = drawing(3);
    while (undoLastCorner(state));
    expect(state.polygon.coordinates[0]).toEqual([corner(0)]);
    expect(state.currentVertexPosition).toBe(0);
  });
});
