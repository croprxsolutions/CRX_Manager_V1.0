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

  it.each([
    [trigger, '20270303130000_product_interval_not_applicable', trigger, '7158794eb32704271257d42cd61b28d6', 'b9c3333b9c3e36fe8120d92b09b86b57'],
    [label, '20260629210000_product_label_drafts', 'commit_label_draft', 'dee9e34de43295efc9b7aa1bf6a8d809', 'eb1b2a63a506c1c1e997ee0b6b92b69a'],
    [setup, '20261107080000_product_setup_workbook', 'apply_product_setup', '9c1385aa3c9ce2c40f48415195db79b5', '3eb95d71e697cf62040c2dd6bfbab1a6'],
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
  });

  it('keeps the enabled product trigger and owner-only grants and requires a transaction', () => {
    expect(migration.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(3);
    expect(migration).toContain('EPA_LABEL_VALUES_NOT_IN_TRANSACTION');
    expect(migration).toContain("p.proowner = 'postgres'::regrole AND p.prosecdef = v_expected.security_definer");
    expect(migration).toContain("p.proconfig = ARRAY['search_path=public, pg_temp']");
    expect(migration).toContain("p.proacl = ARRAY['postgres=X/postgres']::aclitem[]");
    expect(migration).toContain("t.tgfoid = 'public.clear_product_interval_not_applicable()'::regprocedure");
    expect(migration).toContain("t.tgenabled = 'O'");
    expect(migration).not.toMatch(/CREATE TRIGGER|DROP TRIGGER|CREATE OR REPLACE FUNCTION public\.(?:commit_label_draft|apply_product_setup)\(/);
  });

  it('clears every prior label value on a normalized EPA change and keeps a different signal word', () => {
    const source = body(migration, trigger);
    const change = source.slice(source.indexOf("IF TG_OP = 'UPDATE'"), source.indexOf('  IF NEW.rei_hours IS NOT NULL'));
    expect(change).toContain(`IF TG_OP = 'UPDATE' AND NULLIF(upper(regexp_replace(COALESCE(NEW.epa_registration, ''), '\\s', '', 'g')), '')
       IS DISTINCT FROM NULLIF(upper(regexp_replace(COALESCE(OLD.epa_registration, ''), '\\s', '', 'g')), '') THEN`);
    expect(change.endsWith('\n  END IF;\n')).toBe(true);
    for (const field of ['rei_hours', 'phi_days', 'max_label_rate', 'max_label_rate_unit']) {
      expect(change).toContain(`NEW.${field} := NULL;`);
    }
    for (const field of ['rei_not_applicable', 'phi_not_applicable']) {
      expect(change).toContain(`NEW.${field} := false;`);
    }
    expect(change).toMatch(/IF NEW\.signal_word IS NOT DISTINCT FROM OLD\.signal_word THEN\s+NEW\.signal_word := NULL;/);
  });

  it('checks the private draft identity and refuses label values even when skipped', () => {
    const source = body(migration, label);
    expect(source).toContain(`SELECT COALESCE(public._normalize_epa_registration(t.epa_registration),
                    public._normalize_epa_registration(t.product_epa_registration))
      INTO v_label_epa
      FROM public.label_draft_targets t WHERE t.draft_id = v_draft.id;
    IF NOT FOUND THEN
      v_label_epa := public._normalize_epa_registration(v_draft.epa_registration);
    END IF;`);
    expect(source).toContain(`v_changes_epa := 'epa_registration' = ANY(v_applied)
      AND (public._normalize_epa_registration(v_new_epa) IS DISTINCT FROM v_current_epa);`);
    expect(source).toContain(`IF v_label_epa IS NULL
       OR (v_label_epa IS DISTINCT FROM v_current_epa
           AND NOT (v_changes_epa AND public._normalize_epa_registration(v_new_epa) IS NOT DISTINCT FROM v_label_epa))
       OR (v_changes_epa AND (v_applied || v_skipped) && ARRAY['signal_word', 'rei_hours', 'phi_days',
                                                             'max_label_rate', 'max_label_rate_unit']) THEN`);
    const emptyGuard = source.indexOf("IF NOT v_has_values THEN\n      RAISE EXCEPTION 'NO_VALUES_TO_APPLY:");
    const identityGuard = source.indexOf('IF v_label_epa IS NULL');
    const guard = source.indexOf(`RAISE EXCEPTION '${refusal}'`);
    expect(emptyGuard).toBeGreaterThan(source.indexOf('FOR UPDATE'));
    expect(identityGuard).toBeGreaterThan(emptyGuard);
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
    const conflict = `ELSIF v_changes ? 'epa_registration'
          AND public._normalize_epa_registration(v_changes->>'epa_registration')
              IS DISTINCT FROM public._normalize_epa_registration(v_product.epa_registration)
          AND v_changes ?| ARRAY['rei_hours', 'phi_days', 'max_label_rate', 'max_label_rate_unit', 'signal_word'] THEN
      v_epa_label_conflicts := v_epa_label_conflicts || v_product.product_name;
    ELSIF EXISTS (SELECT 1 FROM jsonb_each(v_changes) c`;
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
