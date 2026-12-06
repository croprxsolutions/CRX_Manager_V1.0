"""Writes reconcile.sql: read-only check of the committed Wells Jan 2027 load (v9).

Columns: verdict | load_running | found | matched | problems | receipts_valid | foreign_keys | mapping
verdict: COMMITTED (all 191 exact, receipts exact, nothing foreign), NOT_APPLIED (no product, parent or receipt of the
load exists), WAIT (a load session is still open), STOP (anything else: investigate by hand, never re-run).
Use it within the hour after the apply: receipts expire after a day and later edits (pricing) change the products.
Lost reply (decision L8): run it, wait 5 minutes, run it again; act only if both say the same COMMITTED or NOT_APPLIED.
"""
import csv, io, json, pathlib
D = pathlib.Path(__file__).parent
raw = (D / 'MANIFEST.csv').read_bytes()
hdr = next(csv.reader(io.StringIO(raw.decode('utf-8'), newline='')))
assert len(hdr) == len(set(hdr)), 'repeated MANIFEST.csv column'
rows = list(csv.DictReader(io.StringIO(raw.decode('utf-8'), newline='')))
assert len(rows) == 191 and sorted(int(r['row_id']) for r in rows) == list(range(1, 192))
targets = {t['id']: t for t in json.loads((D / 'TARGETS.json').read_text(encoding='utf-8'))}
ACTOR = '22c1fc50-4d2a-4baa-8ff8-341c0c7edd4f'
VENDOR = 'c5d1c6b1-645c-475d-a6d3-d03ec2960337'
PRICE_COLS = ['current_cost', 'tier1_price', 'tier2_price', 'tier3_price', 'tier1_margin', 'tier2_margin', 'tier3_margin',
              'tier1_gross_margin', 'tier2_gross_margin', 'tier3_gross_margin']
PER_ACRE_COLS = ['tier1_price_per_acre', 'tier2_price_per_acre', 'tier3_price_per_acre']
# Same list as build_load_sql.py TARGET_FIELDS, minus parent_version (checked separately).
TARGET_FIELDS = ['name', 'category', 'product_form', 'is_active', 'rate_per_acre', 'rate_unit', 'suggested_rate',
                 'use_timings', 'generic_epa_registration', 'formulation_type', 'safener', 'nickname', 'rate_source',
                 'rate_source_event_id']
assert all(set(TARGET_FIELDS) <= set(t) for t in targets.values())
q = lambda s: "'" + s.replace("'", "''") + "'"
n = lambda s: q(s) if s else 'NULL'
arr = lambda xs: 'ARRAY[' + ','.join(q(x) for x in xs) + ']::text[]'
# Position of each row within its parent, in write order: the parent_version its writer returned.
seq, per_parent = {}, {}
for r in sorted(rows, key=lambda r: int(r['row_id'])):
    k = r['parent_id'] if r['action'] == 'add_existing' else 'g:' + r['group_key']
    per_parent[k] = per_parent.get(k, 0) + 1
    seq[r['row_id']] = per_parent[k]
vals = []
for r in rows:
    pid = r['parent_id'] if r['action'] == 'add_existing' else None
    assert pid is None or pid in targets
    assert r['is_rup'] in ('true', 'false')
    base = targets[pid]['parent_version'] if pid else 0
    k = pid if pid else 'g:' + r['group_key']
    vals.append(f"({int(r['row_id'])},{q(r['action'])},{q(r['product_name'])},{q(r['size_role'])},{q(r['parent'])},"
                f"{n(r['group_key'])},{q(pid) + '::uuid' if pid else 'NULL::uuid'},"
                f"{q(r['inventory_unit'])},{q(r['container_size'])}::numeric,{n(r['container_type'])},{q(r['category'])},"
                f"{q(r['product_form'])},{q(r['vendor'])},{n(r['manufacturer'])},{n(r['notes'])},{r['is_rup']},"
                f"{base + seq[r['row_id']]},{base + per_parent[k]})")
