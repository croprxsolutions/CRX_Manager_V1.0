/** The part of Mapbox Draw's draw_polygon mode state that undo touches. */
export interface DrawPolygonUndoState {
  polygon: { coordinates: number[][][] };
  currentVertexPosition: number;
}

/**
 * Removes the last committed corner of the polygon being drawn. Mapbox Draw keeps committed
 * corners at ring[0..pos-1] and the floating mouse-follow vertex at ring[pos]. On a touch screen
 * there is no hover, so the floating vertex still sits on the corner being undone: it moves onto
 * the new last corner (a mouse overwrites it on the next move anyway). Other parts are never
 * touched. Splices the ring directly because
 * Polygon.removeCoordinate drops the whole ring once it has fewer than 3 points.
 * Returns false when there is no committed corner to undo.
 */
export function undoLastCorner(state: DrawPolygonUndoState): boolean {
  const ring = state.polygon.coordinates[0];
  const pos = state.currentVertexPosition;
  if (!ring || pos <= 0 || pos > ring.length) return false;
  ring.splice(pos - 1, 1);
  if (pos - 1 > 0 && pos - 1 < ring.length) ring[pos - 1] = [...ring[pos - 2]];
  state.currentVertexPosition = pos - 1;
  return true;
}
