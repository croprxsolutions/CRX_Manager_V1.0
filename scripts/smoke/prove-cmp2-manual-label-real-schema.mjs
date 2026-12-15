// This comparison proof creates an invented catalog, so it runs only in disposable PostgreSQL.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyAsOneMessage, buildContainer, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

try {
  const candidate = '20270429120300_cmp2_manual_label.sql';
  buildContainer({ stopBefore: candidate });
  applyAsOneMessage(fileURLToPath(new URL('../../supabase/migrations/' + candidate, import.meta.url)));
  seedUsers();
  const chain = readFileSync(new URL('./smoke-cmp2-manual-label.sql', import.meta.url), 'utf8');
  const result = psql(chain, { allowFailure: true });
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\s*$/m);
  // Reuse the four saved reviews to test the previous editor after rollback.
  const seed = chain.split('  -- A cached client')[0];
  const reverse = readFileSync(new URL('./cmp2-manual-label-reverse.sql', import.meta.url), 'utf8');
  psql(`BEGIN;
${seed}
  RESET ROLE; END; END; $smoke$;
${reverse}

DO $recovery$
DECLARE actor uuid; val jsonb;
BEGIN
  IF has_function_privilege('authenticated','public.list_cmp_label_options()','EXECUTE') OR (SELECT count(*) FROM public.cmp_label_events)<>4 THEN RAISE EXCEPTION 'lost audit or retained access'; END IF;
  SELECT id INTO STRICT actor FROM public.profiles WHERE role='admin' AND is_active ORDER BY id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  SELECT j->'impact' INTO STRICT val FROM jsonb_array_elements(public.list_cmp_reference_generics()->'generic_parents') j
    WHERE j->>'parent_id'='7c7a0000-0000-4000-8000-000000000104';
  PERFORM public.set_cmp_generic_parent('7c7a0000-0000-4000-8000-000000000104',false,val,2,gen_random_uuid()::text);
END;
$recovery$;
ROLLBACK;`);
  console.log('CMP2_MANUAL_LABEL_PROOF_PASS');
} finally {
  removeContainer();
}