body = ',\n'.join(vals)
t_json = json.dumps({i: {f: t[f] for f in TARGET_FIELDS} for i, t in targets.items()}, sort_keys=True, ensure_ascii=False)
assert '$t$' not in t_json
tv_body = ', '.join(f"({q(i)}::uuid, {int(t['parent_version'])})" for i, t in sorted(targets.items()))
new_parent_names = sorted({r['parent'] for r in rows if r['action'] == 'create'})
SNAPSHOT_KEYS = sorted(['category', 'epa_registration', 'pricing_version', 'product_id', 'product_name', 'rate_per_acre',
                        'rate_unit', 'suggested_rate', 'tier1_price_per_acre', 'tier2_price_per_acre', 'tier3_price_per_acre',
                        'use_timings'])  # same list as build_load_sql.py
# A candidate event for this row; CASE guards the JSON shape so an odd legacy event cannot make the query error.
EVENT_MATCH = (f"e.parent_id = mm.parent_id AND e.changed_by = '{ACTOR}'"
               " AND e.event_type = CASE WHEN m.action = 'create' THEN 'created' ELSE 'size_added' END"
               " AND (CASE WHEN jsonb_typeof(e.affected) = 'array'"
               " THEN jsonb_array_length(e.affected) = 1 AND e.affected->0->>'product_id' = p.id::text ELSE false END)")
# Its snapshots describe this product: exact key sets, ids, name, empty prices, per-acre as stored (before: empty or 0).
EVENT_CONTENT = ("(CASE WHEN jsonb_typeof(e.affected->0->'before') = 'object' AND jsonb_typeof(e.affected->0->'after') = 'object' THEN"
                 f" (SELECT array_agg(k ORDER BY k COLLATE \"C\") FROM jsonb_object_keys(e.affected->0->'before') k) = {arr(SNAPSHOT_KEYS)}"
                 f" AND (SELECT array_agg(k ORDER BY k COLLATE \"C\") FROM jsonb_object_keys(e.affected->0->'after') k) = {arr(SNAPSHOT_KEYS)}"
                 " AND e.affected->0->'before'->>'product_id' = p.id::text AND e.affected->0->'after'->>'product_id' = p.id::text"
                 " AND e.affected->0->'after'->>'product_name' = p.product_name"
                 " AND e.affected->0->'before'->>'product_name' = p.product_name"
                 " AND e.affected->0->'after'->>'category' = p.category"
                 " AND e.affected->0->'after'->'use_timings' = to_jsonb(p.use_timings)"
                 " AND e.affected->0->'after'->>'epa_registration' IS NOT DISTINCT FROM p.epa_registration"
                 " AND e.affected->0->'after'->>'rate_unit' IS NOT DISTINCT FROM p.rate_unit"
                 " AND e.affected->0->'after'->>'suggested_rate' IS NOT DISTINCT FROM p.suggested_rate"
                 " AND e.affected->0->'after'->'pricing_version' = to_jsonb(p.pricing_version)"
                 f" AND e.affected->0->'before'->'pricing_version' = to_jsonb(p.pricing_version - (CASE WHEN m.action = 'add_existing' AND p.rate_per_acre IS NOT NULL THEN 1 ELSE 0 END))"
                 " AND jsonb_typeof(e.after_values) = 'object' AND e.after_values->>'name' = pp.name"
                 " AND e.after_values->>'category' = pp.category AND e.after_values->>'product_form' = pp.product_form"
                 " AND e.after_values->'is_active' = 'true'::jsonb AND e.after_values->'parent_version' = to_jsonb(m.resp_version)"
                 # Numeric text, a number or null before any cast (the writers store rates as text), so odd contents give STOP, never a query error.
                 f" AND NOT EXISTS (SELECT 1 FROM unnest({arr(PER_ACRE_COLS + ['rate_per_acre'])}) k WHERE"
                 " NOT coalesce(((e.affected->0->'after'->k) #>> '{}') ~ '^-?[0-9]{1,12}([.][0-9]{1,6})?$', true) OR NOT coalesce(((e.affected->0->'before'->k) #>> '{}') ~ '^-?[0-9]{1,12}([.][0-9]{1,6})?$', true))"
                 f" AND NOT EXISTS (SELECT 1 FROM unnest({arr(PER_ACRE_COLS)}) k WHERE"
                 " CASE WHEN coalesce(((e.affected->0->'after'->k) #>> '{}') ~ '^-?[0-9]{1,12}([.][0-9]{1,6})?$', true) AND coalesce(((e.affected->0->'before'->k) #>> '{}') ~ '^-?[0-9]{1,12}([.][0-9]{1,6})?$', true) THEN"
                 " (e.affected->0->'after'->>k)::numeric IS DISTINCT FROM (to_jsonb(p)->>k)::numeric"
                 " OR coalesce((e.affected->0->'before'->>k)::numeric, 0) <> 0 ELSE true END)"
                 " AND CASE WHEN coalesce(((e.affected->0->'after'->'rate_per_acre') #>> '{}') ~ '^-?[0-9]{1,12}([.][0-9]{1,6})?$', true)"
                 " THEN (e.affected->0->'after'->>'rate_per_acre')::numeric IS NOT DISTINCT FROM p.rate_per_acre ELSE false END"
                 " ELSE false END)")  # the exact key sets already exclude any price key
