#!/usr/bin/env node
// Run against the disposable undo-paths schema. Success prints FIELD_SETUP_DB_FIXES_PROOF_PASS.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { assertRequestedContracts, buildSweepQuery, subtractAllowlist } from '../db-invariant-sweeps/allowlist-match.mjs';
import { asUser, attempt, buildContainer, docker, id, NAME, psql, refuse, removeContainer, scalar, seedUsers, ROOT, USERS } from './undo-paths/harness.mjs';

// The sweep packet is multi-line JSON; read the whole answer, not just its last line.
const scalarAll = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-A', '-t'], { input: sql }).stdout.trim();

const changes = [
  ['20270418100100_field_maps_read_full_boundary.sql', 'field-maps-read-full-boundary-reverse.sql'],
  ['20270418100200_field_group_refuses_nested_parents.sql', 'field-group-refuses-nested-parents-reverse.sql'],
];
const ownerA = id('c11');
const [multi, legacy, blank, destination, branch, child, leaf] =
  ['f12', 'f13', 'f14', 'f15', 'f16', 'f17', 'f18'].map(id);
const rectangle = (x, y, size) => ({
  type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]],
});
const boundary = JSON.stringify({
  type: 'GeometryCollection', geometries: [rectangle(-89, 39, 0.002), rectangle(-88.99, 39, 0.001)],
});
const readSql = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8').replaceAll('\r\n', '\n');

