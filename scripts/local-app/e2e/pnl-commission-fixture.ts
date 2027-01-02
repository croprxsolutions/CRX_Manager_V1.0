/**
 * Invented sales for the P&L commission detail, made through the app's own database functions on the local test copy:
 * ordered, delivered, billed, returned, credited and voided. Needs 20270509130000.
 */
import { randomUUID } from 'node:crypto';
import { localSql } from './local-db';

const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const STEP = 'SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;';

export function pnlCommissionFixture(adminEmail: string) {
  const tag = randomUUID().slice(0, 8);
  const [farm, product, rep] = [randomUUID(), randomUUID(), randomUUID()];
  const repName = `Invented Rep ${tag}`;
  const admin = localSql(`SELECT id FROM public.profiles WHERE lower(email) = lower(${q(adminEmail)}) AND role = 'admin' AND is_active;`);
  if (!/^[0-9a-f-]{36}$/.test(admin)) throw new Error('The local admin is missing.');
  const asAdmin = (sql: string) => localSql(`BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${admin}","role":"authenticated"}', true) \\g /dev/null
    SELECT set_config('request.jwt.claim.sub', '${admin}', true) \\g /dev/null
    ${sql}
    COMMIT;`);

  localSql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${rep}', 'pnl-rep-${tag}@fixture.example.test', '{"full_name":"${repName}","role":"sales_rep"}'::jsonb);
    BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, assigned_tier, standing_discount_pct, default_commission_split) VALUES ('${farm}', 'Invented P&L Farm ${tag}', true, 1, 0,
      jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', '${repName}', 'recipient_user_id', '${rep}', 'percentage', 100))));
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, container_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${product}', 'Invented P&L Herbicide ${tag}', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 6.96, 7.91, 7.91, 7.91, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${product}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    COMMIT;`);

  /** Orders, delivers and bills it whole, on `day` (today when left out). */
  function sell(key: string, quantity: number, price: number, day?: string) {
    const order = asAdmin(`SELECT public.create_direct_order('${farm}', (now() AT TIME ZONE 'America/Chicago')::date, 'Invented ${key}', NULL,
      jsonb_build_array(jsonb_build_object('product_id', '${product}', 'product_name', 'Invented P&L Herbicide', 'quantity', ${quantity},
        'price_per_unit', ${price}, 'unit_cost', 6.96, 'unit_size', 'Gal')), '${admin}', 'pnl-order-${key}-${tag}') ->> 'order_id';`);
    asAdmin(`DO $s$
      DECLARE v_d uuid; v_inv uuid;
      BEGIN
        INSERT INTO public.deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
          VALUES ('PNL-${key}-${tag}', '${order}', '${farm}', 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, '${admin}') RETURNING id INTO v_d;
        INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
          SELECT v_d, oi.id, oi.product_id, ${quantity}, 'Gal' FROM public.order_items oi WHERE oi.order_id = '${order}';
        PERFORM public.confirm_delivery(v_d, '${admin}', 'pnl-confirm-${key}-${tag}');
        PERFORM public.complete_delivery(v_d, 'No proof — recorded by office', '${admin}', NULL, NULL, NULL, 'pnl-complete-${key}-${tag}', NULL, 'no_proof', 'Invented data');
        ${STEP}
        IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE delivery_id = v_d AND invoice_type <> 'credit_memo') THEN
          PERFORM public.create_invoice_for_unbilled_delivery(v_d, '${admin}', 'pnl-invoice-${key}-${tag}');
          ${STEP}
        END IF;
        SELECT id INTO v_inv FROM public.invoices WHERE delivery_id = v_d AND status = 'draft';
        ${day ? `UPDATE public.invoices SET invoice_date = '${day}', due_date = DATE '${day}' + 30 WHERE id = v_inv;` : ''}
        PERFORM public.post_invoice(v_inv, public._invoice_post_version(v_inv), 'pnl-post-${key}-${tag}');
        ${STEP}
      END $s$;`);
    return order;
  }
  /** Returns and credits some of it today. Gives the credit memo. */
  function giveBack(order: string, key: string, quantity: number) {
    asAdmin(`DO $s$
      DECLARE v_r uuid;
      BEGIN
        v_r := (public.create_return(jsonb_build_object('customer_id', '${farm}', 'order_id', '${order}', 'reason', 'damaged'),
          (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', ${quantity}, 'condition', 'unopened', 'restock', false))
             FROM public.order_items oi WHERE oi.order_id = '${order}'), 'pnl-ret-${key}-${tag}') ->> 'return_id')::uuid;
        ${STEP}
        PERFORM public.approve_return(v_r, '${admin}', 'pnl-ap-${key}-${tag}'); ${STEP}
        PERFORM public.receive_return(v_r, '${admin}', 'pnl-rc-${key}-${tag}'); ${STEP}
        PERFORM public.issue_return_credit(v_r, '${admin}', 'pnl-ic-${key}-${tag}'); ${STEP}
      END $s$;`);
    return localSql(`SELECT credit_invoice_id FROM public.returns WHERE order_id = '${order}' ORDER BY created_at DESC, id LIMIT 1;`);
  }
  const voidCredit = (memo: string, key: string) => asAdmin(`SELECT public.void_invoice('${memo}', 'Invented: credited in error', 'pnl-void-${key}-${tag}') \\g /dev/null
    ${STEP}`);
  const orderNumber = (order: string) => localSql(`SELECT order_number FROM public.orders WHERE id = '${order}';`);
  const invoiceNumber = (order: string) => localSql(`SELECT invoice_number FROM public.invoices WHERE order_id = '${order}' AND invoice_type = 'chemical_sale' AND status = 'posted';`);
  /** What the detail answers the admin: [earned, adjustments, net] in cents. */
  const figures = (start: string, end: string) => JSON.parse(asAdmin(`SET LOCAL ROLE authenticated;
    SELECT jsonb_build_array(d -> 'earned_cents', d -> 'adjustment_cents', d -> 'net_cents') FROM public.get_pnl_commission_detail('${start}', '${end}') d;`)) as number[];
  return { repName, sell, giveBack, voidCredit, orderNumber, invoiceNumber, figures };
}

/** A calendar day in the business's time zone. */
export const businessDay = (expression = "(now() AT TIME ZONE 'America/Chicago')::date") => localSql(`SELECT (${expression})::date::text;`);
