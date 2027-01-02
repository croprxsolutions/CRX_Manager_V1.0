#!/usr/bin/env node
/**
 * Full-chain local SQL proof for docs/plans/2026-12-21-cmp2-current-evidence-CONTRACT.md. Uses only an isolated,
 * network-disabled PostgreSQL container and invented rows. Each case runs on the old bodies first, so the proof
 * shows the behavior it changes, then on the candidate. The reverse script runs between the two.
 *
 *   node scripts/smoke/prove-cmp2-current-epa-evidence-real-schema.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const CANDIDATE = '20270429210200_cmp2_current_epa_evidence.sql';
// Never attach to a container someone else named.
process.env.UNDO_PATHS_CONTAINER = `crx-cmp2-evidence-${process.pid}-${Date.now().toString(36)}`;
const { ROOT, USERS, applyAsOneMessage, asUser, attempt, buildContainer, id, psql, refuse, removeContainer, scalar, seedUsers, signIn } =
  await import('./undo-paths/harness.mjs');
const smoke = name => readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n');
const MIGRATION = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);

const { admin: ADMIN, rep: REP } = USERS;
const P = { brand: id('101'), copy: id('102'), gly: id('104'), smet: id('105'), meso: id('106'), other: id('107'), single: id('110'), singleGeneric: id('111') };
const S = { brand: id('301'), brand2: id('302'), copy: id('311'), gly: id('331'), smet: id('341'), meso: id('351'), single: id('391') };
const A = { gly: id('1'), smet: id('2'), meso: id('3') };
const REG = { brand: '90000-1001', copy: '90000-1002', gly: '90000-1004' };
const j = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

function ok(uid, body, label, options) {
  const result = attempt(uid, body, options);
  assert.ok(result.startsWith('ok|'), `${label}: ${result}`);
  return result.slice(3);
}
let key = 0;
const registry = (reg, changes) => asUser(`PERFORM public.set_epa_registration('${reg}',
  (SELECT registration_version FROM public.epa_registrations WHERE epa_registration = '${reg}'),
  ${j(changes)}, 'Invented registry edit', NULL, 'evidence-${key += 1}');`);
/** One successful EPA answer asked for by an unrelated family: minutes are after the fixture's own lookups. */
const answer = (reg, label, asked = 1, recorded = asked + 1, status = label.is_cancelled ? 'Inactive' : 'Active') => `
  INSERT INTO public.epa_lookups (parent_id, epa_registration, link_kind, link_id, registration_version, chemistry_version,
    status, requested_by, requested_at, recorded_at)
  VALUES ('${P.other}', '${reg}', 'parent', '${P.other}', 1, 1, 'recorded', '${ADMIN}',
    now() + interval '${asked} min', now() + interval '${recorded} min') RETURNING id INTO u;
  INSERT INTO public.epa_chemistry_proposals (lookup_id, parent_id, epa_registration, link_kind, link_id,
    registration_version, chemistry_version, status, epa_input, items, epa_summary, decided_by, decided_at, created_by)
  VALUES (u, '${P.other}', '${reg}', 'parent', '${P.other}', 1, 1, 'committed',
    jsonb_build_object('ingredients', '[]'::jsonb, 'label', ${j({ is_cancelled: false, ...label })}), '[]', ${j({ productStatus: status })}, '${ADMIN}', now(), '${ADMIN}');`;
const failure = (reg, reason, asked) => `
  INSERT INTO public.epa_lookups (parent_id, epa_registration, link_kind, link_id, registration_version, chemistry_version,
    status, requested_by, requested_at, recorded_at)
  VALUES ('${P.other}', '${reg}', 'parent', '${P.other}', 1, 1, 'recorded', '${ADMIN}',
    now() + interval '${asked} min', now() + interval '${asked + 1} min') RETURNING id INTO u;
  INSERT INTO public.epa_lookup_failures (lookup_id, parent_id, epa_registration, link_kind, link_id, registration_version, reason, created_by)
  VALUES (u, '${P.other}', '${reg}', 'parent', '${P.other}', 1, '${reason}', '${ADMIN}');`;
