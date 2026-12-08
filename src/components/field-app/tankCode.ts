/**
 * A short code from the load's own id, shown on both the mixer tablet and the applicator phone so the crew can
 * mark a tank and pick the same one later (Mason 2026-12-07). It never changes and needs no stored number.
 */
export function tankCode(loadId: string): string {
  return `Tank ${loadId.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}