sql = f"""-- Read-only reconciliation for the Wells Ag Jan 2027 load (v9). Run it through run_prod.sh on a new connection.
BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED READ ONLY;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '10s';
-- Expect right after the apply: COMMITTED|f|191|191|[]|191|0|<mapping>. See build_reconcile_sql.py for the lost-reply rule.
WITH m(row_id, action, product_name, size_role, parent_name, group_key, parent_id, inventory_unit, container_size,
       container_type, category, product_form, vendor, manufacturer, notes, is_rup, resp_version, final_version) AS (VALUES
{body}),
t AS (SELECT key::uuid AS id, value AS v FROM jsonb_each($t${t_json}$t$::jsonb)),
tv(id, v) AS (VALUES {tv_body}),
c0 AS (
  SELECT m.row_id, p.id AS product_id, mm.parent_id,
    (SELECT count(*) FROM public.product_parent_events e WHERE {EVENT_MATCH}) AS event_count,
    (SELECT count(*) FROM public.product_parent_events e WHERE {EVENT_MATCH} AND {EVENT_CONTENT}) AS event_exact,
    (SELECT min(e.id) FROM public.product_parent_events e WHERE {EVENT_MATCH}) AS event_id,
    (SELECT count(*) FROM public.products x WHERE lower(btrim(x.product_name)) = lower(btrim(m.product_name))) AS same_name,
    (p.product_name = m.product_name AND p.is_active AND p.inventory_unit = m.inventory_unit AND p.container_unit = m.inventory_unit AND p.unit_size = m.inventory_unit
     AND p.container_size = m.container_size AND p.container_type IS NOT DISTINCT FROM m.container_type
     AND p.category = m.category AND p.product_form = m.product_form AND p.vendor = m.vendor
     AND p.manufacturer IS NOT DISTINCT FROM m.manufacturer AND p.notes IS NOT DISTINCT FROM m.notes AND p.is_rup = m.is_rup
     AND NOT EXISTS (SELECT 1 FROM jsonb_each(to_jsonb(p)) kv WHERE kv.key = ANY({arr(PRICE_COLS)}) AND kv.value <> 'null'::jsonb)
     AND NOT EXISTS (SELECT 1 FROM unnest({arr(PER_ACRE_COLS)}) k WHERE ((to_jsonb(p)->>k)::numeric
           IS NOT DISTINCT FROM CASE WHEN p.rate_per_acre IS NULL THEN NULL ELSE 0 END) IS NOT TRUE)
     -- The writers' own setup receipt and the starting weight state.
     AND (SELECT count(*) FROM public.idempotency_keys k2 WHERE left(k2.idempotency_key, 20) = 'product_parent_size:'
           AND strpos(k2.result::text, p.id::text) > 0) = 1
     AND EXISTS (SELECT 1 FROM public.idempotency_keys k2 WHERE left(k2.idempotency_key, 20) = 'product_parent_size:'
           AND CASE WHEN jsonb_typeof(k2.result->'response'->'rows') = 'array' THEN jsonb_array_length(k2.result->'response'->'rows') = 1 ELSE false END
           AND k2.result->'response'->'rows'->0->>'product_id' = p.id::text AND k2.operation = 'apply_product_setup'
           AND k2.result->>'actor_id' = '{ACTOR}' AND k2.result->'response'->'inserted_count' = '1'::jsonb
           AND k2.result->'response'->'rows'->0->>'product_name' = p.product_name AND k2.expires_at > now())
     AND EXISTS (SELECT 1 FROM public.product_size_net_weight_state w WHERE w.product_id = p.id
           AND (to_jsonb(w) - 'product_id') = '{{"pack_generation": 0, "member_generation": 1, "net_weight_version": 0}}'::jsonb)
     AND p.pricing_version = 1 + (CASE WHEN m.action = 'add_existing' AND p.rate_per_acre IS NOT NULL THEN 1 ELSE 0 END)
     -- History: one empty 'created' line; 'parent_copy' lines only on existing parents, one per copied field.
     AND (SELECT count(*) FROM public.product_change_history h WHERE h.product_id = p.id AND h.change_type = 'created'
           AND h.changed_by = '{ACTOR}' AND h.field_name IS NULL AND h.old_value IS NULL AND h.new_value IS NULL) = 1
     AND NOT EXISTS (SELECT 1 FROM public.product_change_history h WHERE h.product_id = p.id
           AND (h.changed_by IS DISTINCT FROM '{ACTOR}' OR (h.change_type IN ('created', 'parent_copy')) IS NOT TRUE))
     AND (SELECT count(DISTINCT h.field_name) FILTER (WHERE h.field_name IN ('rate_unit', 'rate_per_acre', 'use_timing', 'suggested_rate'))
                 = count(*) FROM public.product_change_history h WHERE h.product_id = p.id AND h.change_type = 'parent_copy')
     AND (SELECT count(*) FROM public.product_change_history h WHERE h.product_id = p.id AND h.change_type = 'parent_copy')
         = CASE WHEN m.action <> 'add_existing' THEN 0 ELSE (p.rate_unit IS NOT NULL)::int + (p.rate_per_acre IS NOT NULL)::int
                + (p.use_timing IS NOT NULL)::int + (p.suggested_rate IS NOT NULL)::int END
     AND NOT EXISTS (SELECT 1 FROM public.product_change_history h WHERE h.product_id = p.id AND h.change_type = 'parent_copy'
           AND (h.old_value IS NOT NULL OR h.parent_event_id IS DISTINCT FROM (SELECT min(e.id) FROM public.product_parent_events e WHERE e.parent_id = pp.id
                AND e.event_type = 'size_added' AND e.affected->0->>'product_id' = p.id::text)
                OR (CASE h.field_name WHEN 'rate_per_acre' THEN (CASE WHEN h.new_value ~ '^-?[0-9]{{1,12}}([.][0-9]{{1,6}})?$' THEN h.new_value::numeric = p.rate_per_acre ELSE false END)
                    ELSE h.new_value = to_jsonb(p)->>h.field_name END) IS NOT TRUE))
     AND (SELECT count(*) FILTER (WHERE change_type = 'created') FROM public.product_change_history h WHERE h.product_id = p.id) = 1
     AND NOT EXISTS (SELECT 1 FROM public.cost_history ch WHERE ch.product_id = p.id AND (ch.changed_by IS DISTINCT FROM '{ACTOR}'
           OR ch.new_pricing_version IS DISTINCT FROM p.pricing_version OR ch.new_rate_per_acre IS DISTINCT FROM p.rate_per_acre
           OR ch.new_rate_unit IS DISTINCT FROM p.rate_unit OR ch.old_rate_per_acre IS NOT NULL OR ch.new_cost IS NOT NULL
           OR ch.new_tier1_price IS NOT NULL OR ch.new_tier2_price IS NOT NULL OR ch.new_tier3_price IS NOT NULL))
     AND (SELECT count(*) FROM public.cost_history ch WHERE ch.product_id = p.id) = (CASE WHEN m.action = 'add_existing' AND p.rate_per_acre IS NOT NULL THEN 1 ELSE 0 END)
     -- Label fields inherited from the parent, as the writers copy them.
     AND p.epa_registration IS NOT DISTINCT FROM pp.generic_epa_registration
     AND p.use_timings IS NOT DISTINCT FROM pp.use_timings
     AND p.rate_per_acre IS NOT DISTINCT FROM pp.rate_per_acre
     AND p.suggested_rate IS NOT DISTINCT FROM pp.suggested_rate
     AND p.rate_unit IS NOT DISTINCT FROM CASE WHEN p.product_form IN ('seed', 'each') THEN p.inventory_unit ELSE pp.rate_unit END
     AND (SELECT count(*) FROM public.product_parent_members x WHERE x.product_id = p.id) = 1
     AND mm.size_role = m.size_role AND mm.added_by = '{ACTOR}' AND mm.fill_source_product_id IS NULL
     AND pp.is_active AND pp.name = m.parent_name AND p.category = pp.category AND p.product_form = pp.product_form
     AND pp.parent_version = m.final_version AND pp.updated_by = '{ACTOR}'
     AND (CASE WHEN m.parent_id IS NOT NULL THEN pp.id = m.parent_id
               AND (SELECT bool_and((to_jsonb(pp)->f.key) IS NOT DISTINCT FROM f.value) FROM t, jsonb_each(t.v) f WHERE t.id = pp.id)
               AND EXISTS (SELECT 1 FROM public.products x JOIN public.product_parent_members xm ON xm.product_id = x.id
                            WHERE xm.parent_id = pp.id AND x.is_active AND x.id <> p.id AND x.use_timings = p.use_timings
                              AND x.use_timing IS NOT DISTINCT FROM p.use_timing
                              AND NOT EXISTS (SELECT 1 FROM m m3 WHERE m3.product_name = x.product_name))
          ELSE pp.created_by = '{ACTOR}' AND p.use_timing IS NULL AND p.epa_registration IS NULL
               AND pp.generic_epa_registration IS NULL AND pp.rate_per_acre IS NULL AND pp.rate_unit IS NULL
               AND pp.suggested_rate IS NULL AND pp.use_timings = '{{}}'::text[]
               AND pp.formulation_type IS NULL AND pp.safener IS NULL AND pp.nickname IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM public.product_parent_members x JOIN public.products xp ON xp.id = x.product_id
                  WHERE x.parent_id = pp.id AND NOT EXISTS (SELECT 1 FROM m m2 WHERE m2.group_key = m.group_key
                                                              AND m2.product_name = xp.product_name)) END)
     AND (SELECT count(*) FROM public.product_supplier_links l WHERE l.product_id = p.id) = 1
     AND EXISTS (SELECT 1 FROM public.product_supplier_links l WHERE l.product_id = p.id AND l.vendor_id = '{VENDOR}'
                   AND l.is_active AND l.link_status = 'confirmed' AND l.is_preferred
                   AND l.created_by = '{ACTOR}' AND l.confirmed_by = '{ACTOR}'
                   AND l.confirmed_at = (SELECT k3.created_at FROM public.idempotency_keys k3 WHERE k3.idempotency_key = 'wells-jan2027:' || m.row_id))) AS ok
  FROM m LEFT JOIN public.products p ON lower(btrim(p.product_name)) = lower(btrim(m.product_name))
  LEFT JOIN public.product_parent_members mm ON mm.product_id = p.id
  LEFT JOIN public.product_parents pp ON pp.id = mm.parent_id),
-- One line per row; a row with duplicate matches keeps its best line, and same_name > 1 still flags it.
c AS (SELECT DISTINCT ON (row_id) * FROM c0 ORDER BY row_id, ok DESC NULLS LAST),
r AS (
  SELECT c.row_id FROM c JOIN m USING (row_id) JOIN public.idempotency_keys k ON k.idempotency_key = 'wells-jan2027:' || c.row_id
   WHERE k.expires_at > now()
     AND k.operation = CASE WHEN m.action = 'create' THEN 'create_product_with_parent' ELSE 'add_product_size' END
     AND k.result->>'actor_id' = '{ACTOR}' AND k.result->'response'->>'product_id' = c.product_id::text
     AND k.result->'response'->>'parent_id' = c.parent_id::text AND k.result->'response'->'event_id' = to_jsonb(c.event_id)
     AND CASE WHEN jsonb_typeof(k.result->'response') = 'object' THEN
           (SELECT array_agg(x ORDER BY x COLLATE "C") FROM jsonb_object_keys(k.result->'response') x)
           = ARRAY['event_id', 'parent_id', 'parent_version', 'product_id']::text[] ELSE false END
     AND k.result->'response'->'parent_version' = to_jsonb(m.resp_version)),
s AS (
  SELECT
    EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'wells-jan2027-load'
              AND pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle') AS load_running,
    count(*) FILTER (WHERE product_id IS NOT NULL) AS found,
    count(*) FILTER (WHERE good) AS matched,
    coalesce(jsonb_agg(row_id ORDER BY row_id) FILTER (WHERE NOT good), '[]') AS problems,
    (SELECT count(DISTINCT row_id) FROM r) AS receipts_valid,
    (SELECT count(*) FROM public.idempotency_keys k WHERE k.idempotency_key LIKE 'wells-jan2027:%'
        AND k.idempotency_key NOT IN (SELECT 'wells-jan2027:' || g FROM generate_series(1, 191) g)) AS foreign_keys,
    (SELECT count(*) FROM public.idempotency_keys k WHERE k.idempotency_key LIKE 'wells-jan2027:%') AS any_keys,
    (SELECT count(*) FROM public.idempotency_keys k WHERE left(k.idempotency_key, 20) = 'product_parent_size:'
        AND EXISTS (SELECT 1 FROM m WHERE strpos(lower(k.result::text), lower(m.product_name)) > 0)) AS any_setup,
    -- R18: any event that names a manifest product.
    (SELECT count(*) FROM public.product_parent_events e WHERE EXISTS (SELECT 1 FROM m
        WHERE strpos(lower(e.affected::text), lower(m.product_name)) > 0)) AS any_events,
    (SELECT count(*) FROM tv LEFT JOIN public.product_parents pp2 ON pp2.id = tv.id
      WHERE pp2.parent_version IS DISTINCT FROM tv.v
         OR EXISTS (SELECT 1 FROM t, jsonb_each(t.v) f WHERE t.id = tv.id AND (to_jsonb(pp2)->f.key) IS DISTINCT FROM f.value)) AS targets_moved,
    (SELECT count(*) FROM public.product_parents x WHERE lower(btrim(x.name)) = ANY(SELECT lower(btrim(u)) FROM unnest({arr(new_parent_names)}) u)) AS any_parents,
    -- Only verified rows carry ids; a row with a problem maps to nulls, never to an unverified id.
    jsonb_object_agg(row_id, CASE WHEN good THEN jsonb_build_object('product_id', product_id, 'parent_id', parent_id, 'event_id', event_id)
                                  ELSE jsonb_build_object('product_id', NULL, 'parent_id', NULL, 'event_id', NULL) END
                     ORDER BY row_id) AS mapping
  FROM (SELECT *, coalesce(ok AND same_name = 1 AND event_count = 1 AND event_exact = 1, false)
                  AND row_id IN (SELECT row_id FROM r) AS good FROM c) cg)
SELECT CASE WHEN load_running THEN 'WAIT'
            WHEN found = 191 AND matched = 191 AND problems = '[]'::jsonb AND receipts_valid = 191 AND foreign_keys = 0
                 AND any_keys = 191 AND any_parents = {len(new_parent_names)} THEN 'COMMITTED'
            WHEN found = 0 AND any_keys = 0 AND any_parents = 0 AND any_setup = 0 AND any_events = 0 AND targets_moved = 0 THEN 'NOT_APPLIED'
            ELSE 'STOP' END AS verdict,
       load_running, found, matched, problems, receipts_valid, foreign_keys, mapping
FROM s;
COMMIT;
"""
(D / 'reconcile.sql').write_text(sql, encoding='utf-8', newline='\n')
