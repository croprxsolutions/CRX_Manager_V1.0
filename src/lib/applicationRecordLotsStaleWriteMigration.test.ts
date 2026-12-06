import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('supabase/migrations/20270417025000_reject_stale_application_record_lots.sql', 'utf8')
  .replaceAll('\r\n', '\n');
const wrapper = sql.split('$function$')[1];

describe('application record lot save migration', () => {
  it('locks the record, checks for replay, and then compares the loaded lots before writing', () => {
    expect(wrapper).toMatch(/FROM public\.application_records\s+WHERE id = p_application_record_id FOR UPDATE;[\s\S]*'p_expected_lots', p_expected_lots[\s\S]*check_idempotency_intent\(p_idempotency_key, 'set_application_record_lots'[\s\S]*RETURN v_replay->'result';[\s\S]*FROM public\.application_record_lots[\s\S]*FOR UPDATE[\s\S]*IF p_expected_lots IS DISTINCT FROM v_current_lots[\s\S]*RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';[\s\S]*v_result := public\._set_application_record_lots_replay_impl_20261015/);
    expect(wrapper).toContain("COALESCE(jsonb_object_agg(lot.id, lot.source_receiving_record_id), '{}'::jsonb)");
    expect(wrapper).toContain("_bind_replay_receipt_20261015(p_idempotency_key, 'set_application_record_lots', v_fingerprint)");
  });

  it('pins the definition and retires the unversioned caller with restricted grants', () => {
    expect(sql).toContain('DO $preflight$');
    expect(sql).toContain('DO $postflight$');
    expect(sql).toContain(createHash('md5').update(wrapper).digest('hex'));
    expect(sql).toContain('DROP FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, text);');
    expect(sql).toMatch(/p_expected_lots jsonb,\s+p_idempotency_key text DEFAULT NULL[\s\S]*SECURITY DEFINER\s+SET search_path = public, pg_temp/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\._set_application_record_lots_replay_impl_20261015\(uuid, jsonb, uuid, text\)\s+FROM PUBLIC, anon, authenticated, service_role;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.set_application_record_lots\(uuid, jsonb, uuid, jsonb, text\)\s+TO authenticated, service_role;/);
  });
});
