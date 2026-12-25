// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

function source(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
}

function sourceFiles(path: string): string[] {
  const absolute = join(ROOT, path);
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const relative = join(path, entry.name);
    if (entry.isDirectory()) return sourceFiles(relative);
    return /\.(?:ts|tsx)$/.test(entry.name) && !/\.test\.(?:ts|tsx)$/.test(entry.name)
      ? [relative]
      : [];
  });
}

const access = source('supabase/migrations/20260716120104_gauntlet_access_boundaries.sql');
const money = source('supabase/migrations/20260716120112_gauntlet_money_workflows.sql');
const poInitialStatus = source('supabase/migrations/20260716144353_lock_purchase_order_initial_status.sql');
const purchaseOrderCents = source('supabase/migrations/20260716183501_purchase_order_integer_cents.sql');
const bulkPOAsciiIdentity = source(
  'supabase/migrations/20260717070900_bind_bulk_po_identity_ascii_fold.sql',
);
const secureBulkPOFingerprintTrigger = source(
  'supabase/migrations/20260717092749_secure_bulk_po_fingerprint_trigger.sql',
);
const unicodeBulkPOIdentity = source(
  'supabase/migrations/20260717101619_canonicalize_bulk_po_unicode_identity.sql',
);
const serverAuthoritativeBulkPOIdentity = source(
  'supabase/migrations/20260717110016_make_bulk_po_identity_server_authoritative.sql',
);
const serverDerivedBulkPOClaimPayload = source(
  'supabase/migrations/20260717112906_restore_server_derived_bulk_po_claim_payload.sql',
);
const quoteBuilder = source('src/pages/QuoteBuilder.tsx');

