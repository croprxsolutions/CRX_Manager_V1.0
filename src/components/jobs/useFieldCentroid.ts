import { useEffect, useState } from 'react';
import { assertRpcResult, supabase } from '../../lib/db';
import { parseCentroid } from '../../lib/weatherCapture';

/** The middle of a field, for a weather lookup. Null until this field's own place is known: the last field's is not this one's. */
export function useFieldCentroid(fieldId: string | null) {
  const [found, setFound] = useState<{ fieldId: string; at: { lat: number; lng: number } | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!fieldId) return;
    (async () => {
      let at: { lat: number; lng: number } | null = null;
      try {
        const { data, error } = await supabase.rpc('get_field_geojson', { p_field_id: fieldId });
        if (!error) {
          const rows = assertRpcResult<Array<{ centroid_geojson?: string | null }>>(data, 'get_field_geojson');
          at = parseCentroid(rows[0]?.centroid_geojson);
        }
      } catch {
        at = null;
      }
      if (!cancelled) setFound({ fieldId, at });
    })();
    return () => {
      cancelled = true;
    };
  }, [fieldId]);
  return found && found.fieldId === fieldId ? found.at : null;
}
