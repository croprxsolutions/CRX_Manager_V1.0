-- #3577. Read only. Candidate list for review before rollout. Conservative superset, including accepted bookings with orders. A mixed booking alone
-- is not proof of an error. Never release stock from this report.
BEGIN READ ONLY;
WITH draws AS (
  SELECT quote_id, product_id, sum(quantity_drawn) AS drawn
  FROM (
    SELECT quote_id, product_id, quantity_drawn FROM public.quote_product_draws
    UNION ALL
    SELECT quote_id, product_id, quantity_drawn FROM public.job_product_draws
  ) d GROUP BY quote_id, product_id HAVING sum(quantity_drawn) > 0
), mixed AS (
  SELECT q.id, q.quote_number, d.product_id, d.drawn,
         sum(i.total_units_needed) FILTER (WHERE s.confidence = 'firm') AS firm,
         sum(i.total_units_needed) FILTER (WHERE s.confidence = 'maybe') AS maybe,
         sum(i.total_units_needed) FILTER (WHERE s.confidence IS NULL) AS just_quoting
  FROM draws d
  JOIN public.quotes q ON q.id = d.quote_id
  JOIN public.quote_items i ON i.quote_id = d.quote_id AND i.product_id = d.product_id
  JOIN public.quote_sections s ON s.id = i.section_id AND s.quote_id = q.id
  WHERE q.deleted_at IS NULL AND (q.status IN ('sent', 'revised', 'accepted') OR (q.status = 'draft' AND q.is_planned IS TRUE)) AND i.total_units_needed > 0
  GROUP BY q.id, q.quote_number, d.product_id, d.drawn
  HAVING bool_or(s.confidence IS NULL) AND bool_or(s.confidence = 'firm')
)
SELECT m.quote_number, p.product_name, m.firm, coalesce(m.maybe, 0) AS maybe, m.just_quoting, m.drawn,
       h.quantity AS current_hold, h.expires_at, m.id AS quote_id, m.product_id
FROM mixed m
JOIN public.products p ON p.id = m.product_id
LEFT JOIN public.inventory_holds h ON h.source_id = m.id AND h.product_id = m.product_id
                                AND h.hold_type = 'crop_program' AND h.is_active
ORDER BY m.id, m.product_id, h.expires_at, h.id;
ROLLBACK;
