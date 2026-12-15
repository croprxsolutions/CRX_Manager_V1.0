#!/usr/bin/env node
// Local only: full baseline + migration replay, real role helpers/tables, no mocked RPC.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  USERS, applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers,
} from './undo-paths/harness.mjs';

const STEM = '20270430150000_credit_exposure_rep_scope';
const FILE = `supabase/migrations/${STEM}.sql`;
const CUSTOMER = randomUUID();
const OFFICE = randomUUID();
const signature = 'public.customer_credit_exposure(uuid)';
const hash = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${signature}'::regprocedure;`);
const response = (actor) => {
  const result = attempt(actor, asUser(`v := public.customer_credit_exposure('${CUSTOMER}')::text;`));
  assert.ok(result.startsWith('ok|'), result);
  return JSON.parse(result.slice(3));
};
const full = { customer_id: CUSTOMER, credit_limit_cents: 100, exposure_cents: 101 };
const hidden = (over) => ({ customer_id: CUSTOMER, credit_limit_cents: null, exposure_cents: null, over });
function fixture(sql) {
  // Fixture writes only; RPC probes below run through authenticated and real helpers.
  psql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
}
try {
  // Fail before buildContainer can pull an image: this prover must never use the network.
  docker(['image', 'inspect', 'public.ecr.aws/supabase/postgres:17.6.1.143']);
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'credit-office@example.invalid', '{"full_name":"Invented Credit Office","role":"office"}');`);
  fixture(`INSERT INTO public.customers (id, farm_name, credit_limit_cents, default_commission_split)
    VALUES ('${CUSTOMER}', 'Invented Credit Farm', 100, NULL);
    INSERT INTO public.invoices (customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, invoice_date)
    VALUES ('${CUSTOMER}', 'CREDIT-SCOPE-PROOF', 'chemical_sale', 'draft', 101, '${USERS.admin}', current_date);`);
  assert.equal(hash(), '687c1b9655ce7b7c0cd91ae3a302ebc4', 'prior body fidelity');
  assert.deepEqual(response(USERS.rep), full);
  assert.throws(() => assert.deepEqual(response(USERS.rep), hidden(true)), assert.AssertionError,
    'RED: privacy assertion must fail on prior body');
  const noTransaction = psql(readFileSync(FILE, 'utf8'), { allowFailure: true });
  assert.notEqual(noTransaction.status, 0);
  assert.match(noTransaction.stderr, /CREDIT_REP_SCOPE_TRANSACTION_REQUIRED/);
  assert.equal(hash(), '687c1b9655ce7b7c0cd91ae3a302ebc4');
  applyAsOneMessage(FILE);
  assert.equal(hash(), '6bb1d234a158eb13a31360f5aeeb22a5');
  assert.deepEqual(response(USERS.rep), hidden(true));
  for (const actor of [USERS.admin, OFFICE]) assert.deepEqual(response(actor), full);
  fixture(`UPDATE public.customers SET default_commission_split = jsonb_build_object('splits',
    jsonb_build_array(jsonb_build_object('recipient_user_id', '${USERS.rep}', 'percentage', 100))) WHERE id = '${CUSTOMER}';`);
  assert.deepEqual(response(USERS.rep), full, 'on-split response unchanged');
  fixture(`UPDATE public.customers SET default_commission_split = NULL, credit_limit_cents = 101 WHERE id = '${CUSTOMER}';`);
  assert.deepEqual(response(USERS.rep), hidden(false), 'at limit');
  fixture(`UPDATE public.customers SET credit_limit_cents = NULL WHERE id = '${CUSTOMER}';`);
  assert.deepEqual(response(USERS.rep), hidden(false), 'no limit');
  assert.match(attempt(USERS.driver, asUser(`v := public.customer_credit_exposure('${CUSTOMER}')::text;`)), /^(?!ok\|)/);
  psql(readFileSync(`scripts/smoke/reverse-${STEM}.sql`, 'utf8'));
  assert.equal(hash(), '687c1b9655ce7b7c0cd91ae3a302ebc4');
  psql('BEGIN;\n' + readFileSync(FILE, 'utf8') + '\nCOMMIT;');
  assert.deepEqual(response(USERS.rep), hidden(false));
  console.log('CREDIT_EXPOSURE_REP_SCOPE_PROOF_PASS');
} finally {
  removeContainer();
}