const READERS = ['get_brand_vs_generic', 'get_brand_vs_generic_v2'];
/** Both readers, both roles, after one rolled-back setup. */
function read(setup, label) {
  const out = {};
  for (const [who, uid] of [['admin', ADMIN], ['rep', REP]]) {
    out[who] = JSON.parse(ok(ADMIN, `${setup} ${signIn(uid)}
      ${asUser(READERS.map((name, i) => `r${i ? 2 : ''} := public.${name}(ARRAY['${P.brand}','${P.single}']::uuid[], NULL, 1, '[]', '[]');`).join(' '))}
      v := jsonb_build_array(r, r2)::text;`, `${label} (${who})`))
      .map(result => ({ main: result.rows.find(row => row.product_id === S.brand), other: result.rows.find(row => row.product_id === S.single) }));
  }
  return out;
}
const money = side => side && [side.price_per_acre, side.cost_per_acre ?? null, side.price_reason ?? null];
const each = (state, check) => Object.entries(state).forEach(([who, readers]) => readers.forEach((rows, i) => check(rows, who, READERS[i])));
const shown = side => side?.price_per_acre != null;
function expectShown(state, expected, label) {
  each(state, ({ main }, who, reader) => {
    assert.deepEqual({ brand: shown(main.brand), copy: shown(main.copy), build: shown(main.build) }, expected, `${label}: ${who} ${reader} ${JSON.stringify(main)}`);
    if (who === 'rep') assert.doesNotMatch(JSON.stringify(main), /"(cost_per_acre|profit_per_acre|margin|price_date|cost_reason)"/, label);
  });
}
const ALL = { brand: true, copy: true, build: true };
const LATER = { label_accepted_on: '2026-06-01', label_url: 'https://www3.epa.gov/invented-2.pdf' };
const CANCEL = { registration_status: 'cancelled', cancelled_on: '2026-12-01' };

