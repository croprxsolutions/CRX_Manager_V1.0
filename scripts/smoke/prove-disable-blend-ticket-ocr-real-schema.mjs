#!/usr/bin/env node
/**
 * Run: node scripts/smoke/prove-disable-blend-ticket-ocr-real-schema.mjs
 * Replays the real schema in a disposable, network-disabled Docker container.
 * Prints BLEND_TICKET_OCR_DISABLED_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ROOT, USERS, asUser, attempt, buildContainer, id, psql, removeContainer, seed, seedUsers,
} from './undo-paths/harness.mjs';

const candidate = '20270419140000_disable_blend_ticket_ocr_enqueue.sql';
const existingTicket = id('256301');
const refusedTicket = id('256302');
const manualTicket = id('256303');
const customer = id('256304');

function scannedCreate(ticket) {
  return `public.create_blend_ticket(
    p_ticket_id => '${ticket}', p_ticket_payload => '{}'::jsonb,
    p_images => jsonb_build_array(jsonb_build_object(
      'storage_path', '${ticket}/1.jpg', 'file_size', 128,
      'mime_type', 'image/jpeg', 'upload_order', 1
    )), p_enqueue_ocr => true, p_performed_by => '${USERS.rep}',
    p_idempotency_key => 'ocr-off-${ticket}'
  )`;
}

try {
  buildContainer({ stopBefore: candidate });
  seedUsers();
  seed('ocr-off-customer', `INSERT INTO public.customers (id, farm_name, is_active)
    VALUES ('${customer}', '[PROOF] OCR retirement farm', true);`);

  // Keep an actual pre-migration pending row to check the cutover and an exact retry.
  assert.equal(attempt(USERS.rep, `
    ${asUser(`r := ${scannedCreate(existingTicket)};`)}
    SELECT count(*) INTO n FROM public.ocr_processing_queue
     WHERE blend_ticket_id = '${existingTicket}' AND status = 'pending';
    v := (r->>'success') || '|' || n;
  `, { commit: true }), 'ok|true|1', 'before: a legacy scan must enqueue');
  console.log('[before] the legacy scan enqueued a pending job');

  const migration = readFileSync(path.join(ROOT, 'supabase', 'migrations', candidate), 'utf8');
  psql(`BEGIN;\n${migration}\nCOMMIT;`);

  assert.equal(attempt(USERS.rep, `
    BEGIN
      ${asUser(`r := ${scannedCreate(refusedTicket)};`)}
      RAISE EXCEPTION 'Retired scan was accepted';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM NOT LIKE 'BLEND_TICKET_OCR_DISABLED:%' THEN RAISE; END IF;
    END;
    IF EXISTS (SELECT 1 FROM public.blend_tickets WHERE id = '${refusedTicket}')
       OR EXISTS (SELECT 1 FROM public.blend_ticket_images WHERE blend_ticket_id = '${refusedTicket}')
       OR EXISTS (SELECT 1 FROM public.ocr_processing_queue WHERE blend_ticket_id = '${refusedTicket}')
       OR EXISTS (SELECT 1 FROM public.activity_feed WHERE related_entity_id = '${refusedTicket}')
       OR EXISTS (SELECT 1 FROM public.idempotency_keys WHERE operation = 'create_blend_ticket'
                   AND idempotency_key = 'ocr-off-${refusedTicket}') THEN
      RAISE EXCEPTION 'Refused scan left partial writes';
    END IF;
    v := 'refused without writes';
  `), 'ok|refused without writes');

  const directInsert = attempt(USERS.admin, `
    SET LOCAL ROLE service_role;
    INSERT INTO public.ocr_processing_queue (blend_ticket_id) VALUES ('${existingTicket}');
  `);
  assert.equal(directInsert, '22023|BLEND_TICKET_OCR_DISABLED: Create blend tickets manually.',
    'after: a direct worker insert must also be refused');

  assert.equal(attempt(USERS.rep, `
    ${asUser(`r := ${scannedCreate(existingTicket)};`)}
    SELECT count(*) INTO n FROM public.ocr_processing_queue
     WHERE blend_ticket_id = '${existingTicket}' AND status = 'pending';
    v := (r->>'success') || '|' || (r->>'ticket_id') || '|' || n;
  `), `ok|true|${existingTicket}|1`, 'after: the old receipt and pending row must survive');

  const manualCreate = `public.create_blend_ticket(
    p_ticket_id => '${manualTicket}', p_ticket_payload => jsonb_build_object('customer_id', '${customer}'),
    p_products => '[{"product_name":"Proof product","quantity":1,"unit":"Gal"}]'::jsonb,
    p_images => '[]'::jsonb, p_enqueue_ocr => false, p_performed_by => '${USERS.rep}',
    p_idempotency_key => 'ocr-off-manual'
  )`;
  assert.equal(attempt(USERS.rep, `
    ${asUser(`r := ${manualCreate}; r2 := ${manualCreate};`)}
    IF (r->>'success') IS DISTINCT FROM 'true' OR r IS DISTINCT FROM r2
       OR NOT EXISTS (SELECT 1 FROM public.blend_tickets WHERE id = '${manualTicket}'
                      AND source = 'manual' AND status = 'completed' AND customer_id = '${customer}')
       OR (SELECT count(*) FROM public.blend_ticket_products WHERE blend_ticket_id = '${manualTicket}') <> 1
       OR EXISTS (SELECT 1 FROM public.ocr_processing_queue WHERE blend_ticket_id = '${manualTicket}') THEN
      RAISE EXCEPTION 'Manual save or replay changed';
    END IF;
    v := 'manual saved and replayed';
  `), 'ok|manual saved and replayed');

  // smoke-gauntlet-core-blend-guards.sql (now seeding retained OCR tickets with the trigger off) runs
  // through smoke-specs.json, not here: it needs live customers and an unbatched commission.

  console.log('BLEND_TICKET_OCR_DISABLED_PROOF_PASS');
} finally {
  removeContainer();
}
