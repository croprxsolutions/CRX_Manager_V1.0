import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildContainer, claims, id, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const preserveReports = '20270307220000_preserve_brand_document_reports.sql';
const refuseHiddenReplays = '20270414010000_refuse_hidden_brand_document_replays.sql';
const brandId = id('2552');
const sameAddress = 'https://manufacturer.example/followup';
const create = [{ action: 'save', kind: 'sds', url: 'HTTPS://Manufacturer.example:443/followup' }];
const sameAddressSupplement = [{ action: 'save', kind: 'supplemental', url: sameAddress, state: 'MN', expires_on: '2027-11-30' }];
const otherAddress = [{ action: 'save', kind: 'specimen', url: 'https://manufacturer.example/other-address' }];
const saved = /^\s*\{"success": true\}\s*$/m;

const read = (...pieces) => readFileSync(path.join(ROOT, ...pieces), 'utf8').replaceAll('\r\n', '\n');
const apply = (file) => psql(`BEGIN;\n${read('supabase', 'migrations', file)}\nCOMMIT;`);
const quote = (value) => `'${value.replaceAll("'", "''")}'`;
const receiptKey = (key) => quote(`smoke:brand-doc-followups:${key}`);
const change = (changes, key) =>
  `SELECT public.change_brand_document_links('${brandId}', false, 1,
    ${quote(JSON.stringify(changes))}::jsonb, ${receiptKey(key)});`;

function call(changes, key, { actor = USERS.admin, refusal } = {}) {
  const result = psql(`BEGIN;\n${claims(actor)}\nSET LOCAL ROLE authenticated;\n${change(changes, key)}\nCOMMIT;`,
    { allowFailure: Boolean(refusal) });
  const output = result.stderr + result.stdout;
  if (refusal) {
    assert.equal(result.status, 3, output);
    assert.match(result.stderr, refusal, output);
  } else {
    assert.match(result.stdout, saved, output);
  }
}

function linkId(kind, url) {
  const link = scalar(`SELECT id FROM public.brand_document_links
    WHERE legacy_brand_id = '${brandId}' AND document_kind = ${quote(kind)}
      AND url = ${quote(url)} AND hidden_at IS NULL;`);
  assert.match(link, /^[0-9a-f-]{36}$/);
  return link;
}

function metadataProof(suffix, expectReport) {
  const url = `https://manufacturer.example/metadata-${suffix}`;
  const supplemental = { action: 'save', kind: 'supplemental', url, state: 'MN', expires_on: '2027-11-30' };
  call([supplemental], `${suffix}:create`);
  const link = linkId('supplemental', url);
  call([{ action: 'report', id: link, version: 1 }], `${suffix}:report`, { actor: USERS.rep });
  const edit = { ...supplemental, id: link, version: 2, state: 'IA', expires_on: '2027-12-31' };
  call([edit], `${suffix}:metadata`);
  assert.equal(scalar(`SELECT count(*) FROM public.brand_document_links WHERE id = '${link}'
    AND state_code = 'IA' AND expires_on = '2027-12-31' AND row_version = 3
    AND (reported_at IS NOT NULL AND reported_by = '${USERS.rep}') IS ${expectReport ? 'TRUE' : 'NOT TRUE'};`), '1');
  if (expectReport) {
    call([{ ...edit, version: 3, url: `${url}-corrected` }], `${suffix}:replace-url`);
    assert.equal(scalar(`SELECT count(*) FROM public.brand_document_links WHERE id = '${link}'
      AND url = ${quote(`${url}-corrected`)} AND row_version = 4
      AND reported_at IS NULL AND reported_by IS NULL;`), '1');
  }
}

function hide(kind, key) {
  const link = linkId(kind, sameAddress);
  call([{ action: 'hide', id: link, version: 1, reason: 'Wrong link' }], key);
}

function assertAddressCounts(hidden, visible) {
  assert.equal(scalar(`SELECT count(*) FILTER (WHERE hidden_at IS NOT NULL)::text
      || ':' || count(*) FILTER (WHERE hidden_at IS NULL)::text
    FROM public.brand_document_links
    WHERE legacy_brand_id = '${brandId}' AND url = ${quote(sameAddress)};`), `${hidden}:${visible}`);
}

