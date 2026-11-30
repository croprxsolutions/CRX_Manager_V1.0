-- READ ONLY. The before/after list for <stamp>_booking_confidence_switch_on (Sol 45): every open
-- booking whose active booking hold of a product would drop when the switch-on applies, per grower,
-- booking and product: hold now, hold after, and why. Run it on the database about to get the
-- switch-on, BEFORE the apply (staging: Taha's test data; live: read-only at apply time, Taha told
-- first). Either way:
--   psql "$DB_URL" -X -A -F ' | ' -v ON_ERROR_STOP=1 -f scripts/smoke/booking-confidence-hold-drops.sql
-- or paste it into the SQL editor (it is one read-only transaction that writes nothing).
-- No rows above DROP_LIST_MD5 (count 0): the switch-on applies as is.
-- Rows: show the owner that exact list. After "I approve", the approval migration made from
-- scripts/smoke/booking-confidence-drops-approval.template.sql records the md5 and database id on the
-- DROP_LIST_MD5 row, stamped before the switch-on. The switch-on recomputes the list from the real holds and
-- refuses any other md5.
-- It repeats the migration's rules: Likely -> Maybe; a blank section of a sent or revised booking
-- with something owed (judged in the holds' draw order) -> Firm (Planned on) or Maybe; holds =
-- booked minus drawn on Firm lines of sent or revised bookings; a job draw comes off its own
-- section first, every other draw off Maybe and blank lines first, latest-needed first, undated last.
BEGIN READ ONLY;
WITH oq AS (
  SELECT q.id, q.quote_number, q.customer_id, q.status, q.is_planned
    FROM public.quotes q
   WHERE q.deleted_at IS NULL AND q.status IN ('draft', 'sent', 'revised')
),
li AS (
  SELECT qi.quote_id, qi.id AS item_id, qi.section_id, qi.product_id, qs.needed_by_date,
         COALESCE(qs.sort_order, 0) AS s_sort, COALESCE(qi.sort_order, 0) AS i_sort, qi.total_units_needed AS qty,
         CASE qs.confidence WHEN 'likely' THEN 'maybe' ELSE qs.confidence END AS lvl0
    FROM oq
    JOIN public.quote_items qi ON qi.quote_id = oq.id
    JOIN public.quote_sections qs ON qs.id = qi.section_id
   WHERE qi.product_id IS NOT NULL AND qi.total_units_needed > 0
),
jd AS (
  SELECT d.quote_id, j.quote_section_id AS section_id, d.product_id, SUM(d.quantity_drawn) AS drawn
    FROM public.job_product_draws d
    JOIN oq ON oq.id = d.quote_id
    JOIN public.jobs j ON j.id = d.job_id
    JOIN public.quote_sections s ON s.id = j.quote_section_id AND s.quote_id = d.quote_id
   GROUP BY 1, 2, 3
),
dt AS (
  SELECT x.quote_id, x.product_id, SUM(x.q) AS total
    FROM (SELECT d.quote_id, d.product_id, COALESCE(d.quantity_drawn, 0) AS q FROM public.quote_product_draws d JOIN oq ON oq.id = d.quote_id
          UNION ALL
          SELECT d.quote_id, d.product_id, COALESCE(d.quantity_drawn, 0) FROM public.job_product_draws d JOIN oq ON oq.id = d.quote_id) x
   GROUP BY 1, 2
),
s1 AS (
  SELECT li.*,
         li.qty - LEAST(li.qty, GREATEST(0, COALESCE(jd.drawn, 0)
           - (SUM(li.qty) OVER (PARTITION BY li.quote_id, li.section_id, li.product_id ORDER BY li.i_sort, li.item_id
                                ROWS UNBOUNDED PRECEDING) - li.qty))) AS rem1
    FROM li LEFT JOIN jd ON jd.quote_id = li.quote_id AND jd.section_id = li.section_id AND jd.product_id = li.product_id
),
s2 AS (
  SELECT s1.*, GREATEST(COALESCE(dt.total, 0) - SUM(s1.qty - s1.rem1) OVER (PARTITION BY s1.quote_id, s1.product_id), 0) AS pool
    FROM s1 LEFT JOIN dt ON dt.quote_id = s1.quote_id AND dt.product_id = s1.product_id
),
-- The switch-on: owed is judged in the holds' draw order with the levels before it (Maybe and blank first).
owed AS (
  SELECT DISTINCT u.section_id
    FROM (SELECT s2.section_id,
                 s2.rem1 - LEAST(s2.rem1, GREATEST(0, s2.pool
                   - (SUM(s2.rem1) OVER (PARTITION BY s2.quote_id, s2.product_id
                                         ORDER BY (s2.lvl0 IS NOT DISTINCT FROM 'firm'), s2.needed_by_date DESC NULLS LAST, s2.s_sort DESC,
                                                  s2.i_sort DESC, s2.item_id DESC
                                         ROWS UNBOUNDED PRECEDING) - s2.rem1))) AS remaining
            FROM s2) u
   WHERE u.remaining > 0
),
lv AS (
  SELECT s2.*, oq.status, COALESCE(s2.lvl0, CASE WHEN oq.status IN ('sent', 'revised') AND o.section_id IS NOT NULL
                                                 THEN CASE WHEN oq.is_planned THEN 'firm' ELSE 'maybe' END END) AS lvl
    FROM s2 JOIN oq ON oq.id = s2.quote_id LEFT JOIN owed o ON o.section_id = s2.section_id
),
rem AS (
  SELECT lv.*,
         lv.rem1 - LEAST(lv.rem1, GREATEST(0, lv.pool
           - (SUM(lv.rem1) OVER (PARTITION BY lv.quote_id, lv.product_id
                                 ORDER BY (lv.lvl IS NOT DISTINCT FROM 'firm'), lv.needed_by_date DESC NULLS LAST, lv.s_sort DESC,
                                          lv.i_sort DESC, lv.item_id DESC
                                 ROWS UNBOUNDED PRECEDING) - lv.rem1))) AS remaining
    FROM lv
),
after_holds AS (
  SELECT quote_id, product_id, SUM(remaining) AS qty
    FROM rem WHERE status IN ('sent', 'revised') AND lvl = 'firm' AND remaining > 0
   GROUP BY 1, 2
),
before_holds AS (
  SELECT h.source_id AS quote_id, h.product_id, SUM(h.quantity) AS qty
    FROM public.inventory_holds h JOIN oq ON oq.id = h.source_id
   WHERE h.is_active AND h.hold_type = 'crop_program'
   GROUP BY 1, 2
),
drop_list AS (
  SELECT b.quote_id, oq.customer_id, b.product_id, b.qty AS before_qty, COALESCE(a.qty, 0) AS after_qty,
       CASE WHEN oq.status = 'draft' THEN 'draft: holds nothing until sent'
            ELSE 'not Firm: ' || (SELECT string_agg(DISTINCT CASE r.lvl WHEN 'maybe' THEN 'Maybe' WHEN 'firm' THEN 'Firm (drawn)' ELSE 'Just quoting' END, ', ')
                                    FROM rem r WHERE r.quote_id = b.quote_id AND r.product_id = b.product_id) END AS why,
       (SELECT string_agg(DISTINCT qs.section_name || ' = ' || COALESCE(r.lvl, 'Just quoting'), '; ')
          FROM rem r JOIN public.quote_sections qs ON qs.id = r.section_id
         WHERE r.quote_id = b.quote_id AND r.product_id = b.product_id) AS lines,
       c.farm_name AS grower, oq.quote_number AS booking, p.product_name AS product
  FROM before_holds b
  JOIN oq ON oq.id = b.quote_id
  LEFT JOIN after_holds a ON a.quote_id = b.quote_id AND a.product_id = b.product_id
  LEFT JOIN public.customers c ON c.id = oq.customer_id
  LEFT JOIN public.products p ON p.id = b.product_id
 WHERE COALESCE(a.qty, 0) < b.qty
)
-- grower | booking | product | hold now | hold after | why | lines; the last row: DROP_LIST_MD5 | rows | md5 | database id.
SELECT grower, booking, product, hold_now, hold_after, why, lines
  FROM (SELECT 0 AS ord, grower, booking, product, trim_scale(before_qty)::text AS hold_now,
               trim_scale(after_qty)::text AS hold_after, why, lines
          FROM drop_list
        UNION ALL
        SELECT 1, 'DROP_LIST_MD5', count(*)::text,
               md5(COALESCE(string_agg(quote_id::text || ':' || COALESCE(customer_id::text, '') || ':' || product_id::text || ':' || trim_scale(before_qty)::text
                                       || ':' || trim_scale(after_qty)::text, ',' ORDER BY quote_id, product_id), '')),
               (SELECT system_identifier::text FROM pg_control_system()), NULL, NULL, NULL
          FROM drop_list) u
 ORDER BY ord, grower, booking, product;
ROLLBACK;
