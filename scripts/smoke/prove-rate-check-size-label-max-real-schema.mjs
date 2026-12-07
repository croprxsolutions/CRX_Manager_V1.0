#!/usr/bin/env node
/**
 * #2428: review and switch use the same current label maximum. Runs as a signed-in
 * admin against the checked-in schema and migration chain in a disposable, network-disabled database.
 * Run: node scripts/smoke/prove-rate-check-size-label-max-real-schema.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER = `crx-rsl-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, attempt, asUser, USERS, ROOT, NAME, docker } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270418140000_rate_check_size_label_max.sql';
const candidate = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const ADMIN = USERS.admin;
const RATE = '40';
const LONG_REASON = `a${'🌱'.repeat(499)}`;
const quote = (value) => value == null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;
const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
const raw = (sql) => psql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`, { user: 'supabase_admin' });
const call = (rpc, { commit = false, uid = ADMIN } = {}) =>
  attempt(uid, `${asUser(`r := ${rpc};`)} v := r::text;`, { commit });
const functionContracts = () => JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_object('name', proname,
    'arguments', pg_get_function_arguments(oid), 'owner', proowner, 'grants', proacl, 'definer', prosecdef,
    'settings', proconfig) ORDER BY proname, oid)
  FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN
    ('_product_rate_check_values', '_product_rate_review_approve', 'save_draft_product_rate', '_rate_cutover_recheck');`));
function ok(result) {
  assert.match(result, /^ok\|/, result);
  return JSON.parse(result.slice(3));
}
function refused(result, pattern) {
  assert.doesNotMatch(result, /^ok\|/, result);
  assert.match(result, pattern, result);
}

// Each group has an existing draft default of 40 fl oz/acre. In the mixed cases,
// 1 qt/acre converts to 32 fl oz/acre, so comparing the stored numbers would be wrong.
const CASES = [
  { name: 'SizeOnly', size: ['32', 'fl oz/acre'], status: 'above', winner: 'size' },
  { name: 'EpaOnly', epa: ['100-2', '32'], status: 'above', winner: 'epa' },
  { name: 'SizeStricter', size: ['1', 'qt/acre'], epa: ['100-3', '36'], status: 'above', winner: 'size' },
  { name: 'EpaStricter', size: ['1', 'qt/acre'], epa: ['100-4', '24'], status: 'above', winner: 'epa' },
  // A size maximum that cannot be compared needs a reason like an exceeded one (Mason, 2026-12-06, "2428-unit A").
  { name: 'Incompatible', size: ['1', 'lb/acre'], status: 'above', winner: 'unreadable' },
  { name: 'IncompatibleWithEpa', size: ['1', 'lb/acre'], epa: ['100-6', '64'], status: 'above', winner: 'unreadable' },
  { name: 'EqualSizeMissingEpaMax', size: ['1.25', 'qt/acre'], epa: ['100-7', null], status: 'within' },
  // An inactive size still gets the switched rate, so it is checked like an active one (Sol r5, r6).
  { name: 'InactiveSizeStricter', size: ['48', 'fl oz/acre'], extraSize: ['12', 'fl oz/acre', false], status: 'above', winner: 'extra' },
  { name: 'InactiveSizeWithin', size: ['48', 'fl oz/acre'], extraSize: ['44', 'fl oz/acre', false], status: 'within' },
  { name: 'InactiveUnreadable', size: ['48', 'fl oz/acre'], extraSize: ['1', 'L/acre', false], status: 'above', winner: 'extraUnreadable' },
  { name: 'InactiveUnreadableOnly', size: [null, null], extraSize: ['1', 'lb/acre', false], status: 'above', winner: 'extraUnreadable' },
  { name: 'ZeroMaxIgnored', size: ['0', 'fl oz/acre'], epa: ['100-8', '64'], status: 'within' },
  { name: 'NegativeMaxIgnored', size: ['-1', 'fl oz/acre'], epa: ['100-9', '64'], status: 'within' },
  { name: 'StrictestSizeWins', size: ['1', 'qt/acre'], extraSize: ['36', 'fl oz/acre', true], status: 'above', winner: 'size' },
  { name: 'DryOuncesOnLiquid', size: ['1', 'dry oz/acre'], status: 'above', winner: 'unreadable' },
  { name: 'UnknownAreaUnit', size: ['32', 'fl oz/hectare'], status: 'above', winner: 'unreadable' },
  // A readable size maximum on another basis is not a label check for this rate: not_checked, no reason.
  { name: 'OtherBasisReadable', size: ['1', 'qt/100 gal'], status: 'not_checked', sizeGap: 'max_basis_differs' },
  // Only one of two active sizes has a maximum: the size with none rests on the registry alone (Codex HIGH).
  { name: 'PartialSizesNoEpa', size: ['48', 'fl oz/acre'], extraSize: [null, null, true], status: 'not_checked', why: 'no_registration' },
  { name: 'PartialSizesEpaNoMax', size: ['48', 'fl oz/acre'], extraSize: [null, null, true], epa: ['100-11', null],
    status: 'not_checked', epaGap: 'no_label_max' },
  { name: 'PartialSizesEpaCovers', size: ['48', 'fl oz/acre'], extraSize: [null, null, true], epa: ['100-12', '64'], status: 'within' },
  { name: 'PartialSizesAbove', size: ['32', 'fl oz/acre'], extraSize: [null, null, true], status: 'above', winner: 'size' },
  { name: 'PartialSizesEpaUnregistered', size: ['48', 'fl oz/acre'], extraSize: [null, null, true], epa: ['100-15', null],
    unregistered: true, status: 'not_checked', epaGap: 'registration_missing' },
  // An uncomparable size maximum does not hide a comparable registry maximum the rate exceeds.
  { name: 'IncompatibleSizeEpaAbove', size: ['1', 'lb/acre'], epa: ['100-14', '32'], status: 'above', winner: 'epa', alsoUnreadable: true },
  // Rate Review checks the highest value (48); the switch checks the recommended value (40).
  { name: 'HighAboveRecommendedWithin', size: ['44', 'fl oz/acre'], high: '48', status: 'above', winner: 'size', switchStatus: 'within' },
  // Product Setup's free-text spellings the field app reads as fluid ounces (Sol r1); a unit it cannot map stays not_checked.
  { name: 'FlozSpelling', size: ['32', 'floz/acre'], status: 'above', winner: 'size' },
  { name: 'FluidOuncesPerAcre', size: ['32', 'Fluid Ounces per acre'], status: 'above', winner: 'size' },
  { name: 'ZeroWidthInsideFloz', size: ['32', 'fl\u200boz/acre'], status: 'above', winner: 'size' },
  { name: 'LitreNotComparable', size: ['1', 'L/acre'], status: 'above', winner: 'unreadable' },
  // An unreadable unit needs a reason even on a readable other basis (Luna refresh MED).
  { name: 'LitrePer100Gal', size: ['1', 'L/100 gal'], status: 'above', winner: 'unreadable' },
  { name: 'AllSizesCoverEpaGap', size: ['48', 'fl oz/acre'], extraSize: ['1.5', 'qt/acre', true], epa: ['100-13', null], status: 'within' },
];

function fixture(testCase) {
  const { name, size = [], epa, extraSize, unregistered, high = null } = testCase;
  const productName = `[RSL] ${name} 1 Gal`;
  const created = ok(call(`public.create_product_with_parent(${json({ name: `[RSL] ${name}`, product_form: 'liquid' })},
    ${json({ product_name: productName, sku: `RSL-${name}`, inventory_unit: 'Gal' })}, ${quote(`rsl-create-${name}`)})`, { commit: true }));
  const { parent_id: parent, product_id: product } = created;
  raw(`UPDATE public.products SET tier1_price = 30, tier2_price = 30, tier3_price = 30,
    max_label_rate = ${quote(size[0])}, max_label_rate_unit = ${quote(size[1])} WHERE id = ${quote(product)};`);
  if (extraSize) {
    const added = ok(call(`public.add_product_size(${quote(parent)}, ${created.parent_version},
      ${json({ product_name: `[RSL] ${name} 2 Gal`, sku: `RSL-${name}-2`, inventory_unit: 'Gal' })},
      ${quote(`rsl-size-${name}`)})`, { commit: true }));
    const [max, unit, active] = extraSize;
    raw(`UPDATE public.products SET tier1_price = 30, tier2_price = 30, tier3_price = 30,
      max_label_rate = ${quote(max)}, max_label_rate_unit = ${quote(unit)}, is_active = ${active}
      WHERE id = ${quote(added.product_id)};`);
  }
  const prior = ok(call(`public.preview_parent_rates(${quote(parent)}, 48, 'oz', NULL)`));
  ok(call(`public.set_parent_rates(${json([{ parent_id: parent, expected_parent_version: prior.parent_version,
    rate_per_acre: '48', rate_unit: 'oz', suggested_rate: null, sizes: prior.sizes }])}, ${quote(`rsl-rates-${name}`)})`, { commit: true }));
  if (epa && unregistered) {
    raw(`UPDATE public.product_parents SET generic_epa_registration = ${quote(epa[0])} WHERE id = ${quote(parent)};`);
  } else if (epa) {
    raw(`INSERT INTO public.epa_registrations (epa_registration, max_label_rate, max_label_rate_unit, created_by, updated_by)
      VALUES (${quote(epa[0])}, ${quote(epa[1])}, ${quote(epa[1] === null ? null : 'fl oz/acre')}, ${quote(ADMIN)}, ${quote(ADMIN)});
      UPDATE public.product_parents SET generic_epa_registration = ${quote(epa[0])} WHERE id = ${quote(parent)};`);
  }
  // Seed a draft that predates the new check. Its approval and switch below are real RPC calls.
  raw(`INSERT INTO public.product_rates (parent_id, basis, source, recommended, high, unit, is_quoting_default, basis_confirmed,
      status, origin, created_by, updated_by) VALUES (${quote(parent)}, 'per_acre', 'house_standard', ${RATE}, ${high ?? 'NULL'}, 'fl_oz', true, true,
      'draft', 'manual', ${quote(ADMIN)}, ${quote(ADMIN)});`);
  const row = JSON.parse(scalar(`SELECT jsonb_build_object('rate_id', id, 'expected_row_version', row_version)
    FROM public.product_rates WHERE parent_id = ${quote(parent)};`));
  return { ...testCase, parent, product, productName, extraName: `[RSL] ${name} 2 Gal`, row };
}

function reviewRate(group, reason) {
  return { ...group.row, parent_id: group.parent, basis: 'per_acre', source: 'house_standard',
    low: null, recommended: RATE, high: group.high ?? null, unit: 'fl_oz', is_quoting_default: true,
    over_label_reason: reason, decision: 'approve', reason: null };
}

function reviewOutcome(group, expectedVersion = 0) {
  return { parent_id: group.parent, expected_outcome_version: expectedVersion, outcome: 'approved_default', note: null };
}

function reviewRequest(rows, outcomes, key) {
  return key ? `public.commit_rate_review(${json(rows)}, ${json(outcomes)}, ${quote(key)})`
    : `public.preview_rate_review(${json(rows)}, ${json(outcomes)})`;
}

function reviewRpc(group, reason, commit = false) {
  return reviewRequest([reviewRate(group, reason)], [reviewOutcome(group)], commit ? `rsl-review-${group.name}` : null);
}

const previewSwitch = (group, reason = null) =>
  `public.preview_parent_rate_cutover(${quote(group.parent)}, 'promote', ${quote(reason)})`;
const commitSwitch = (group, expected, reason = null) =>
  `public.commit_parent_rate_cutover(${quote(group.parent)}, 'promote', ${json(expected)}, 'Proof switch',
    ${quote(`rsl-switch-${group.name}`)}, ${quote(reason)})`;

function checkLabel(group, check, status = group.status) {
  assert.equal(check.status, status, `${group.name}: ${JSON.stringify(check)}`);
  if (status === 'not_checked' && group.why) {
    assert.equal(check.why, group.why);
  } else if (status === 'not_checked') {
    assert.equal(check.why, 'max_not_comparable');
    assert.ok(check.not_checked.some((entry) => group.epaGap
      ? entry.epa_registration === group.epa[0] && entry.why === group.epaGap
      : entry.product_id === group.product && entry.why === (group.sizeGap ?? 'max_unit_not_comparable')), JSON.stringify(check));
  }
  if (status === 'above') {
    assert.equal(check.above.length, group.alsoUnreadable ? 2 : 1, JSON.stringify(check));
    const [winner] = check.above;
    if (group.alsoUnreadable) {
      assert.equal(check.above[1].product_id, group.product);
      assert.equal(check.above[1].why, 'max_unit_not_comparable');
    }
    if (group.winner === 'unreadable') {
      assert.equal(winner.product_id, group.product);
      assert.equal(winner.why, 'max_unit_not_comparable');
      assert.equal(String(winner.max_label_rate), group.size[0]);
    } else if (group.winner === 'extraUnreadable') {
      assert.equal(winner.product_name, group.extraName);
      assert.equal(winner.why, 'max_unit_not_comparable');
    } else if (group.winner === 'extra') {
      assert.equal(winner.product_name, group.extraName);
      assert.equal(String(winner.max_label_rate), group.extraSize[0]);
    } else if (group.winner === 'size') {
      assert.equal(winner.product_id, group.product);
      assert.equal(winner.product_name, group.productName);
      assert.equal(String(winner.max_label_rate), group.size[0]);
    } else {
      assert.equal(winner.epa_registration, group.epa[0]);
      assert.equal(String(winner.max_label_rate), group.epa[1]);
    }
  }
}

function proveGroup(group, priorPlan) {
  const above = group.status === 'above';
  const source = group.winner === 'extra' || group.winner === 'extraUnreadable' ? `product size "${group.extraName}"`
    : group.winner === 'size' || group.winner === 'unreadable' ? `product size "${group.productName}"` : `EPA ${group.epa?.[0]}`;
  const review = ok(call(reviewRpc(group, null)));
  if (above) {
    assert.equal(review.rates[0].status, 'invalid');
    assert.match(review.rates[0].problem, /PRODUCT_RATE_ABOVE_LABEL_REASON_REQUIRED/);
    assert.ok(review.rates[0].problem.includes(source), review.rates[0].problem);
    refused(call(reviewRpc(group, null, true)), /RATE_REVIEW_REFUSED:.*PRODUCT_RATE_ABOVE_LABEL_REASON_REQUIRED/);
  } else {
    checkLabel(group, review.rates[0].label_check);
  }
  const reviewReceipt = ok(call(reviewRpc(group, above ? 'Label review reason' : null, true), { commit: true }));
  checkLabel(group, reviewReceipt.rates[0].label_check);
  assert.equal(reviewReceipt.rates_changed, 1);
  assert.equal(reviewReceipt.outcomes_changed, 1);

  const switchStatus = group.switchStatus ?? group.status;
  const switchAbove = switchStatus === 'above';
  const noReason = ok(call(previewSwitch(group)));
  assert.equal(noReason.eligible, !switchAbove);
  if (switchAbove) {
    assert.match(noReason.refusal, /PRODUCT_PARENT_CUTOVER_OVER_LABEL:/);
    assert.ok(noReason.refusal.includes(source), noReason.refusal);
    refused(call(commitSwitch(group, {})), /PRODUCT_PARENT_CUTOVER_OVER_LABEL:/);
  }
  const reason = switchAbove ? `\u200b${LONG_REASON}\u200d` : null;
  const plan = switchAbove ? ok(call(previewSwitch(group, reason))) : noReason;
  assert.equal(plan.eligible, true, plan.refusal);
  if (switchAbove) assert.equal(plan.over_label_reason, LONG_REASON);
  checkLabel(group, plan.label_check, switchStatus);

  if (group.name === 'SizeOnly') {
    assert.deepEqual(plan.target, priorPlan.target, 'the rate to publish changed');
    assert.deepEqual(plan.expected.sizes, priorPlan.expected.sizes, 'the rate and price snapshot changed');
    assert.match(ok(call(previewSwitch(group, `${LONG_REASON}b`))).refusal, /OVER_LABEL_REASON_TOO_LONG/);
    refused(attempt(ADMIN, `UPDATE public.products SET max_label_rate = 20 WHERE id = ${quote(group.product)};
      ${asUser(`r := ${commitSwitch(group, plan.expected, reason)};`)}`), /PRODUCT_PARENT_CUTOVER_STALE/);
  }
  const rpc = commitSwitch(group, plan.expected, reason);
  const receipt = ok(call(rpc, { commit: true }));
  checkLabel(group, receipt.label_check, switchStatus);
  assert.equal(receipt.rate_source, 'approved');
  assert.equal(receipt.over_label_reason, switchAbove ? LONG_REASON : null);
  assert.deepEqual(ok(call(rpc)), receipt, `${group.name}: same-key retry did not replay`);
  console.log(`[pass] ${group.name}: Rate Review reports ${group.status}${above ? ` (${group.winner} limit)` : ''}, switch reports ${switchStatus}`);
}

function approvedState(group) {
  return JSON.parse(scalar(`SELECT jsonb_build_object('rate_id', r.id, 'expected_row_version', r.row_version,
      'status', r.status, 'reason', r.over_label_reason, 'outcome_version', o.outcome_version, 'outcome', o.outcome)
    FROM public.product_rates r JOIN public.product_parent_rate_outcomes o ON o.parent_id = r.parent_id
    WHERE r.parent_id = ${quote(group.parent)};`));
}

function provePreviouslyApproved(group) {
  const prior = approvedState(group);
  assert.equal(prior.status, 'approved');
  assert.equal(prior.reason, null);
  assert.equal(prior.outcome, 'approved_default');
  const outcome = reviewOutcome(group, prior.outcome_version);
  const [rechecked] = ok(call(reviewRequest([], [outcome]))).outcomes;
  assert.equal(rechecked.status, 'invalid');
  const problem = /PRODUCT_RATE_OUTCOME_ROW_INVALID:.*above the label maximum with no reason/;
  assert.match(rechecked.problem, problem);
  refused(call(reviewRequest([], [outcome], 'rsl-legacy-recheck')), problem);
  assert.deepEqual(approvedState(group), prior, 'the failed re-check changed the stored approval or outcome');
  assert.match(ok(call(previewSwitch(group))).refusal, /PRODUCT_PARENT_CUTOVER_OVER_LABEL:/);
  // The switch's own reason is enough to switch, even while the stored approval has none.
  const direct = ok(call(previewSwitch(group, 'Switch reason')));
  assert.equal(direct.eligible, true, direct.refusal);
  assert.equal(direct.label_check.status, 'above');

  const reason = 'Reviewed the size maximum';
  const reopened = { ...reviewRate({ ...group, row: { rate_id: prior.rate_id, expected_row_version: prior.expected_row_version } }, reason),
    decision: 'reopen', reason: 'Recheck the approved rate' };
  const saved = ok(call(reviewRequest([reopened], [], 'rsl-legacy-save'), { commit: true }));
  checkLabel(group, saved.rates[0].label_check);
  assert.equal(saved.rates[0].label_check.reason_missing, false);
  const draft = approvedState(group);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.reason, reason);
  const repaired = { ...group, row: { rate_id: draft.rate_id, expected_row_version: draft.expected_row_version } };
  const final = ok(call(reviewRequest([reviewRate(repaired, reason)], [reviewOutcome(group, draft.outcome_version)],
    'rsl-legacy-reapprove'), { commit: true }));
  assert.equal(final.rates_changed, 1);
  assert.equal(final.outcomes_changed, 1);
  const after = approvedState(group);
  assert.equal(after.status, 'approved');
  assert.equal(after.reason, reason);
  assert.equal(after.outcome, 'approved_default');
  assert.equal(ok(call(reviewRequest([], [reviewOutcome(group, after.outcome_version)]))).outcomes[0].status, 'unchanged');
  console.log('[pass] PreviouslyApproved: strict size maximum blocks re-check until the rate is reopened, saved with a reason and reapproved');
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  raw('UPDATE public.product_rate_lock SET is_locked = false WHERE id;');
  const groups = CASES.map(fixture);
  const previouslyApproved = fixture({ name: 'PreviouslyApproved', size: ['32', 'fl oz/acre'], epa: ['100-10', '48'],
    status: 'above', winner: 'size' });
  raw('UPDATE public.product_rate_lock SET is_locked = true WHERE id;');
  assert.equal(scalar('SELECT count(*) FROM public.epa_registration_seed_run;'), '1');
  const legacyReceipt = ok(call(reviewRpc(previouslyApproved, null, true), { commit: true }));
  assert.equal(legacyReceipt.rates[0].label_check.status, 'within');
  assert.equal(legacyReceipt.outcomes_changed, 1);
  const legacySwitch = ok(call(previewSwitch(previouslyApproved)));
  assert.equal(legacySwitch.eligible, true, legacySwitch.refusal);
  assert.equal(legacySwitch.label_check.status, 'within');
  const before = ok(call(reviewRpc(groups[0], null)));
  assert.equal(before.rates[0].label_check.why, 'no_registration');
  // Rehearse the approval and switch preview before the migration, then roll both back.
  const priorPlan = ok(attempt(ADMIN, `${asUser(`r := ${reviewRpc(groups[0], null, true)}; r2 := ${previewSwitch(groups[0])};`)} v := r2::text;`));
  assert.equal(priorPlan.eligible, true, priorPlan.refusal);
  assert.equal(priorPlan.label_check.status, 'not_checked');

  const contracts = functionContracts();
  assert.equal(new Set(contracts.map((contract) => contract.name)).size, 4);
  assert.equal(contracts.length, 4, 'the expected functions must have one signature each');
  const applied = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'],
    { input: candidate, allowFailure: true });
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(functionContracts(), contracts, 'the migration changed function signatures, grants, or security settings');
  refused(call(previewSwitch(groups[0]), { uid: USERS.rep }), /ADMIN_REQUIRED/);
  refused(call(reviewRpc(groups[0], null), { uid: USERS.rep }), /ADMIN_REQUIRED/);
  for (const group of groups) proveGroup(group, priorPlan);
  provePreviouslyApproved(previouslyApproved);
  console.log(`RATE_CHECK_SIZE_LABEL_MAX_PROOF_PASS (${groups.length + 1} cases)`);
} finally {
  if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer();
}
