import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrations = 'supabase/migrations';
const name = readdirSync(migrations).find(file => file.endsWith('_require_followup_scheduling_page.sql'));
if (!name) throw new Error('Follow-up scheduling page-access migration is missing');
const migration = readFileSync(join(migrations, name), 'utf8').replaceAll('\r\n', '\n');

describe('follow-up delivery scheduling page-access migration', () => {
  it('allows active reps only when Deliveries or Remainders is enabled, before checking replays', () => {
    const gate = migration.indexOf('IF NOT EXISTS (');
    const replay = migration.indexOf("public.check_idempotency_intent(p_idempotency_key, 'create_followup_delivery'");

    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(replay);
    expect(migration).toContain("role = 'admin'");
    expect(migration).toContain("role = 'sales_rep'");
    expect(migration).toMatch(/NOT COALESCE\('deliveries' = ANY\(denied_pages\), false\)\s+OR NOT COALESCE\('delivery-remainders' = ANY\(denied_pages\), false\)/);
    expect(migration).toContain('id = v_actor');
    expect(migration).toContain('is_active = true');
  });

  it('keeps the existing wrapper signature, security metadata, grants and idempotent delegate', () => {
    expect(migration).toContain('CREATE OR REPLACE FUNCTION public.create_followup_delivery(');
    expect(migration).toContain('p_original_delivery_id uuid');
    expect(migration).toContain('p_scheduled_date date DEFAULT NULL::date');
    expect(migration).toContain('p_performed_by uuid DEFAULT NULL::uuid');
    expect(migration).toContain('p_idempotency_key text DEFAULT NULL::text');
    expect(migration).toContain('SET search_path = public, pg_temp');
    expect(migration).toContain('v_result := public._create_followup_delivery_replay_impl_20261015(');
    expect(migration).toContain('public._bind_replay_receipt_20261015(');
    expect(migration).toContain('TO authenticated, service_role');
    expect(migration).not.toContain('pg_get_functiondef');
  });
});