function readBoundary(fieldId) {
  const result = attempt(USERS.admin, `${asUser(`
    SELECT boundary_geojson INTO t FROM public.get_fields_with_geojson('${ownerA}') WHERE id = '${fieldId}';
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing field in map data'; END IF;`)}
    v := coalesce(t, 'null');`);
  assert.match(result, /^ok\|/);
  const geometry = JSON.parse(result.slice(3));
  if (geometry == null) return { type: null, parts: null };
  return { type: geometry.type, parts: geometry.type === 'MultiPolygon' ? geometry.coordinates.length : 1 };
}

const group = (parentId, childIds, key) =>
  `PERFORM public.link_fields_to_parent('${parentId}', ARRAY['${childIds.join("','")}']::uuid[], NULL, '${key}');`;

function nestedGroupAttempt() {
  return attempt(USERS.admin, `
    ${refuse(group(destination, [branch, leaf], 'field-proof-nested'))}
    SELECT t || '|' || count(*) INTO v FROM public.fields
    WHERE id IN ('${branch}', '${leaf}') AND parent_field_id = '${destination}';`);
}

function assertFieldSweepsPass() {
  const sweepDir = path.join('scripts', 'db-invariant-sweeps');
  const { entries } = JSON.parse(readFileSync(path.join(ROOT, sweepDir, 'allowlist.json'), 'utf8'));
  for (const name of ['actor-forgery']) {
    const predicate = { name, sql: readSql(sweepDir, 'predicates', `${name}.sql`) };
    const allowlist = entries.filter((entry) => entry.predicate === name);
    const packet = JSON.parse(scalarAll(buildSweepQuery(predicate, allowlist)));
    assert.equal(packet.predicate, name);
    assertRequestedContracts(name, allowlist, packet.function_contracts);
    // Only this change's functions are judged: the replayed staging schema also carries other
    // pending function versions whose allowlist contracts are pinned to what is live.
    const remaining = subtractAllowlist(name, packet.rows, allowlist, packet.function_contracts)
      .filter(({ violation_key }) => /^(get_fields_with_geojson|link_fields_to_parent)\(/.test(violation_key));
    assert.deepEqual(remaining, [], `${name} has unallowlisted rows`);
  }
}

try {
  buildContainer({ stopBefore: changes[0][0] });
  seedUsers();
  psql(`INSERT INTO public.customers(id, farm_name) VALUES ('${ownerA}', 'Field proof A');
    INSERT INTO public.fields(id, customer_id, field_name) VALUES
      ('${multi}', '${ownerA}', 'Multipart field'),
      ('${blank}', '${ownerA}', 'No boundary'), ('${destination}', '${ownerA}', 'Destination'),
      ('${branch}', '${ownerA}', 'Existing parent'), ('${child}', '${ownerA}', 'Existing sub-field'),
      ('${leaf}', '${ownerA}', 'Ungrouped field');
    INSERT INTO public.fields(id, customer_id, field_name, boundary) VALUES
      ('${legacy}', '${ownerA}', 'Legacy field', 'SRID=4326;POLYGON((-89 39,-88.999 39,-88.999 39.001,-89 39.001,-89 39))');`);
  assert.equal(attempt(USERS.admin, `${asUser(`r := public.set_field_boundary('${multi}', '${boundary}', NULL, 'field-proof-boundary');`)} v := 'saved';`, { commit: true }), 'ok|saved');
  assert.equal(attempt(USERS.admin, `${asUser(group(branch, [child], 'field-proof-existing-group'))} v := 'grouped';`, { commit: true }), 'ok|grouped');

  // The same probes demonstrate the two bugs before any candidate runs. The write probes roll back.
  assert.deepEqual(readBoundary(multi), { type: 'Polygon', parts: 1 });
  assert.equal(nestedGroupAttempt(), 'ok|NOT REFUSED|2');

  for (const [migration] of changes) {
    const sql = readSql('supabase', 'migrations', migration);
    psql(`BEGIN;\n${sql}\nCOMMIT;`);
  }
  assertFieldSweepsPass();

  assert.deepEqual(readBoundary(multi), { type: 'MultiPolygon', parts: 2 });
  assert.equal(scalar(`SELECT boundary_geom IS NULL FROM public.fields WHERE id = '${legacy}';`), 't',
    'the legacy fixture must exercise the fallback');
  assert.deepEqual(readBoundary(legacy), { type: 'Polygon', parts: 1 });
  assert.deepEqual(readBoundary(blank), { type: null, parts: null });

  assert.equal(nestedGroupAttempt(), 'ok|FIELD_GROUP_CHILD_HAS_SUBFIELDS|0');
  assert.equal(scalar(`SELECT parent_field_id FROM public.fields WHERE id = '${child}';`), branch);
  // The other nesting direction: the pinned inner writer refuses an existing sub-field as the parent.
  assert.equal(attempt(USERS.admin, `
    ${refuse(group(child, [leaf], 'field-proof-child-as-parent'))}
    SELECT t || '|' || count(*) INTO v FROM public.fields WHERE id = '${leaf}' AND parent_field_id = '${child}';`),
    'ok|Cannot use a child field as a parent|0');
  assert.equal(attempt(USERS.admin, `
    ${asUser(group(branch, [branch, leaf], 'field-proof-parent-in-children'))}
    SELECT count(*) INTO v FROM public.fields
    WHERE (id = '${branch}' AND parent_field_id IS NULL)
       OR (id IN ('${child}', '${leaf}') AND parent_field_id = '${branch}');`), 'ok|3',
    'the writer skips the parent in the child array and still groups the other field');
  const ordinaryGroup = group(destination, [leaf], 'field-proof-ordinary-group');
  assert.equal(attempt(USERS.admin, `${asUser(ordinaryGroup)} v := 'grouped';`, { commit: true }), 'ok|grouped');
  assert.equal(scalar(`SELECT parent_field_id FROM public.fields WHERE id = '${leaf}';`), destination);
  assert.equal(attempt(USERS.admin, `${asUser(`PERFORM public.unlink_field_from_parent('${leaf}', NULL, 'field-proof-unlink');`)} v := 'unlinked';`, { commit: true }), 'ok|unlinked');
  assert.equal(attempt(USERS.admin, `${asUser(ordinaryGroup)} v := 'replayed';`, { commit: true }), 'ok|replayed');
  assert.equal(scalar(`SELECT parent_field_id IS NULL FROM public.fields WHERE id = '${leaf}';`), 't');

  for (const [, reverse] of [...changes].reverse()) {
    psql(readSql('scripts', 'smoke', reverse));
  }
  assert.deepEqual(readBoundary(multi), { type: 'Polygon', parts: 1 });
  assert.equal(nestedGroupAttempt(), 'ok|NOT REFUSED|2');
  console.log('FIELD_SETUP_DB_FIXES_PROOF_PASS');
} finally {
  removeContainer();
}
