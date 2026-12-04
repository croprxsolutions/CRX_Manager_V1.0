import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sanitizeError } from '../lib/errorSanitizer';

const readMigration = (file: string) => readFileSync(`supabase/migrations/${file}.sql`, 'utf8').replaceAll('\r', '');
const migration = readMigration('20270417095000_epa_change_clears_label_values');
const refusal = 'save the new EPA number first, then review a fresh draft from that label';

function body(sql: string, name: string): string {
  const definition = sql.match(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION (?:public\\.)?${name}\\(` +
    '[\\s\\S]*?\\bAS (\\$\\w*\\$)([\\s\\S]*?)\\1;'));
  expect(definition, name).not.toBeNull();
  return definition?.[2] ?? '';
}

describe('EPA changes clear the prior label values', () => {
  const trigger = 'clear_product_interval_not_applicable';
  const label = '_commit_label_draft_replay_impl_20261015';
  const setup = '_apply_product_setup_update';
  const proof = 'get_job_proof_data';
  const helper = '_job_product_label_at_spray';

  it.each([
    [trigger, '20270303130000_product_interval_not_applicable', trigger, '7158794eb32704271257d42cd61b28d6', 'f03469a5a247c034ba221a5e1bfcb818'],
    [label, '20260629210000_product_label_drafts', 'commit_label_draft', 'dee9e34de43295efc9b7aa1bf6a8d809', '04d204fa04c64b2d45c0385d0ed01e42'],
    [setup, '20261107080000_product_setup_workbook', 'apply_product_setup', '9c1385aa3c9ce2c40f48415195db79b5', '4319d1b69317e6891eb09975e98a573f'],
    [proof, '20270225193000_job_proof_kept_epa', proof, '4cd0d1e134bef72ed51db34577629c2a', '5f5312715ba37d961b5d516b1b4f3a5f'],
  ])('pins the exact predecessor and new body for %s', (name, originalFile, originalName, predecessor, current) => {
    const md5 = (source: string) => createHash('md5').update(source).digest('hex');
    expect(md5(body(readMigration(originalFile), originalName))).toBe(predecessor);
    const preflight = migration.split('DO $preflight$')[1].split('$preflight$;')[0];
    const postflight = migration.split('DO $postflight$')[1].split('$postflight$;')[0];
    expect(preflight).toContain(predecessor);
    expect(md5(body(migration, name))).toBe(current);
    expect(postflight).toContain(current);
    if (name === setup) {
      expect(readFileSync('scripts/smoke/smoke-product_setup_workbook.sql', 'utf8'))
        .toContain(`('public._apply_product_setup_update(jsonb,uuid,text)', '${current}')`);
    }
    if (name === trigger) {
      expect(readFileSync('scripts/smoke/smoke-product_setup_workbook.sql', 'utf8'))
        .toContain(`('public.clear_product_interval_not_applicable()', '${current}')`);
    }
  });

  it('keeps the enabled product trigger and owner-only grants and requires a transaction', () => {
    expect(migration.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(4);
    expect(migration).toContain('EPA_LABEL_VALUES_NOT_IN_TRANSACTION');
    expect(migration).toContain("p.proowner = 'postgres'::regrole AND p.prosecdef = v_expected.security_definer");
    expect(migration).toContain("p.proconfig = ARRAY['search_path=public, pg_temp']");
    expect(migration).toContain("p.proacl = ARRAY['postgres=X/postgres']::aclitem[]");
    expect(migration).toContain("t.tgfoid = 'public.clear_product_interval_not_applicable()'::regprocedure");
    expect(migration).toContain("t.tgenabled = 'O'");
    expect(migration).toContain(`FUNCTION public.${trigger}() RETURNS trigger\nLANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp`);
    expect(migration).not.toMatch(/CREATE TRIGGER|DROP TRIGGER|CREATE OR REPLACE FUNCTION public\.(?:commit_label_draft|apply_product_setup)\(/);
  });

  it('creates an insert-only product history readable by authenticated active profiles', () => {
    const table = migration.match(/CREATE TABLE public\.product_label_value_history \([\s\S]*?\);/)?.[0];
    expect(table).toContain('id uuid PRIMARY KEY DEFAULT gen_random_uuid()');
    expect(table).toContain('product_id uuid NOT NULL');
    expect(table).toContain('epa_registration text');
    expect(table).toContain('rei_hours integer');
    expect(table).toContain('phi_days integer');
    expect(table).toContain('rei_not_applicable boolean NOT NULL DEFAULT false');
    expect(table).toContain('phi_not_applicable boolean NOT NULL DEFAULT false');
    expect(table).toContain('signal_word text');
    expect(table).toContain('recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()');
    expect(table).not.toMatch(/REFERENCES|FOREIGN KEY/);
    expect(migration).toContain('ON public.product_label_value_history (product_id, recorded_at)');
    expect(migration).toContain('ALTER TABLE public.product_label_value_history ENABLE ROW LEVEL SECURITY;');
    expect(migration.match(/CREATE POLICY [^;]* ON public\.product_label_value_history[^;]*;/g))
      .toEqual(['CREATE POLICY product_label_value_history_select ON public.product_label_value_history\n  FOR SELECT TO authenticated USING ((SELECT public.is_active_profile()));']);
    expect(migration).toContain("WHERE c.oid = 'public.product_label_value_history'::regclass\n              AND a.grantee <> c.relowner LOOP");
    expect(migration).toContain("EXECUTE format('REVOKE ALL ON public.%I FROM %s', r.relname, r.who);");
    expect(migration.match(/GRANT [^;]* ON public\.product_label_value_history[^;]*;/g))
      .toEqual(['GRANT SELECT ON public.product_label_value_history TO authenticated;']);
    expect(migration).not.toMatch(/(?:INSERT INTO|UPDATE|DELETE FROM) (?:public\.)?job_\w+/i);
  });

  it('clears only unchanged label values on a normalized EPA change', () => {
    const source = body(migration, trigger);
    const change = source.slice(source.indexOf("IF TG_OP = 'UPDATE'"), source.indexOf('  IF NEW.rei_hours IS NOT NULL'));
    expect(change).toContain(`IF TG_OP = 'UPDATE' AND NULLIF(upper(regexp_replace(COALESCE(NEW.epa_registration, ''), '\\s', '', 'g')), '')
       IS DISTINCT FROM NULLIF(upper(regexp_replace(COALESCE(OLD.epa_registration, ''), '\\s', '', 'g')), '') THEN`);
    expect(change.endsWith('\n  END IF;\n')).toBe(true);
    for (const field of ['rei_hours', 'phi_days', 'signal_word']) {
      expect(change).toMatch(new RegExp(`IF NEW\\.${field} IS NOT DISTINCT FROM OLD\\.${field} THEN\\s+NEW\\.${field} := NULL;\\s+END IF;`));
    }
    for (const field of ['rei_not_applicable', 'phi_not_applicable']) {
      expect(change).toContain(`IF NEW.${field} IS NOT DISTINCT FROM OLD.${field} THEN NEW.${field} := false; END IF;`);
    }
    expect(source).toContain('IF NEW.rei_hours IS NOT NULL THEN NEW.rei_not_applicable := false; END IF;');
    expect(source).toContain('IF NEW.phi_days IS NOT NULL THEN NEW.phi_not_applicable := false; END IF;');
  });

  it('clears the maximum rate and unit together only when both are unchanged', () => {
    const source = body(migration, trigger);
    expect(source).toContain(`IF NEW.max_label_rate IS NOT DISTINCT FROM OLD.max_label_rate
       AND NEW.max_label_rate_unit IS NOT DISTINCT FROM OLD.max_label_rate_unit THEN
      NEW.max_label_rate := NULL;
      NEW.max_label_rate_unit := NULL;
    END IF;`);
    expect(source.match(/NEW\.max_label_rate(?:_unit)? := NULL;/g)).toHaveLength(2);
  });

  it('always captures the old label inside the real EPA change before clearing values', () => {
    const source = body(migration, trigger);
    expect(source).toContain(`IS DISTINCT FROM NULLIF(upper(regexp_replace(COALESCE(OLD.epa_registration, ''), '\\s', '', 'g')), '') THEN
    INSERT INTO public.product_label_value_history
      (product_id, epa_registration, rei_hours, phi_days, rei_not_applicable, phi_not_applicable, signal_word)
    VALUES (OLD.id, public._epa_norm(OLD.epa_registration), OLD.rei_hours, OLD.phi_days,
            OLD.rei_not_applicable, OLD.phi_not_applicable, OLD.signal_word);
    IF NEW.rei_hours`);
    expect(migration.match(/INSERT INTO public\.product_label_value_history/g)).toHaveLength(1);
  });

  it('checks EPA identity after choosing the first later row in a private, pinned lookup', () => {
    const source = body(migration, helper);
    const md5 = createHash('md5').update(source).digest('hex');
    expect(md5).toBe('1228df6486fd3154db479e619564d343');
    expect(migration.split('DO $postflight$')[1]).toContain(md5);
    expect(migration).toContain('LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp');
    expect(migration).toContain(`REVOKE ALL ON FUNCTION public.${helper}(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;`);
    expect(source).toContain(`WHERE history.product_id = k.product_id AND history.recorded_at > k.recorded_at
    ORDER BY history.recorded_at, history.id
    LIMIT 1
  ) h ON public._normalize_epa_registration(h.epa_registration)
         IS NOT DISTINCT FROM public._normalize_epa_registration(k.epa_registration)
  WHERE k.job_id = p_job_id AND k.product_id = p_product_id AND NOT k.not_recorded;`);
  });

  it('changes only the proof RPC products block and preserves its signature, role gate and grants', () => {
    const original = readMigration('20270225193000_job_proof_kept_epa');
    const outsideProducts = (source: string) => source.replace(/^ {2}-- ── Products applied[\s\S]*?(?=^ {2}-- ── Weather at application)/m, '');
    const source = body(migration, proof);
    expect(outsideProducts(source)).toBe(outsideProducts(body(original, proof)));
    const header = (sql: string) => sql.split(`CREATE OR REPLACE FUNCTION public.${proof}(`)[1].split('AS $$')[0];
    expect(header(migration)).toBe(header(original));
    const grants = (sql: string) => sql.match(/(?:GRANT|REVOKE) EXECUTE ON FUNCTION public\.get_job_proof_data[^;]+;/g);
    expect(grants(migration)).toEqual(grants(original));
    expect(grants(migration)).toHaveLength(2);
    expect(source).toContain(`LEFT JOIN LATERAL public.${helper}(jc.job_id, jc.product_id) h ON true`);
    for (const field of ['rei_hours', 'phi_days']) {
      expect(source).toContain(`COALESCE(jc.${field}, CASE WHEN h.history_id IS NOT NULL THEN h.${field} ELSE p.${field} END)`);
    }
    expect(source).toContain('CASE WHEN h.history_id IS NOT NULL THEN h.signal_word ELSE p.signal_word END');
  });

  it('identifies the existing trigger dependencies that block the report history copy', () => {
    const keptEpa = readMigration('20261204120000_job_lines_keep_epa_number');
    expect(keptEpa).toContain("WHERE j.status IN ('completed', 'invoiced')\n    OR EXISTS (SELECT 1 FROM public.job_applied_records r WHERE r.job_id = j.id)");
    const invoiceLock = readMigration('20270226150000_job_transfer_below_cost_whole_line');
    expect(invoiceLock).toContain('CREATE TRIGGER trg_job_chemicals_lock_when_invoiced BEFORE INSERT OR UPDATE OR DELETE ON public.job_chemicals');
    expect(body(invoiceLock, '_job_lines_lock_when_invoiced_20270207')).toContain("IF v_status = 'invoiced' THEN\n      RAISE EXCEPTION 'JOB_INVOICED_LOCKED:");
    const holds = readMigration('20260702174000_layer2_reserve_job_inventory');
    expect(holds).toContain('CREATE TRIGGER trg_sync_job_holds_upd\n  AFTER UPDATE ON public.job_chemicals');
    expect(body(holds, '_trg_sync_job_holds')).toContain('PERFORM _sync_job_holds(r.job_id, auth.uid());');
  });

  it('refuses a proposed EPA change with label values before apply-empty skips can replace either', () => {
    const source = body(migration, label);
    const emptyGuard = source.indexOf("IF NOT v_has_values THEN\n      RAISE EXCEPTION 'NO_VALUES_TO_APPLY:");
    const earlyGuard = `v_current_epa := public._normalize_epa_registration(v_product.epa_registration);
    v_proposes_epa_change := v_new_epa IS NOT NULL
      AND public._normalize_epa_registration(v_new_epa) IS DISTINCT FROM v_current_epa;
    IF v_proposes_epa_change AND (v_new_sw IS NOT NULL OR v_new_rei IS NOT NULL OR v_new_phi IS NOT NULL
                                 OR v_new_mlr IS NOT NULL OR v_new_mlru IS NOT NULL) THEN
      RAISE EXCEPTION '${refusal}';
    END IF;`;
    expect(source).toContain(earlyGuard);
    expect(emptyGuard).toBeGreaterThan(source.indexOf('FOR UPDATE'));
    expect(source.indexOf(earlyGuard)).toBeGreaterThan(emptyGuard);
    expect(source.indexOf(earlyGuard)).toBeLessThan(source.indexOf('-- No-overwrite guard'));
  });

  it('checks the private label identity and permits a first EPA alone when the proposed number is applied', () => {
    const source = body(migration, label);
    expect(source).toContain(`SELECT COALESCE(public._normalize_epa_registration(t.epa_registration),
                    public._normalize_epa_registration(t.product_epa_registration))
      INTO v_label_epa
      FROM public.label_draft_targets t WHERE t.draft_id = v_draft.id;
    IF NOT FOUND THEN
      v_label_epa := public._normalize_epa_registration(v_draft.epa_registration);
    END IF;`);
    expect(source).toContain(`v_changes_epa := v_proposes_epa_change AND 'epa_registration' = ANY(v_applied);
    IF (v_label_epa IS NULL AND NOT (v_current_epa IS NULL AND v_changes_epa))
       OR (v_label_epa IS NOT NULL AND v_label_epa IS DISTINCT FROM v_current_epa
           AND NOT (v_changes_epa AND public._normalize_epa_registration(v_new_epa) IS NOT DISTINCT FROM v_label_epa)) THEN`);
    const identityGuard = source.indexOf('IF (v_label_epa IS NULL');
    const guard = source.indexOf(`RAISE EXCEPTION '${refusal}'`, identityGuard);
    expect(identityGuard).toBeGreaterThan(source.indexOf('-- No-overwrite guard'));
    expect(guard).toBeGreaterThan(identityGuard);
    expect(guard).toBeLessThan(source.indexOf('UPDATE products'));
    expect(guard).toBeLessThan(source.indexOf('UPDATE product_label_drafts'));
    expect(guard).toBeLessThan(source.indexOf('INSERT INTO idempotency_keys'));
  });

  it('reports unsafe workbook rows as an all-or-nothing save before changing products', () => {
    const source = body(migration, setup);
    expect(source).toContain("OR EXISTS (SELECT 1 FROM jsonb_object_keys(r->'changes') k\n                               WHERE k <> ALL(c_fields))");
    expect(source.match(/PRODUCT_SETUP_ROW_SHAPE_INVALID/g)).toHaveLength(1);
    expect(source).not.toMatch(/(?:rei|phi)_not_applicable/);
    expect(source).toContain(`v_changes_epa := v_changes ? 'epa_registration'
      AND public._normalize_epa_registration(v_changes->>'epa_registration')
          IS DISTINCT FROM public._normalize_epa_registration(v_product.epa_registration);`);
    const conflict = `ELSIF v_changes_epa AND EXISTS (
      SELECT 1 FROM jsonb_each_text(v_changes) c
      WHERE c.key IN ('rei_hours', 'phi_days', 'max_label_rate', 'max_label_rate_unit', 'signal_word')
        AND c.value IS NOT NULL
    ) THEN
      v_epa_label_conflicts := v_epa_label_conflicts || v_product.product_name;
    ELSIF EXISTS (SELECT 1 FROM jsonb_each(v_changes) c`;
    expect(source).toContain("ELSIF NOT v_changes_epa AND (v_changes ? 'max_label_rate' OR v_changes ? 'max_label_rate_unit')");
    expect(source.indexOf(conflict)).toBeGreaterThan(source.indexOf('ORDER BY p.id FOR UPDATE'));
    const guard = source.indexOf(`RAISE EXCEPTION 'PRODUCT_SETUP_ROW_REFUSED: %: ${refusal}'`);
    expect(guard).toBeGreaterThan(source.indexOf(conflict));
    expect(guard).toBeLessThan(source.indexOf('IF cardinality(v_invalid) > 0 THEN'));
    expect(guard).toBeLessThan(source.indexOf('UPDATE public.products p'));
    expect(guard).toBeLessThan(source.indexOf('PERFORM public.save_idempotency'));
    expect(sanitizeError({ message: `PRODUCT_SETUP_ROW_REFUSED: Example Product: ${refusal}` }))
      .toBe(`Nothing was saved. Example Product: ${refusal}`);
  });
});
