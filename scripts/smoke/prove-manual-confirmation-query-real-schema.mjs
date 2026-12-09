// Runs the actual confirmation read against synthetic data and the current schema in isolated containers.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { NAME, USERS, buildContainer, docker, id, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const apiName = `${NAME}-receipt-api`;
const secret = 'synthetic-only-receipt-proof-key-123456789';
const farm = id(8710), product = id(8711), order = id(8712), orderLine = id(8713), delivery = id(8714), line = id(8715);
let apiStarted = false;
const jwt = (user) => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'authenticated', sub: user })}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
};
try {
  buildContainer();
  seedUsers();
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id,farm_name) VALUES ('${farm}','Synthetic confirmation');
    INSERT INTO public.products (id,product_name,product_form,inventory_unit) VALUES ('${product}','Synthetic product','liquid','Gal');
    INSERT INTO public.orders (id,order_number,customer_id,order_date,status,booking_draw,salesman_id) VALUES ('${order}','SYN-RECEIPT-ORDER','${farm}',CURRENT_DATE,'confirmed',false,'${USERS.rep}');
    INSERT INTO public.order_items (id,order_id,product_id,product_name,price_per_unit,total_units_needed,total_price) VALUES ('${orderLine}','${order}','${product}','Synthetic product',2,4,8);
    INSERT INTO public.deliveries (id,delivery_number,order_id,customer_id,created_by,status,completed_at,updated_at) VALUES ('${delivery}','SYN-RECEIPT','${order}','${farm}','${USERS.admin}','completed',now(),now());
    INSERT INTO public.delivery_items (id,delivery_id,order_item_id,product_id,quantity,quantity_delivered) VALUES ('${line}','${delivery}','${orderLine}','${product}',4,2);
    COMMIT;`);
  docker(['run', '-d', '--name', apiName, '--network', `container:${NAME}`,
    '-e', 'PGRST_DB_URI=postgres://postgres:postgres@127.0.0.1:5432/postgres',
    '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', `PGRST_JWT_SECRET=${secret}`,
    'public.ecr.aws/supabase/postgrest:v14.16']);
  apiStarted = true;
  const query = 'id, quantity, quantity_delivered, product:products(product_name), delivery:deliveries!inner(id, status, completed_at, updated_at, customer_id, delivery_number, signed_by, completion_evidence)';
  for (const user of [USERS.admin, USERS.rep]) {
    let response = '';
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const result = docker(['exec', NAME, 'curl', '-sS', '-i', '--get', '-H', `Authorization: Bearer ${jwt(user)}`,
        '-H', 'Prefer: count=exact', '--data-urlencode', `select=${query}`, '--data-urlencode', `delivery_id=eq.${delivery}`,
        'http://127.0.0.1:3000/delivery_items'], { allowFailure: true });
      if (result.status === 0 && result.stdout.includes('HTTP/1.1 200')) { response = result.stdout; break; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
    assert.match(response, /content-range:\s*0-0\/1/i, 'the exact count is returned');
    const body = JSON.parse(response.slice(response.indexOf('\r\n\r\n') + 4));
    assert.equal(body.length, 1);
    assert.equal(body[0].delivery.id, delivery);
    assert.equal(body[0].delivery.status, 'completed');
    assert.equal(body[0].product.product_name, 'Synthetic product');
    assert.equal(body[0].quantity, 4);
    assert.equal(body[0].quantity_delivered, 2);
  }
  console.log('MANUAL_CONFIRMATION_POSTGREST_QUERY_PROOF_PASS');
} finally {
  if (apiStarted) docker(['rm', '-f', apiName], { allowFailure: true });
  removeContainer();
}