try {
  // Stop before the report fix to reproduce the old metadata behavior on the real schema.
  // Apply only the report and retry fixes around the probes so the before/after checks
  // isolate those changes, including receipts genuinely issued by the old function.
  buildContainer({ stopBefore: preserveReports });
  seedUsers();
  psql(`INSERT INTO public.products (id, product_name, sku, category, product_form, inventory_unit, is_active)
    SELECT '${id('2553')}', '[SMOKE] Link follow-ups', 'SMOKE-LINK-FOLLOWUPS', name, 'liquid', 'Gal', true
    FROM public.product_categories WHERE is_active ORDER BY name LIMIT 1;
    INSERT INTO public.product_brands (id, product_id, brand_name, manufacturer, created_by, updated_by)
    VALUES ('${brandId}', '${id('2553')}', '[SMOKE] Follow-up Brand', 'Smoke Co', '${USERS.admin}', '${USERS.admin}');`);

  metadataProof('before', false);
  console.log('BEFORE REPORT FIX: state and expiration edit cleared the report');
  apply(preserveReports);

  call(create, 'legacy-create');
  call(create, 'legacy-create');
  call(otherAddress, 'other-address');
  assertAddressCounts(0, 1);
  hide('sds', 'legacy-hide');
  call(create, 'legacy-create');
  assertAddressCounts(1, 0);
  console.log('BEFORE RETRY FIX: the old receipt reported success after hide');

  const replacementAddress = 'https://manufacturer.example/same-request';
  const replacement = { ...sameAddressSupplement[0], url: replacementAddress };
  call([replacement], 'same-request-original');
  const originalLink = linkId('supplemental', replacementAddress);
  const replaceInOneRequest = [{ action: 'hide', id: originalLink, version: 1, reason: 'Replace supplemental link' }, replacement];
  call(replaceInOneRequest, 'same-request-replace');
  const replacementLink = linkId('supplemental', replacementAddress);
  assert.notEqual(replacementLink, originalLink);
  assert.equal(scalar(`SELECT count(*) FROM public.idempotency_keys k
    JOIN public.brand_document_links l ON l.id = '${originalLink}' AND l.hidden_at = k.created_at
    WHERE k.idempotency_key = ${receiptKey('same-request-replace')}
      AND k.operation = 'change_brand_document_links' AND NOT (k.result ? 'hidden_link_ids');`), '1');

  apply(refuseHiddenReplays);
  const hiddenRefusal = /^ERROR:\s+BRAND_DOCUMENT_HIDDEN:/m;
  call(create, 'legacy-create', { refusal: hiddenRefusal });
  call(otherAddress, 'other-address');
  assertAddressCounts(1, 0);
  console.log('AFTER RETRY FIX: refused the same pre-migration receipt and kept the link hidden');
  call(replaceInOneRequest, 'same-request-replace');
  assert.equal(linkId('supplemental', replacementAddress), replacementLink);
  console.log('AFTER RETRY FIX: accepted the old receipt for a hide and create in one request');

  call(create, 'fresh-create');
  call(create, 'fresh-create');
  assertAddressCounts(1, 1);
  call(sameAddressSupplement, 'supplement-create');
  hide('supplemental', 'supplement-hide');
  call(create, 'fresh-create', { refusal: hiddenRefusal });
  call(sameAddressSupplement, 'supplement-create', { refusal: hiddenRefusal });
  assertAddressCounts(2, 1);
  console.log('AFTER RETRY FIX: fresh create and exact retry succeeded until another link at that normalized address was hidden');

  metadataProof('after', true);
  console.log('AFTER REPORT FIX: state and expiration edit kept the report, and replacing the URL cleared it');

  const grouping = psql(read('scripts', 'smoke', 'smoke-brand-document-links.sql'), { allowFailure: true });
  assert.equal(grouping.status, 3, grouping.stderr + grouping.stdout);
  assert.match(grouping.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\r?$/m, grouping.stderr + grouping.stdout);
  console.log('BRAND_DOCUMENT_GROUPING_SMOKE_PASS');
  console.log('BRAND_DOCUMENT_LINK_FOLLOWUPS_PROOF_PASS');
} finally {
  removeContainer();
}