describe('money and inventory gauntlet fixes', () => {
  it('bounds quote-reopen reasons before generating the reason-bearing retry key', () => {
    expect(quoteBuilder).toContain('const MAX_REVERT_REASON_LENGTH = 500;');
    expect(quoteBuilder).toContain('maxLength={MAX_REVERT_REASON_LENGTH}');
    expect(quoteBuilder).toContain('if (normalizedReason.length > MAX_REVERT_REASON_LENGTH)');
    expect(quoteBuilder.indexOf('if (normalizedReason.length > MAX_REVERT_REASON_LENGTH)')).toBeLessThan(
      quoteBuilder.indexOf('const idemKey = revertStatusIdem.getKey();'),
    );
    expect(quoteBuilder).toContain('p_reason: normalizedReason');
  });

  it('deduplicates QuoteBuilder conversion side effects by stable order ID', () => {
    expect(quoteBuilder).toContain(
      'const firedConvertSideEffects = useRef<Set<string>>(new Set());',
    );
    expect(quoteBuilder).toContain(
      '&& !firedConvertSideEffects.current.has(result.order_id);',
    );
    expect(quoteBuilder).toContain(
      'firedConvertSideEffects.current.add(result.order_id);',
    );
    expect(quoteBuilder).toContain('if (shouldFireConversionSideEffects) {');
    expect(quoteBuilder.indexOf('firedConvertSideEffects.current.add(result.order_id);')).toBeLessThan(
      quoteBuilder.indexOf("trackBusinessEvent('quote_converted_to_order'"),
    );
  });

  it('locks received PO evidence and submits without resaving a stale PO snapshot', () => {
    const savePoFunction = access.slice(
      access.indexOf('CREATE OR REPLACE FUNCTION public.save_purchase_order('),
      access.indexOf('CREATE OR REPLACE FUNCTION public.submit_purchase_order('),
    );
    const submitPoFunction = access.slice(
      access.indexOf('CREATE OR REPLACE FUNCTION public.submit_purchase_order('),
      access.indexOf('CREATE OR REPLACE FUNCTION public.cancel_purchase_order('),
    );
    const cancelPoFunction = access.slice(
      access.indexOf('CREATE OR REPLACE FUNCTION public.cancel_purchase_order('),
      access.indexOf('-- RLS still controls reads.'),
    );
    expect(access).toContain('RECEIVED_PO_LINE_IMMUTABLE');
    expect(access).toContain('existing.quantity_received > 0');
    expect(access).toContain("v_existing_status = 'draft' AND v_new_status = 'submitted'");
    expect(access).toContain('CREATE OR REPLACE FUNCTION public.submit_purchase_order(');
    expect(access).toContain("check_idempotency(p_idempotency_key, 'submit_purchase_order')");
    expect(access).toContain("SET status = 'submitted',");
    expect(savePoFunction).toContain('v_is_new boolean := (p_po_id IS NULL)');
    expect(savePoFunction).toContain("WHEN v_is_new THEN 'po_created'");
    expect(submitPoFunction).toContain("'po_submitted'");
    expect(savePoFunction).toContain("IF NOT (is_admin() OR is_sales_rep()) THEN");
    expect(savePoFunction).toContain("Only admins or sales reps can manage purchase orders");
    expect(submitPoFunction).toContain("IF NOT (is_admin() OR is_sales_rep()) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'");
    expect(cancelPoFunction).toContain('IF NOT (is_admin() OR is_sales_rep()) THEN');
    expect(cancelPoFunction).toContain('only admins or sales reps can cancel purchase orders');
    expect(cancelPoFunction.indexOf('IF NOT (is_admin() OR is_sales_rep()) THEN')).toBeLessThan(
      cancelPoFunction.indexOf("check_idempotency(p_idempotency_key, 'cancel_purchase_order')"),
    );

    const bulkImport = source('src/components/purchase-orders/BulkPOImport.tsx');
    const detail = source('src/pages/PurchaseOrderDetail.tsx');
    const idempotency = source('src/lib/idempotency.ts');
    const idempotencyHook = source('src/hooks/useIdempotencyKey.ts');
    const submitHandler = detail.slice(detail.indexOf('const handleSubmitPO'), detail.indexOf('const handleCancel'));
    expect(bulkImport).toContain("supabase.rpc('save_purchase_order'");
    expect(bulkImport).toContain('buildParsedPOIntentKey(po)');
    expect(bulkImport).not.toContain('source_index: po.source_index');
    expect(bulkImport).toContain('ensurePendingBulkPOIntent(');
    expect(bulkImport).toContain('po_number: null');
    expect(bulkImport).not.toContain("supabase.rpc('next_po_number'");
    expect(bulkImport).toContain('p_idempotency_key: pendingIntent.idempotencyKey');
    expect(bulkImport).toContain("const alreadyImported = importedIntent?.status === 'imported'");
    expect(bulkImport).toContain("savedPO.status === 'already_imported'");
    expect(bulkImport).not.toContain(
      'if (isImportedBulkPOIntent(pendingIntentsRef.current, intentKey))',
    );
    expect(bulkImport).toContain("bulk_import_intent_key: 'server-derived'");
    expect(bulkImport).not.toContain('buildBulkPODocumentClaimKey');
    expect(bulkImport).toContain(
      'bulk_import_vendor_reference: trimBulkPOIdentityBoundary(po.invoice_number)',
    );
    expect(bulkImport).toContain('vendor: trimBulkPOIdentityBoundary(po.vendor_name)');
    expect(bulkImport).toContain('bulk_import_invoice_date: normalizeBulkPOInvoiceDate(po.invoice_date)');
    expect(bulkImport).toContain('getPendingBulkPOIntent(pendingIntentsRef.current, intentKey)');
    expect(bulkImport).toContain('savedPO.po_number');
    expect(bulkImport).toContain('refreshNeededRef.current = true');
    expect(bulkImport).toMatch(/if \(failedCount === 0 && !resumedBatch\) \{\s+refreshNeededRef\.current = false;\s+clearBatch\(\);\s+onSuccess\(\)/);
    expect(bulkImport).toContain('if (refreshNeededRef.current)');
    expect(bulkImport).toContain('sessionImportedCountRef.current += newSuccessCount');
    expect(bulkImport).toContain('sessionSkippedCountRef.current += skippedCount');
    expect(bulkImport).toContain('imported: sessionImportedCountRef.current, skipped: sessionSkippedCountRef.current');
    expect(bulkImport).not.toContain('successCount++');
    expect(bulkImport).toContain('savePendingBulkPOIntents(localStorage, profile.id');
    expect(bulkImport).toContain('setUploadResults(failedCount === 0');
    expect(idempotency).toContain('const uuid = crypto.randomUUID()');
    // The hook used to hold ONE key in one slot and compare its scope. That
    // reissued correctly when the scope changed but could not replay a key on
    // the way BACK to a row already acted on, so the retry the key exists to
    // make safe became a brand-new request. Keys are now keyed by scope in a
    // Map; the property this line has always guarded — a different scope never
    // reuses another scope's key — is what the Map lookup asserts.
    expect(idempotencyHook).toContain('let key = keysRef.current.get(scope)');
    expect(idempotencyHook).toContain('keysRef.current.set(scope, key)');
    expect(bulkImport).not.toMatch(/\.from\(['"]purchase_orders['"]\)[\s\S]{0,250}\.(?:insert|update|delete|upsert)\(/);
    expect(detail).not.toMatch(/\.from\(['"]purchase_orders['"]\)[\s\S]{0,250}\.(?:insert|update|delete|upsert)\(/);
    expect(detail).toContain('Received line locked');
    expect(detail).toContain(
      "useIdempotencyKey('submit_purchase_order', `${profile?.id || ''}:${id || ''}`)",
    );
    expect(detail).toContain(
      'resetSubmitPOKey();\n    setReceiveOpen(false);\n    setReceiveCleanupFailed(false);\n  }, [id, resetSubmitPOKey]);',
    );
    expect(detail).toContain("surface: 'purchase-order-detail'");
    expect(detail).toContain("scope: id || ''");
    expect(detail).not.toContain('resolveReceiveIntent');
    expect(submitHandler).toContain("supabase.rpc('submit_purchase_order'");
    expect(submitHandler).toContain('const submitKey = getSubmitPOKey()');
    expect(submitHandler).toContain('resetSubmitPOKey()');
    expect(submitHandler).not.toContain('p_po_payload');
    expect(submitHandler).not.toContain('p_items');
    expect(submitHandler).not.toContain("supabase.rpc('save_purchase_order'");
    // Office may also submit and cancel (#3608); managing and receiving stay admin and sales rep.
    expect(detail).toContain("const canSubmitOrCancel = canManagePO || isOffice;");
    expect(detail).toContain("{canSubmitOrCancel && po.status === 'draft' && (");
    expect(detail).toContain("{canSubmitOrCancel && (po.status === 'draft' || po.status === 'submitted') && (");
    expect(detail).toContain('const canReceive = canManagePO;');
    const purchaseOrders = source('src/pages/PurchaseOrders.tsx');
    expect(purchaseOrders).toContain("const canManagePO = role === 'admin' || role === 'sales_rep'");
    expect(purchaseOrders).toContain("{canManagePO && activeTab === 'all' && (");
    expect(detail).not.toMatch(/handleSubmitPO[\s\S]*?savePOIdem\.resetKey\(\)[\s\S]*?setSaving\(true\)/);
  });

  it('requires every new purchase order to start as a draft', () => {
    const statusGuard = "IF v_is_new AND COALESCE(p_po_payload->>'status', 'draft') <> 'draft' THEN";
    expect(poInitialStatus).toContain(statusGuard);
    expect(poInitialStatus).toContain('INVALID_INITIAL_PO_STATUS');
    expect(poInitialStatus.indexOf(statusGuard)).toBeLessThan(
      poInitialStatus.indexOf("check_idempotency(p_idempotency_key, 'save_purchase_order')"),
    );
    expect(poInitialStatus).not.toContain("IF v_new_status <> 'draft' THEN");
    expect(poInitialStatus).toContain("v_new_status := 'draft';");
    expect(poInitialStatus).toContain("v_new_status IS NOT NULL AND v_new_status <> v_existing_status");
    expect(poInitialStatus).toContain('PO_STATUS_RPC_REQUIRED');
    expect(poInitialStatus).not.toContain("v_new_status IN ('partially_received', 'fully_received', 'cancelled')");

    const newPurchaseOrder = source('src/pages/NewPurchaseOrder.tsx');
    const saveHandlerStart = newPurchaseOrder.indexOf("const handleSave = async");
    const saveHandlerEnd = newPurchaseOrder.indexOf('if (productsLoading)', saveHandlerStart);
    expect(saveHandlerStart).toBeGreaterThanOrEqual(0);
    expect(saveHandlerEnd).toBeGreaterThan(saveHandlerStart);
    const saveHandler = newPurchaseOrder.slice(saveHandlerStart, saveHandlerEnd);
    const draftPayloadStart = saveHandler.indexOf('const poPayload = {');
    const draftPayloadEnd = saveHandler.indexOf('};', draftPayloadStart);
    expect(draftPayloadStart).toBeGreaterThanOrEqual(0);
    expect(draftPayloadEnd).toBeGreaterThan(draftPayloadStart);
    const draftPayload = saveHandler.slice(draftPayloadStart, draftPayloadEnd);
    expect(draftPayload).toContain("status: 'draft'");
    expect(draftPayload).not.toContain('status: submitStatus');
    expect(saveHandler).toContain('p_po_payload: poPayload');
    expect(saveHandler).toContain("supabase.rpc('submit_purchase_order'");
    expect(saveHandler).toContain('p_po_id: poId');
    expect(saveHandler).toContain("const shouldSaveDraft = submitStatus === 'draft' || !poId || isDirty");
    expect(saveHandler).toContain('po_number: poNumber');
    expect(saveHandler).toContain('poNumber = result.po_number');
    expect(saveHandler).not.toContain("supabase.rpc('next_po_number'");
    expect(newPurchaseOrder).toContain("useIdempotencyKey('submit_purchase_order', profile?.id || '')");
    expect(saveHandler).toContain("assertRpcResult<{ po_id: string; status: string }>(submitData, 'submit_purchase_order')");
    expect(saveHandler.indexOf("supabase.rpc('save_purchase_order'")).toBeLessThan(
      saveHandler.indexOf("supabase.rpc('submit_purchase_order'"),
    );
  });

  it('calculates purchase-order costs in integer cents', () => {
    const centsSaveFunction = purchaseOrderCents.slice(
      purchaseOrderCents.indexOf('CREATE OR REPLACE FUNCTION public.save_purchase_order('),
      purchaseOrderCents.indexOf('REVOKE EXECUTE ON FUNCTION public.save_purchase_order('),
    );
    expect(purchaseOrderCents).toContain('unit_cost_cents bigint');
    expect(purchaseOrderCents).toContain('total_cost_cents bigint');
    expect(centsSaveFunction).toContain('v_total_cost_cents bigint := 0');
    expect(centsSaveFunction).toContain('round(\n      COALESCE((v_item->>\'quantity_ordered\')::numeric, 0)');
    expect(purchaseOrderCents).toContain('PO_UNIT_COST_FRACTIONAL_CENT');
    expect(centsSaveFunction).not.toContain('v_total_cost numeric');

    for (const path of [
      'src/pages/NewPurchaseOrder.tsx',
      'src/components/purchase-orders/BulkPOImport.tsx',
    ]) {
      const writer = source(path);
      if (path.endsWith('BulkPOImport.tsx')) {
        // Recognized and entered prices must both pass the exact text boundary.
        expect(writer).toContain('const unitCostCents = unitCostCentsOf(item);');
        expect(writer).toContain('if (!typed) return UNIT_COST_REQUIRED_MESSAGE;');
        expect(writer).toContain('if (!isWholeCentDollarInput(typed)) return MONEY_PRECISION_MESSAGE;');
        expect(writer).toContain('if (isAdmin && !savedLinesHaveWholeCentCosts(po))');
        expect(writer).toContain('const cents = parseDollarsToCents(item.unit_cost_text.trim());');
        expect(writer).toContain('if (cents === null) throw new Error(MONEY_PRECISION_MESSAGE);');
        expect(writer).not.toContain('purchaseOrderUnitCostCents(item.unit_cost)');
      } else {
        expect(writer).toContain('const unitCostCents = purchaseOrderUnitCostCents(');
      }
      expect(writer).toContain('unit_cost: purchaseOrderCentsToDollars(unitCostCents)');
      expect(writer).toContain('unit_cost_cents: unitCostCents');
    }

    const purchaseOrderDetail = source('src/pages/PurchaseOrderDetail.tsx');
    const purchaseOrderEditPayload = source('src/lib/purchaseOrderEditPayload.ts');
    expect(purchaseOrderDetail).toContain(
      'const itemsPayload = buildPurchaseOrderEditItemsPayload(editItems, { includeCost })',
    );
    expect(purchaseOrderEditPayload).toContain(
      'const unitCostCents = parseDollarsToCents(text);',
    );
    expect(purchaseOrderEditPayload).toContain(
      'unit_cost: purchaseOrderCentsToDollars(unitCostCents)',
    );
    expect(purchaseOrderEditPayload).toContain('unit_cost_cents: unitCostCents');
  });

  it('moves vendor-invoice identity from the reviewed ASCII transition to shared Unicode canonicalization', () => {
    const saveWrapper = bulkPOAsciiIdentity.slice(
      bulkPOAsciiIdentity.indexOf('CREATE OR REPLACE FUNCTION public.save_purchase_order('),
      bulkPOAsciiIdentity.indexOf('REVOKE ALL ON FUNCTION public.save_purchase_order('),
    );
    const browserRetry = source('src/lib/bulkPOImportRetry.ts');

    expect(saveWrapper).toContain("'ABCDEFGHIJKLMNOPQRSTUVWXYZ'");
    expect(saveWrapper).toContain("'abcdefghijklmnopqrstuvwxyz'");
    expect(saveWrapper).toContain('translate(\n            v_requested_vendor,');
    expect(saveWrapper).toContain('translate(\n            v_vendor_reference,');
    expect(saveWrapper).not.toContain('lower(v_requested_vendor)');
    expect(saveWrapper).not.toContain('lower(v_vendor_reference)');
    expect(unicodeBulkPOIdentity).toContain(
      'LOCK TABLE public.purchase_order_import_intents IN SHARE ROW EXCLUSIVE MODE;',
    );
    expect(unicodeBulkPOIdentity).toContain(
      'BULK_PO_UNICODE_IDENTITY_TRANSITION_BLOCKED',
    );
    expect(unicodeBulkPOIdentity).toContain(
      'normalize(\n      lower(normalize(v_requested_vendor, NFKC)),\n      NFKC\n    )',
    );
    expect(unicodeBulkPOIdentity).toContain(
      'normalize(\n      lower(normalize(v_vendor_reference, NFKC)),\n      NFKC\n    )',
    );
    expect(unicodeBulkPOIdentity).toContain(
      "v_vector_hash <> '2fe4b753fbc589fbadd75339ef9af9d8f5d218449439f86254deef769546270c'",
    );
    expect(unicodeBulkPOIdentity).toContain(
      'IF NOT (public.is_admin() OR public.is_sales_rep()) THEN',
    );
    expect(unicodeBulkPOIdentity).toContain(
      'FROM PUBLIC, anon, authenticated, service_role;',
    );
    expect(browserRetry).toContain(
      ".normalize('NFKC')\n    .toLowerCase()\n    .normalize('NFKC')",
    );
    expect(browserRetry).toContain('const HASHED_PENDING_KEY_PATTERN = /^h1:[a-f0-9]{16}$/;');
    expect(browserRetry).toContain('return value.trim();');
    expect(browserRetry).toContain('BULK_PO_DOCUMENT_CONTENT_CONFLICT');
    expect(browserRetry).toContain(
      'In Supplier POs, search by invoice reference or vendor, then edit it instead.',
    );
  });

  it('makes PostgreSQL the sole durable bulk-PO identity authority', () => {
    const adversarialSmoke = source(
      'scripts/smoke/smoke-adversarial-money-inventory-closeout.sql',
    );
    expect(serverAuthoritativeBulkPOIdentity).toContain(
      "v_payload->>'bulk_import_document' = 'true'",
    );
    expect(serverAuthoritativeBulkPOIdentity).toContain(
      'v_bulk_intent_key := v_expected_intent_key;',
    );
    expect(serverAuthoritativeBulkPOIdentity).not.toContain(
      "RAISE EXCEPTION 'BULK_PO_INTENT_IDENTITY_MISMATCH'",
    );
    expect(serverAuthoritativeBulkPOIdentity).toContain(
      "v_payload - 'bulk_import_intent_key' - 'bulk_import_document'",
    );
    expect(serverAuthoritativeBulkPOIdentity).toContain(
      'IF NOT (public.is_admin() OR public.is_sales_rep()) THEN',
    );
    expect(serverAuthoritativeBulkPOIdentity).toContain(
      'FROM PUBLIC, anon, authenticated, service_role;',
    );
    expect(adversarialSmoke).not.toContain("'bulk_import_document', true");
    expect(adversarialSmoke).toContain(
      "'bulk_import_intent_key', 'browser-value-is-not-authoritative'",
    );
    expect(serverDerivedBulkPOClaimPayload).toContain(
      "v_payload - 'bulk_import_document'",
    );
    expect(serverDerivedBulkPOClaimPayload).not.toContain(
      "v_payload->>'bulk_import_document' = 'true'",
    );
    expect(serverDerivedBulkPOClaimPayload).toContain(
      "'{bulk_import_intent_key}',\n          to_jsonb(v_bulk_intent_key)",
    );
    expect(serverDerivedBulkPOClaimPayload).not.toContain(
      "v_payload - 'bulk_import_intent_key' - 'bulk_import_document'",
    );
    expect(serverDerivedBulkPOClaimPayload.indexOf("'{bulk_import_intent_key}'"))
      .toBeLessThan(
        serverDerivedBulkPOClaimPayload.indexOf('_save_purchase_order_atomic_number_impl'),
      );
  });

  it('runs the deferred bulk PO fingerprint guard with its own locked-down privileges', () => {
    expect(secureBulkPOFingerprintTrigger).toContain(
      'CREATE OR REPLACE FUNCTION public._require_bulk_po_content_fingerprint()',
    );
    expect(secureBulkPOFingerprintTrigger).toContain(
      'LANGUAGE plpgsql\nSECURITY DEFINER\nSET search_path = public, pg_temp',
    );
    expect(secureBulkPOFingerprintTrigger).toContain(
      'FROM PUBLIC, anon, authenticated, service_role;',
    );
    expect(secureBulkPOFingerprintTrigger).toContain(
      't.tgdeferrable AND t.tginitdeferred',
    );
    expect(secureBulkPOFingerprintTrigger).toContain(
      "has_function_privilege('authenticated', 'public._require_bulk_po_content_fingerprint()', 'EXECUTE')",
    );
    const smoke = source('scripts/smoke/smoke-adversarial-money-inventory-closeout.sql');
    expect(smoke).toContain('SET LOCAL ROLE authenticated;');
    expect(smoke).toContain(
      'SET CONSTRAINTS require_bulk_po_content_fingerprint IMMEDIATE;',
    );
    expect(smoke).toContain("normalize('[SMOKE] Élan Bulk Intent Vendor', NFKC)");
  });

  it('keeps every revoked money and inventory table mutation behind an RPC', () => {
    const rpcOnlyTables = new Set([
      'purchase_orders',
      'purchase_order_items',
      'receiving_records',
      'vendor_bills',
      'vendor_payments',
      'prepay_credits',
      'prepay_applications',
    ]);
    const directMutations: string[] = [];
    // The AST check below only ever fires when a call receiver's SOURCE TEXT
    // contains `.from('<table>')` (or the double-quoted form). A receiver's text
    // is always a substring of its file's text, so a file without that literal
    // cannot produce a finding — skipping its TypeScript parse is exactly
    // equivalent, not a narrowing of what this test asserts. It matters because
    // parsing every file under src/ took ~1.5s alone and >22s under the full
    // parallel suite, blowing this test's timeout on a machine-load flake.
    const mutationLiterals = [...rpcOnlyTables].flatMap((table) => [
      `.from('${table}')`,
      `.from("${table}")`,
    ]);

    for (const path of sourceFiles('src')) {
      const contents = source(path);
      if (!mutationLiterals.some((literal) => contents.includes(literal))) continue;
      const ast = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ['insert', 'update', 'delete', 'upsert'].includes(node.expression.name.text)
        ) {
          const receiver = node.expression.expression.getText(ast);
          for (const table of rpcOnlyTables) {
            if (
              receiver.includes(`.from('${table}')`) ||
              receiver.includes(`.from("${table}")`)
            ) {
              directMutations.push(`${path}: ${node.getText(ast).slice(0, 160)}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }

    expect(directMutations).toEqual([]);
    // 60s: this test still reads every file under src/, and the suite runs 150
    // files in parallel against one disk. 20s was not enough headroom under load.
  }, 60_000);

  it('allows only explicit draft misc charges to bypass the order or blend source rule', () => {
    expect(money).toContain("<> 'misc_charge'");
    expect(money).toContain('MISC_CHARGE_MUST_START_DRAFT');
    expect(money).toContain('ORDERLESS_INVOICE_TYPE_LOCKED');
    expect(money).toMatch(
      /WHERE id = v_invoice_id\s+AND invoice_type = 'misc_charge'\s+AND order_id IS NULL\s+AND blend_ticket_id IS NULL/,
    );
    expect(money).toContain('Invoices must link to an order or blend ticket');

    const invoiceDetail = source('src/pages/InvoiceDetail.tsx');
    expect(invoiceDetail).toContain('isOrderlessMiscCharge');
    expect(invoiceDetail).toContain('disabled={isInvoiceTypeLocked}');
  });

  it('requires penny-exact prepay splits without disabling the vetted manual allocation workspace', () => {
    expect(money).toContain('PREPAY_SPLIT_TOTAL_MISMATCH');
    expect(money).toContain('p_idempotency_key text DEFAULT NULL::text, p_expected_total_cents bigint DEFAULT NULL::bigint');
    expect(money).toContain('v_expected_total_cents := COALESCE(p_expected_total_cents, v_declared_split_total)');
    expect(money).toContain('create_prepay_check_splits(uuid, text, jsonb, uuid, text, bigint)');
    expect(money).not.toContain('p_splits jsonb, p_expected_total_cents bigint, p_performed_by uuid');
    expect(money).not.toContain('CREATE OR REPLACE FUNCTION public.batch_apply_prepayments');

    const prepayUi = source('src/components/prepay/PrepaymentManagerPanel.tsx');
    const workspace = source('src/components/prepay/PrepayWorkspacePanel.tsx');
    expect(prepayUi).toContain('if (splitTotal !== totalCents)');
    expect(prepayUi).toContain('p_expected_total_cents: request.totalCents');
    expect(prepayUi).not.toContain('Math.abs(splitTotal - totalCents) > 1');
    expect(workspace).toContain("supabase.rpc('batch_apply_prepayments'");
  });

  it('shows authoritative stock and review flags instead of a ledger-derived current balance', () => {
    const ledger = source('src/components/inventory/TransactionLedgerModal.tsx');
    expect(ledger).toContain("supabase.rpc('get_inventory_position')");
    expect(ledger).toContain('Review required');
    expect(ledger).toContain('On floor:');
    expect(ledger).not.toContain('Current balance:');
    expect(ledger).not.toContain('computeRunningBalance');
  });
});