const cancelledCases = [
  ['copy, registry', registry(REG.copy, CANCEL), { brand: true, copy: false, build: true }],
  ['copy, EPA answer to another family', answer(REG.copy, { is_cancelled: true }), { brand: true, copy: false, build: true }],
  ['reference, registry', registry(REG.gly, CANCEL), { brand: true, copy: true, build: false }],
  ['reference, EPA answer', answer(REG.gly, { is_cancelled: true }), { brand: true, copy: true, build: false }],
  ['brand, registry', registry(REG.brand, CANCEL), { brand: false, copy: false, build: false }],
  ['brand, EPA answer', answer(REG.brand, { is_cancelled: true }), { brand: false, copy: false, build: false }],
  ['registry cancelled but EPA active', registry(REG.copy, CANCEL) + answer(REG.copy, {}), { brand: true, copy: false, build: true }],
  ['active, then cancelled', answer(REG.copy, {}, 1) + answer(REG.copy, { is_cancelled: true }, 5), { brand: true, copy: false, build: true }],
  ['a later answer without a status', answer(REG.copy, { is_cancelled: true }, 1) + answer(REG.copy, {}, 5, 6, null), { brand: true, copy: false, build: true }],
  ['overlapping: cancellation asked first, recorded last', answer(REG.copy, { is_cancelled: true }, 1, 4) + answer(REG.copy, {}, 2, 3), { brand: true, copy: false, build: true }],
];
const precisionOf = reg => `(SELECT label_replaced FROM public._cmp_registration_evidence('${reg}'))`;

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();

  // The whole manual-review chain passes on the new bodies. Then one saved review meets a cancellation and a new label.
  applyAsOneMessage(MIGRATION);
  const chain = smoke('smoke-cmp2-manual-label.sql');
  const ran = psql(chain, { allowFailure: true });
  assert.match(ran.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\s*$/m, ran.stderr);
  const review = psql(`BEGIN;
${chain.split('  -- A cached client')[0]}
  RESET ROLE;
  p := '${P.gly}';
  SELECT label INTO STRICT request FROM public.cmp_label_events WHERE parent_id = p;
  ASSERT public._cmp_manual_chemistry(p, '${S.gly}') IS NOT NULL, 'review counts';
  FOREACH k IN ARRAY ARRAY['registry', 'answer'] LOOP
    BEGIN
      IF k = 'registry' THEN UPDATE public.epa_registrations SET registration_status = 'cancelled', cancelled_on = '2026-12-01'
        WHERE epa_registration = '${REG.gly}';
      ELSE ${answer(REG.gly, { is_cancelled: true }).replaceAll(P.other, P.smet).replaceAll('RETURNING id INTO u', 'RETURNING to_jsonb(id) INTO val').replaceAll('VALUES (u,', "VALUES ((val #>> '{}')::uuid,").replaceAll(`'${ADMIN}'`, 'actor')} END IF;
      ASSERT public._cmp_manual_chemistry(p, '${S.gly}') IS NULL, k || ': the review stops counting';
      SET LOCAL ROLE authenticated;
      result := public.get_brand_vs_generic_v2(ARRAY['${P.brand}'::uuid], NULL, 1);
      ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(result->'rows') x WHERE x#>>'{build,price_per_acre,numerator}' IS NOT NULL), k;
      BEGIN
        PERFORM public.preview_cmp_label(p, 1, request);
        ASSERT false, k || ': a new review was accepted';
      EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM LIKE 'CMP_INVALID: Recheck package%', SQLERRM; END;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  END LOOP;
  ASSERT public._cmp_label_prepare(p, 1, request)#>'{chemistry,0,precision_step}' = '0.1', 'current label keeps its digits';
  ${answer(REG.gly, LATER).replaceAll(P.other, P.smet).replaceAll('RETURNING id INTO u', 'RETURNING to_jsonb(id) INTO val').replaceAll('VALUES (u,', "VALUES ((val #>> '{}')::uuid,").replaceAll(`'${ADMIN}'`, 'actor')}
  ASSERT public._cmp_label_prepare(p, 1, request)#>'{chemistry,0,precision_step}' = 'null', 'a replaced label supports exact matches only';
  RAISE NOTICE 'MANUAL_REVIEW_OK';
  END; END; $smoke$;
ROLLBACK;`);
  assert.match(review.stderr, /MANUAL_REVIEW_OK/);
  console.log('[manual review] the full chain passes; a cancellation stops a saved review and refuses a new one; a replaced label keeps exact matches only');

  psql(`BEGIN;\n${smoke('cmp2-current-epa-evidence-reverse.sql')}\nDELETE FROM supabase_migrations.schema_migrations WHERE version = '${CANDIDATE.slice(0, 14)}';\nCOMMIT;`);
  assert.equal(scalar("SELECT to_regprocedure('public._cmp_registration_evidence(text)') IS NULL;"), 't');
  assert.equal(scalar(`SELECT count(*) FROM unnest(ARRAY['get_brand_vs_generic','get_brand_vs_generic_v2']) f
    WHERE has_function_privilege('authenticated', ('public.' || f || '(uuid[],text,int,jsonb,jsonb)')::regprocedure, 'EXECUTE');`), '0', 'reverse closes both readers');
  psql(`GRANT EXECUTE ON FUNCTION public.get_brand_vs_generic(uuid[],text,int,jsonb,jsonb),
    public.get_brand_vs_generic_v2(uuid[],text,int,jsonb,jsonb) TO authenticated;`);
  console.log('[reverse] the six earlier bodies are back and both readers are closed; reopened here only to show the old behavior');
  psql(smoke('fixtures/cmp2-brand-vs-generic.sql'));
  for (const parent of [P.copy, P.gly, P.smet, P.meso, P.singleGeneric]) {
    ok(ADMIN, `${asUser(`r := public.list_cmp_reference_generics();`)}
      SELECT g INTO STRICT r2 FROM jsonb_array_elements(r->'generic_parents') g WHERE g->>'parent_id' = '${parent}';
      ${asUser(`PERFORM public.set_cmp_generic_parent('${parent}', true, r2->'impact', (r2->>'row_version')::int, 'enable-${parent}');`)}`, 'enable generic', { commit: true });
  }
  ok(ADMIN, asUser([['gly', A.gly], ['smet', A.smet], ['meso', A.meso]].map(([name, acid]) =>
    `PERFORM public.set_cmp_reference_generic('${acid}', '${S[name]}', '${P[name]}', 1, 'pick-${name}');`).join('')
    + `PERFORM public.set_cmp_copy('${P.brand}', 'selected', '${S.copy}', '${P.copy}', 1, 'pick-copy');`), 'choices', { commit: true });
  const base = read('', 'baseline');
  expectShown(base, ALL, 'baseline');

  // Old bodies: every one of these still shows all three prices.
  for (const [name, setup] of cancelledCases) expectShown(read(setup, name), ALL, `before: ${name}`);
  const movedCopy = `
    UPDATE public.product_parent_members SET parent_id = '${P.brand}' WHERE product_id = '${S.copy}';
    ${asUser('r := public.list_cmp_reference_generics();')}
    SELECT g INTO STRICT r2 FROM jsonb_array_elements(r->'generic_parents') g WHERE g->>'parent_id' = '${P.brand}';`;
  const flip = `PERFORM public.set_cmp_generic_parent('${P.brand}', true, r2->'impact', (r2->>'row_version')::int, 'flip-moved');`;
  assert.match(ok(ADMIN, `${movedCopy} ${refuse(flip)} v := t;`, 'old moved copy'), /^CMP_IMPACT_CHANGED/);
  console.log('[before] cancelled registrations still priced in both readers; the generic switch refused its own fresh preview');

  applyAsOneMessage(MIGRATION);
  assert.notEqual(applyAsOneMessage(MIGRATION, { allowFailure: true }).status, 0, 'a second apply must refuse');
  assert.deepEqual(read('', 'after apply'), base, 'ordinary evidence keeps every figure');
  assert.equal(scalar(`SELECT count(*) FROM unnest(ARRAY['anon','authenticated','service_role','metabase_ro']) role(name)
    WHERE has_function_privilege(role.name, 'public._cmp_registration_evidence(text)', 'EXECUTE');`), '0');

  for (const [name, setup, expected] of cancelledCases) {
    const state = read(setup, name);
    expectShown(state, expected, name);
    each(state, ({ main, other }, who, reader) => {
      const before = base[who][READERS.indexOf(reader)];
      assert.deepEqual(other, before.other, `${name}: an unrelated product is unchanged`);
      for (const side of ['brand', 'copy', 'build']) if (expected[side]) assert.deepEqual(money(main[side]), money(before.main[side]), `${name} ${side}`);
      if (!expected.brand) {
        assert.equal(main.brand.price_reason, 'EPA registration cancelled', name);
        if (who === 'admin') assert.deepEqual([main.brand.cost_per_acre, main.brand.profit_per_acre, main.brand.price_date], [null, null, null], name);
        assert.match(JSON.stringify(main.problems), /EPA registration cancelled/);
      }
    });
  }
  console.log('[cancelled] ten registry, lookup, status-less, cross-family and overlapping cases withhold only what rests on that registration');

  // Recovery removes the cancellation and nothing else; saved choices never moved.
  assert.deepEqual(read(answer(REG.copy, { is_cancelled: true }, 1) + answer(REG.copy, {}, 5), 'recovery'), base, 'a later active answer restores the figures');
  assert.deepEqual(read(registry(REG.copy, CANCEL) + registry(REG.copy, { registration_status: 'active', cancelled_on: null }), 'registry recovery'), base);
  ok(ADMIN, `${registry(REG.copy, CANCEL)} ${asUser('r := public.list_cmp_reference_generics();')}
    SELECT c INTO STRICT r2 FROM jsonb_array_elements(r->'copies') c WHERE c->>'brand_parent_id' = '${P.brand}';
    ASSERT r2#>>'{product,product_id}' = '${S.copy}' AND r2->>'mode' = 'selected' AND r2->>'problem' IS NOT NULL, r2::text;
    ${refuse(`PERFORM public.set_cmp_copy('${P.brand}', 'selected', '${S.copy}', '${P.copy}', (r2->>'row_version')::int, 'cancelled-pick');`)}
    ASSERT t LIKE 'CMP_INVALID%', t;`, 'saved choice kept, new pick refused');
  // A size whose own registration is blank reads its current family, not the family it was picked in.
  ok(ADMIN, `SET LOCAL session_replication_role = replica;
    UPDATE public.products SET epa_registration = NULL WHERE id = '${S.copy}';
    UPDATE public.product_parent_members SET parent_id = '${P.gly}' WHERE product_id = '${S.copy}';
    SET LOCAL session_replication_role = origin;
    ${registry(REG.gly, CANCEL)}
    SELECT to_jsonb(x) INTO r FROM public._cmp_price_for_size(public._cmp_size('${S.copy}', '${P.copy}'), 'liquid', ARRAY[1,1]::numeric[], 1) x;
    ASSERT r->>'reason' = 'EPA registration cancelled' AND r->'amount' = 'null' AND r->'price_date' = 'null', r::text;`, 'current family');
  // Two sizes of one family, each on its own confirmed registration: cancelling one leaves its sibling exact.
  const split = `SET LOCAL session_replication_role = replica;
    UPDATE public.product_parents SET generic_epa_registration = NULL WHERE id = '${P.brand}';
    UPDATE public.products SET epa_registration = '90000-1003' WHERE id = '${S.brand2}';
    SET LOCAL session_replication_role = origin;
    ${[[S.brand, REG.brand], [S.brand2, '90000-1003']].map(([size, reg]) => `
    INSERT INTO public.epa_lookups (parent_id, epa_registration, link_kind, link_id, registration_version, chemistry_version, status, requested_by, requested_at, recorded_at)
      VALUES ('${P.brand}', '${reg}', 'size', '${size}', 1, 1, 'recorded', '${ADMIN}', clock_timestamp(), clock_timestamp()) RETURNING id INTO u;
    INSERT INTO public.epa_chemistry_proposals (lookup_id, parent_id, epa_registration, link_kind, link_id,
      registration_version, chemistry_version, status, epa_input, items, epa_summary, decided_by, decided_at, created_by)
      SELECT u, '${P.brand}', '${reg}', 'size', '${size}', 1, 1, 'committed', epa_input, '[]', '{}', '${ADMIN}', now(), '${ADMIN}'
        FROM public.epa_chemistry_proposals WHERE parent_id = '${P.brand}' AND link_kind = 'parent' LIMIT 1;`).join('')}`;
  const sizes = after => JSON.parse(ok(ADMIN, `${split} ${after}
    ${asUser(READERS.map((name, i) => `r${i ? 2 : ''} := public.${name}(ARRAY['${P.brand}']::uuid[], NULL, 1, '[]', '[]');`).join(' '))}
    v := jsonb_build_array(r, r2)::text;`, 'split family'))
    .map(result => [S.brand, S.brand2].map(size => result.rows.find(row => row.product_id === size)));
  const whole = sizes('');
  sizes(answer('90000-1003', { is_cancelled: true })).forEach(([kept1, gone], i) => {
    assert.ok(shown(whole[i][0].build) && shown(whole[i][1].build), 'both sizes compare first');
    assert.deepEqual(kept1, whole[i][0], 'the sibling keeps every figure');
    assert.deepEqual([shown(gone.brand), shown(gone.copy), shown(gone.build)], [false, false, false], 'only the cancelled size is withheld');
  });
  console.log('[recovery] a later active answer or a registry correction restores exact figures; a sibling size on another registration never loses its own; saved choices stay and show invalid');

  const URL1 = 'https://www3.epa.gov/invented-1.pdf';
  const onFile = registry(REG.copy, { label_accepted_on: '2026-01-01', label_url: URL1 });
  const labelCases = [
    ['nothing newer', '', false],
    ['later date, same link', answer(REG.copy, { ...LATER, label_url: URL1 }), true],
    ['older date', answer(REG.copy, { label_accepted_on: '2025-01-01', label_url: 'https://www3.epa.gov/invented-0.pdf' }), false],
    ['a later answer names an older label', answer(REG.copy, LATER, 1) + answer(REG.copy, { label_accepted_on: '2025-01-01', label_url: URL1 }, 5), true],
    ['a later answer names no label', answer(REG.copy, LATER, 1) + answer(REG.copy, {}, 5), true],
    ['same date, other link', answer(REG.copy, { ...LATER, label_accepted_on: '2026-01-01' }), true],
    ['other link, then our link again', answer(REG.copy, { ...LATER, label_accepted_on: '2026-01-01' }, 1) + answer(REG.copy, { label_accepted_on: '2026-01-01', label_url: URL1 }, 5), false],
    ['no date, same link', answer(REG.copy, { label_url: URL1 }), false],
    ['no date, other link', answer(REG.copy, { label_url: LATER.label_url }), true],
    ['a date we lack, same link', registry(REG.copy, { label_accepted_on: null }) + answer(REG.copy, { ...LATER, label_url: URL1 }), false],
    ['a date we lack, no link', registry(REG.copy, { label_accepted_on: null }) + answer(REG.copy, { label_accepted_on: '2026-06-01' }), true],
    ['only the date accepted, link still old', answer(REG.copy, LATER, -20, -10) + registry(REG.copy, { label_accepted_on: LATER.label_accepted_on }), true],
    ['other link, then an admin takes a third one', answer(REG.copy, { ...LATER, label_accepted_on: '2026-01-01' }, -20, -10) + registry(REG.copy, { label_url: 'https://www3.epa.gov/invented-3.pdf' }), true],
    ['other link, then an admin takes it', answer(REG.copy, { ...LATER, label_accepted_on: '2026-01-01' }, -20, -10) + registry(REG.copy, { label_url: LATER.label_url }), false],
    ['later date, then an edit that does not reach it', answer(REG.copy, LATER, -20, -10) + registry(REG.copy, { label_accepted_on: '2026-02-01' }), true],
    ['later date accepted', answer(REG.copy, LATER) + registry(REG.copy, LATER), false],
  ];
  for (const [name, setup, replaced] of labelCases) {
    assert.equal(ok(ADMIN, `${onFile} ${setup} v := ${precisionOf(REG.copy)}::text;`, name), String(replaced), name);
  }
  // Printed digits: 2.1 on the brand and 21.49% (2.149) on the copy match only while both checks are current.
  const correct = (parent, reg, printed, unit, url) => `
    r3 := (SELECT jsonb_build_array(jsonb_build_object('row_id', id, 'ingredient_id', ingredient_id, 'strength_value', ${printed}::numeric,
      'strength_unit', '${unit}', 'strength_basis', 'acid_equivalent', 'printed_strength', '${printed}'))
      FROM public.product_parent_ingredients WHERE parent_id = '${parent}' AND ingredient_id = '${A.gly}' AND status = 'active');
    ${asUser(`r2 := public.preview_parent_label_correction('${parent}', r3, '${reg}', '${url}');`)}
    ASSERT r2->>'refusal' IS NULL, r2::text;
    ${asUser(`PERFORM public.correct_parent_chemistry_from_label('${parent}', (r2->>'chemistry_version')::bigint,
      r2->>'preview_fingerprint', r3, '${reg}', '${url}', 'Invented label checked', 'digits-${key += 1}');`)}`;
  const close = `INSERT INTO public.product_parent_density_values
      (parent_id, lb_per_gal, entered_value, entered_unit, source, basis, review_state, reviewed_by, reviewed_at)
      VALUES ('${P.copy}', 10, 10, 'lb_per_gal', 'label', '{}', 'approved', '${ADMIN}', now());
    ${onFile} ${registry(REG.brand, { label_url: URL1, label_accepted_on: '2026-01-01' })}
    ${correct(P.brand, REG.brand, '2.1', 'lb_per_gal', URL1)} ${correct(P.copy, REG.copy, '21.49', 'pct_ww', URL1)}`;
  expectShown(read(close, 'close match'), ALL, 'close match');
  const expired = read(close + answer(REG.copy, LATER), 'close match, label replaced');
  expectShown(expired, { brand: true, copy: false, build: true }, 'close match expires with its label');
  expectShown(read(close + answer(REG.copy, LATER) + registry(REG.copy, LATER)
    + correct(P.copy, REG.copy, '21.49', 'pct_ww', LATER.label_url), 'recheck'), ALL, 'accepting the label and rechecking restores the match');
  const exact = `${onFile} ${correct(P.copy, REG.copy, '2.090', 'lb_per_gal', URL1)} ${answer(REG.copy, LATER)}`;
  const kept = read(exact, 'exact match, label replaced');
  expectShown(kept, ALL, 'an exact match survives a replaced label');
  const CHECK = /Label check needed: the printed strength has not been checked against the current label · generic copy [^"]*Ask an admin/;
  each(kept, ({ main }) => assert.match(JSON.stringify(main.warnings), CHECK));
  each(read(exact + registry(REG.copy, LATER), 'accepted, not rechecked'), ({ main }) => assert.match(JSON.stringify(main.warnings), CHECK));
  each(read(exact + registry(REG.copy, LATER) + correct(P.copy, REG.copy, '2.090', 'lb_per_gal', LATER.label_url), 'rechecked'),
    ({ main }) => assert.doesNotMatch(JSON.stringify(main.warnings), /Label check needed/));
  // Nobody checked digits: a newer label alone raises no notice (nearly every registration has one).
  assert.deepEqual(read(answer(REG.copy, LATER), 'no digits'), base);
  console.log(`[label] ${labelCases.length} label histories and the close, exact, recheck and unused-digits comparisons hold`);

  const missing = read(answer(REG.copy, {}, 1) + failure(REG.copy, 'not_found', 5) + failure(REG.copy, 'upstream_error', 9), 'no match');
  expectShown(missing, ALL, 'no match keeps the figures');
  each(missing, ({ main }) => assert.match(JSON.stringify(main.warnings), /Label check needed: a later EPA lookup found no match for this registration · generic copy/));
  assert.deepEqual(read(failure(REG.copy, 'upstream_error', 5), 'timeout'), base, 'a timeout raises nothing');
  assert.deepEqual(read(failure(REG.copy, 'not_found', 1) + answer(REG.copy, {}, 5), 'found again'), base, 'a later answer clears the notice');
  console.log('[notice] a later no-match lookup keeps prices and asks for a label check; a timeout does not');

  // The moved copy: both switches accept their own fresh preview, and a plain brand-side copy is still left out.
  ok(ADMIN, `${movedCopy} ${asUser(flip)}`, 'moved copy, first page');
  ok(ADMIN, `UPDATE public.product_parent_members SET parent_id = '${P.brand}' WHERE product_id = '${S.copy}';
    ${asUser('r := public.list_cmp_reference_generics_v2();')}
    SELECT g INTO STRICT r2 FROM jsonb_array_elements(r->'generic_parents') g WHERE g->>'parent_id' = '${P.brand}';
    ASSERT r2#>'{impact,copies}' <> '[]', r2::text;
    ${asUser(flip.replace('generic_parent(', 'generic_parent_v2('))}`, 'moved copy, second page');
  ok(ADMIN, `ASSERT public._cmp_impact_v2('${P.brand}')->'copies' = '[]', 'brand-only copy listed';`, 'brand-only copy');
  // Out of the family and back between preview and save: old evidence stays expired and the pick is refused.
  ok(ADMIN, `UPDATE public.product_parent_members SET parent_id = '${P.other}' WHERE product_id = '${S.copy}';
    UPDATE public.product_parent_members SET parent_id = '${P.copy}' WHERE product_id = '${S.copy}';
    ${asUser('r := public.list_cmp_reference_generics();')}
    SELECT c INTO STRICT r2 FROM jsonb_array_elements(r->'copies') c WHERE c->>'brand_parent_id' = '${P.brand}';
    ${refuse(`PERFORM public.set_cmp_copy('${P.brand}', 'selected', '${S.copy}', '${P.copy}', (r2->>'row_version')::int, 'round-trip');`)}
    ASSERT t LIKE 'CMP_INVALID%', t;`, 'left and returned');
  console.log('[moves] both generic switches work with a moved copy; a size that left and returned needs a fresh check');

  // One registration with a long history stays cheap: the helper runs a few times per size.
  const timing = Number(ok(ADMIN, `
    INSERT INTO public.epa_lookups (parent_id, epa_registration, link_kind, link_id, registration_version, chemistry_version,
      status, requested_by, requested_at, recorded_at)
    SELECT '${P.other}', (ARRAY['90000-1007','90000-1008','90000-1009'])[1 + i % 3], 'parent', '${P.other}', 1, 1, 'recorded', '${ADMIN}',
      now() + i * interval '1 second', now() + i * interval '1 second' FROM generate_series(1, 5000) i;
    INSERT INTO public.epa_chemistry_proposals (lookup_id, parent_id, epa_registration, link_kind, link_id,
      registration_version, chemistry_version, status, epa_input, items, epa_summary, decided_by, decided_at, created_by)
    SELECT id, parent_id, epa_registration, link_kind, link_id, 1, 1, 'committed',
      '{"ingredients":[],"label":{"is_cancelled":false}}', '[]', '{}', '${ADMIN}', now(), '${ADMIN}'
      FROM public.epa_lookups WHERE requested_at > now();
    t := clock_timestamp()::text;
    FOR n IN 1..1000 LOOP PERFORM * FROM public._cmp_registration_evidence('${REG.copy}'); END LOOP;
    v := extract(epoch FROM clock_timestamp() - t::timestamptz)::text;`, 'timing'));
  assert.ok(timing < 20, `one registration took ${timing} ms`);
  console.log(`[timing] ${timing.toFixed(2)} ms per registration with 5,000 other lookups on file`);
  console.log('CMP2_CURRENT_EPA_EVIDENCE_PROOF_PASS');
} finally {
  removeContainer();
}
