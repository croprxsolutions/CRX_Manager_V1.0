"""Generate load_dryrun.sql and load_apply.sql from MANIFEST.csv (one template; only the final step differs).

Usage: python -I build_load_sql.py                -> production files (fingerprint pinned to live)
       python -I build_load_sql.py --local <md5>  -> load_*_local.sql for the local proof copy; only the fingerprint differs
"""
import csv, hashlib, io, json, re, sys
from pathlib import Path

D = Path(__file__).resolve().parent
ACTOR = '22c1fc50-4d2a-4baa-8ff8-341c0c7edd4f'   # Mason, active admin (live profile, 2026-12-06)
VENDOR = 'c5d1c6b1-645c-475d-a6d3-d03ec2960337'  # Wells Ag Supply vendor row
PROJECT = 'rhyzpcqhnizqbxphqdkr'
# md5 over every function the load can reach (FINGERPRINT_FUNCTIONS.json), auth.uid() and every trigger on FP_TABLES:
# definition, owner, security mode, sorted grants, trigger enabled state, columns/defaults/grants, constraints, policies, indexes. Read live 2026-12-06 (v6, 1100 lines).
LIVE_FINGERPRINT = '361f7e647746ed50c6d899b590585b7c'
FP_TABLES = ['products', 'product_parents', 'product_parent_members', 'product_parent_events', 'product_change_history',
             'product_supplier_links', 'idempotency_keys', 'vendors', 'profiles', 'product_categories',
             'cost_history', 'product_size_net_weight_state', 'product_parent_copy_passes',
             'product_rate_correction_passes', 'vendor_aliases', 'legacy_vendor_resolution']
PRICE_COLS = ['current_cost', 'tier1_price', 'tier2_price', 'tier3_price', 'tier1_margin', 'tier2_margin', 'tier3_margin',
              'tier1_gross_margin', 'tier2_gross_margin', 'tier3_gross_margin']
PER_ACRE_COLS = ['tier1_price_per_acre', 'tier2_price_per_acre', 'tier3_price_per_acre']
# The only tables the load may write; a row carrying this transaction's id anywhere else fails the load.
ALLOWED_WRITES = ['products', 'product_parents', 'product_parent_members', 'product_parent_events',
                  'product_change_history', 'product_supplier_links', 'idempotency_keys', 'cost_history',
                  'product_size_net_weight_state', 'product_parent_copy_passes', 'product_rate_correction_passes']
SCRATCH_TABLES = ['product_parent_copy_passes', 'product_rate_correction_passes']  # writers fill and empty them in one save
MAY_UPDATE = ['products', 'product_parents', 'product_size_net_weight_state']  # writers fill new sizes, bump versions
# Restricted-use products from the label review (RUP_LABEL_EVIDENCE.md, decisions L6, L10), pinned by exact product name so a
# bad set_rup.py run or a reordered manifest cannot move a flag to another product.
RUP_PRODUCTS = sorted(['Balance Flexx - Bulk', 'Gen Harness Xtra 5.6/Keystone - Bulk', 'Gen Harness Xtra/Keystone LA - Bulk',
                       'Gen Harness/Surpass - Bulk', 'Gen Lexar - 2.5 Gal', 'Gen Lexar - Bulk', 'Gen Paraquat - 2.5 Gal',
                       'Stryax - 2.5 Gal', 'Stryax - Bulk', 'Besiege - 2.5 Gal', 'Duro LQ - 2.5 Gal', 'Gen Capture - 1 Gal',
                       'Gen Hero - 1 Gal', 'Opello - 315 fl oz'])
# Keys of each parent-event product snapshot, as the reviewed writer builds them (seen in ROW_SHAPES).
SNAPSHOT_KEYS = sorted(['category', 'epa_registration', 'pricing_version', 'product_id', 'product_name', 'rate_per_acre',
                        'rate_unit', 'suggested_rate', 'tier1_price_per_acre', 'tier2_price_per_acre', 'tier3_price_per_acre',
                        'use_timings'])
TARGET_FIELDS = ['name', 'category', 'product_form', 'is_active', 'parent_version', 'rate_per_acre', 'rate_unit',
                 'suggested_rate', 'use_timings', 'generic_epa_registration', 'formulation_type', 'safener', 'nickname',
                 'rate_source', 'rate_source_event_id']


def manifest():
    raw = (D / 'MANIFEST.csv').read_bytes()
    assert b'\r' not in raw and raw.endswith(b'\n')
    hdr = next(csv.reader(io.StringIO(raw.decode('utf-8'), newline='')))
    assert len(hdr) == len(set(hdr)), 'repeated MANIFEST.csv column'
    rows = list(csv.DictReader(io.StringIO(raw.decode('utf-8'), newline='')))
    out = []
    for r in rows:
        assert all(v is not None and '\n' not in v and '\r' not in v for v in r.values()), r['row_id']  # one-line values only
        size = {'product_name': r['product_name'], 'size_role': r['size_role'], 'inventory_unit': r['inventory_unit'],
                'container_unit': r['inventory_unit'], 'unit_size': r['inventory_unit'],  # live convention: both = stock unit
                'container_size': r['container_size'], 'vendor': r['vendor'],
                'is_rup': {'true': True, 'false': False}[r['is_rup']]}  # restricted use, from the product label (Mason, 2026-12-06)
        if r['manufacturer']: size['manufacturer'] = r['manufacturer']  # blank is stored as NULL
        if r['container_type']: size['container_type'] = r['container_type']
        if r['notes']: size['notes'] = r['notes']
        row = {'row_id': int(r['row_id']), 'pdf_line': int(r['pdf_line']), 'action': r['action'], 'size': size,
               'product_form': r['product_form'], 'category': r['category']}
        if r['action'] == 'add_existing':
            row.update(parent_id=r['parent_id'], parent_name=r['parent'], expected_parent_version=int(r['expected_parent_version']))
        else:
            row.update(group_key=r['group_key'], parent={'name': r['parent'], 'category': r['category'], 'product_form': r['product_form']})
        out.append(row)
    assert len(out) == 191 and sorted(o['row_id'] for o in out) == list(range(1, 192))
    assert sorted(o['size']['product_name'] for o in out if o['size']['is_rup']) == RUP_PRODUCTS
    assert len({o['size']['product_name'].strip().lower() for o in out}) == 191
    assert all(o['size']['size_role'] in ('package', 'bulk', 'fixed_tote') and o['size']['container_size'] for o in out)
    groups = {}
    for o in sorted(out, key=lambda o: o['row_id']):
        if o['action'] == 'add_existing': continue
        g = groups.setdefault(o['group_key'], [])
        assert (o['action'] == 'create') == (not g), o['row_id']  # first row of a group creates it
        assert not g or g[0]['parent'] == o['parent'], o['row_id']
        g.append(o)
    assert len(groups) == 120 and len({g[0]['parent']['name'].strip().lower() for g in groups.values()}) == 120
    targets = json.loads((D / 'TARGETS.json').read_text(encoding='utf-8'))
    assert sorted(t['id'] for t in targets) == sorted({o['parent_id'] for o in out if o['action'] == 'add_existing'})
    for o in out:
        if o['action'] == 'add_existing':
            t = next(t for t in targets if t['id'] == o['parent_id'])
            assert t['name'] == o['parent_name'] and t['parent_version'] == o['expected_parent_version'], o['row_id']
    return out, targets, hashlib.sha256(raw).hexdigest()


def dollar(tag, text):
    assert f'${tag}$' not in text and '$wells$' not in text
    return f'${tag}${text}${tag}$'


def arr(items):
    return 'ARRAY[' + ','.join("'%s'" % i.replace("'", "''") for i in items) + ']::text[]'


FP_QUERY = """SELECT md5(string_agg(x, E'\\n' ORDER BY x)) FROM (
    SELECT 'F '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')|'||md5(pg_get_functiondef(p.oid))||'|'
           ||pg_get_userbyid(p.proowner)||'|'||p.prosecdef::text||'|'
           ||coalesce((SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a), '') x
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY(c_fp_functions)
    UNION ALL SELECT 'F auth.uid|'||md5(pg_get_functiondef(p.oid))||'|'||pg_get_userbyid(p.proowner)||'|'||p.prosecdef::text||'|'
           ||coalesce((SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a), '')
      FROM pg_proc p WHERE p.oid = 'auth.uid()'::regprocedure
    UNION ALL SELECT 'C '||c.relname||'|'||a.attname||'|'||format_type(a.atttypid, a.atttypmod)||'|'||a.attnotnull::text||'|'
           ||coalesce(pg_get_expr(d.adbin, d.adrelid), '')||'|'||a.attgenerated::text||'|'
           ||coalesce((SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(a.attacl) x), '')
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE n.nspname = 'public' AND c.relname = ANY(c_fp_tables) AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT 'K '||c.relname||'|'||k.conname||'|'||md5(pg_get_constraintdef(k.oid))
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY(c_fp_tables)
    UNION ALL SELECT 'T '||c.relname||'|'||t.tgname||'|'||md5(pg_get_triggerdef(t.oid))||'|'||t.tgenabled::text
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY(c_fp_tables) AND NOT t.tgisinternal
    UNION ALL SELECT 'U '||c.relname||'|'||k.conname||'|'||t.tgfoid::regproc::text||'|'||t.tgtype::text||'|'||t.tgenabled::text
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_constraint k ON k.oid = t.tgconstraint
     WHERE n.nspname = 'public' AND c.relname = ANY(c_fp_tables) AND t.tgisinternal
    UNION ALL SELECT 'R '||c.relname||'|'||c.relrowsecurity::text||'|'||c.relforcerowsecurity::text||'|'
           ||coalesce((SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(c.relacl) x), '')
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY(c_fp_tables) AND c.relkind = 'r'
    UNION ALL SELECT 'P '||c.relname||'|'||p.polname||'|'||p.polcmd::text||'|'||p.polpermissive::text||'|'
           ||(SELECT string_agg(rn, ',' ORDER BY rn) FROM (SELECT CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r) END rn
                                                              FROM unnest(p.polroles) r) q)||'|'
           ||md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '')||'|'||coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''))
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY(c_fp_tables)
    UNION ALL SELECT 'I '||c.relname||'|'||ic.relname||'|'||md5(pg_get_indexdef(i.indexrelid))||'|'||i.indisvalid::text||'|'||i.indisready::text
      FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_class ic ON ic.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY(c_fp_tables)) s"""


def block(rows, targets, csv_sha, dry, fingerprint):
    m_text = json.dumps(rows, ensure_ascii=False, separators=(',', ':'), sort_keys=True)
    m_md5 = hashlib.md5(m_text.encode('utf-8')).hexdigest()
    t_text = json.dumps(targets, ensure_ascii=False, separators=(',', ':'), sort_keys=True)
    fns = json.loads((D / 'FINGERPRINT_FUNCTIONS.json').read_text(encoding='utf-8'))
    roles = {k: sum(1 for r in rows if r['size']['size_role'] == k) for k in ('package', 'bulk', 'fixed_tote')}
    assert roles == {'package': 129, 'bulk': 60, 'fixed_tote': 2}
    tail = ("  RAISE EXCEPTION 'WELLS_LOAD_DRY_RUN_OK: %', v_summary::text;\n" if dry else
            "  RAISE NOTICE 'WELLS_LOAD_READY_TO_COMMIT (committed only if COMMIT below succeeds; reconcile.sql decides): %', v_summary::text;\n  RAISE NOTICE 'WELLS_LOAD_MAP: %', v_map::text;\n")
    return f"""-- Wells Ag Jan 2027 one-time product load ({'DRY RUN: always rolls back' if dry else 'APPLY'}).
-- Target project: {PROJECT}. Manifest MANIFEST.csv sha256 {csv_sha}; embedded JSON md5 {m_md5}.
-- Contract: docs/plans/2026-12-06-wells-jan2027-product-load-CONTRACT.md (v9). Run only through run_prod.sh (production)
-- on a fresh connection; it is one explicit transaction. Whether it committed is decided only by reconcile.sql afterwards.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public, pg_temp;
SET LOCAL synchronous_commit = on;
SET LOCAL application_name = '{'wells-jan2027-dryrun' if dry else 'wells-jan2027-load'}';
DO $wells$
DECLARE
  c_manifest_text constant text := {dollar('m', m_text)};
  c_manifest_md5 constant text := '{m_md5}';
  c_targets constant jsonb := {dollar('t', t_text)}::jsonb;
  c_fingerprint constant text := '{fingerprint}';
  c_fp_functions constant text[] := {arr(fns)};
  c_fp_tables constant text[] := {arr(FP_TABLES)};
  c_actor constant uuid := '{ACTOR}';
  c_vendor constant uuid := '{VENDOR}';
  c_key constant text := 'wells-jan2027:';
  c_price_cols constant text[] := {arr(PRICE_COLS)};
  c_per_acre_cols constant text[] := {arr(PER_ACRE_COLS)};
  c_allowed constant text[] := {arr(ALLOWED_WRITES)};
  c_may_update constant text[] := {arr(MAY_UPDATE)};
  c_scratch constant text[] := {arr(SCRATCH_TABLES)};
  c_target_fields constant text[] := {arr(TARGET_FIELDS)};
  c_rup_products constant text[] := {arr(RUP_PRODUCTS)};
  c_snapshot_keys constant text[] := {arr(SNAPSHOT_KEYS)};
  v_h_products text;
  v_h_parents text;
  v_h_members text;
  v_h_links text;
  v_h_weights text;
  v_h_scratch text;
  v_fp text;
  v_m jsonb;
  v_row jsonb;
  v_res jsonb;
  v_t jsonb;
  v_map jsonb := '{{}}'::jsonb;      -- row_id -> writer response
  v_group jsonb := '{{}}'::jsonb;    -- group_key -> {{parent_id, parent_version}}
  v_cur jsonb := '{{}}'::jsonb;      -- existing parent_id -> current version
  v_before jsonb := '{{}}'::jsonb;   -- existing parent_id -> row before
  v_writes jsonb := '{{}}'::jsonb;   -- table -> rows written by this transaction
  v_pids uuid[];
  v_new_parents uuid[];
  v_targets uuid[];
  v_events bigint[];
  v_bad text;
  v_k text;
  v_n bigint;
  v_ver bigint;
  v_pid uuid;
  v_prod public.products%ROWTYPE;
  v_par public.product_parents%ROWTYPE;
  v_summary jsonb;
BEGIN
  -- Fresh transaction with ordinary snapshot rules (each statement sees everything committed before it).
  IF txid_current_if_assigned() IS NOT NULL OR current_setting('transaction_isolation') <> 'read committed'
     OR current_setting('track_counts') <> 'on' OR current_setting('session_replication_role') <> 'origin' THEN
    RAISE EXCEPTION 'WELLS_LOAD_SESSION: run the file as-is on a fresh connection (no earlier writes, READ COMMITTED, normal triggers and statistics)';
  END IF;
  IF md5(c_manifest_text) IS DISTINCT FROM c_manifest_md5 THEN RAISE EXCEPTION 'WELLS_LOAD_MANIFEST_MD5: embedded manifest changed'; END IF;
  SELECT array_agg((t->>'id')::uuid ORDER BY t->>'id') INTO v_targets FROM jsonb_array_elements(c_targets) t;

  -- Locks, fixed order. The app's product-setup lock first: every product insert takes it before touching tables.
  PERFORM pg_advisory_xact_lock(hashtext('crx.product_setup_insert'));
  LOCK TABLE public.product_parents, public.products, public.product_parent_members, public.product_supplier_links,
    public.product_categories, public.vendor_aliases, public.legacy_vendor_resolution, public.vendors,
    public.product_size_net_weight_state IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM public.product_parents WHERE id = ANY(v_targets) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.vendors WHERE id = c_vendor AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'WELLS_LOAD_VENDOR: the Wells vendor row is missing or deleted'; END IF;
  PERFORM 1 FROM public.profiles WHERE id = c_actor FOR SHARE;  -- Mason's role and name cannot change during the load

  -- Everything the load can run must be the reviewed revision (checked again before the end).
  {FP_QUERY} INTO v_fp;
  IF v_fp IS DISTINCT FROM c_fingerprint THEN
    RAISE EXCEPTION 'WELLS_LOAD_WRITER_CHANGED: app functions or triggers differ from the reviewed revision (%)', v_fp;
  END IF;

  -- Identity: Mason, exactly, and an active admin. These settings are transaction-local and end with it.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c_actor, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  IF auth.uid() IS DISTINCT FROM c_actor OR public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'WELLS_LOAD_IDENTITY: the acting user is not Mason as an active admin';
  END IF;

  -- The money columns this load must leave empty still exist under these names.
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.products'::regclass AND NOT attisdropped
        AND attname = ANY(c_price_cols || c_per_acre_cols)) <> cardinality(c_price_cols || c_per_acre_cols) THEN
    RAISE EXCEPTION 'WELLS_LOAD_SCHEMA: a checked price column is missing';
  END IF;

  v_m := c_manifest_text::jsonb;
  -- Structure: exact row ids, actions, roles, targets and groups.
  IF jsonb_array_length(v_m) <> 191
     OR (SELECT array_agg((r->>'row_id')::int ORDER BY (r->>'row_id')::int) FROM jsonb_array_elements(v_m) r)
          IS DISTINCT FROM (SELECT array_agg(g ORDER BY g) FROM generate_series(1, 191) g)
     OR (SELECT count(DISTINCT lower(btrim(r->'size'->>'product_name'))) FROM jsonb_array_elements(v_m) r) <> 191
     OR (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'create') <> 120
     OR (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'add_new') <> 58
     OR (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'add_existing') <> 13
     OR (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->'size'->>'size_role' = 'package') <> 129
     OR (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->'size'->>'size_role' = 'bulk') <> 60
     OR (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->'size'->>'size_role' = 'fixed_tote') <> 2
     OR (SELECT array_agg(DISTINCT (r->>'parent_id')::uuid ORDER BY (r->>'parent_id')::uuid) FROM jsonb_array_elements(v_m) r
          WHERE r->>'action' = 'add_existing') IS DISTINCT FROM v_targets
     OR (SELECT count(DISTINCT r->>'group_key') FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'create') <> 120
     OR (SELECT count(DISTINCT lower(btrim(r->'parent'->>'name'))) FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'create') <> 120
     OR (SELECT count(*) FROM (SELECT r->>'group_key' FROM jsonb_array_elements(v_m) r WHERE r->>'action' <> 'add_existing'
          GROUP BY 1 HAVING count(DISTINCT coalesce(r->'parent', 'null'::jsonb)) <> 1 OR count(*) FILTER (WHERE r->>'action' = 'create') <> 1) g) <> 0
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'add_new' AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_m) c WHERE c->>'action' = 'create' AND c->>'group_key' = r->>'group_key'
            AND (c->>'row_id')::int < (r->>'row_id')::int))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_m) r WHERE (r->'size'->>'size_role' IN ('package', 'bulk', 'fixed_tote')) IS NOT TRUE
          OR (r->>'action' IN ('create', 'add_new', 'add_existing')) IS NOT TRUE
          OR jsonb_typeof(r->'size'->'is_rup') IS DISTINCT FROM 'boolean'
          OR (r->>'action' = 'add_existing') = ((r->'parent') IS NOT NULL))
     OR (SELECT array_agg(r->'size'->>'product_name' ORDER BY r->'size'->>'product_name' COLLATE "C") FROM jsonb_array_elements(v_m) r
          WHERE (r->'size'->>'is_rup')::boolean) IS DISTINCT FROM c_rup_products
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_m) r JOIN jsonb_array_elements(c_targets) t ON t->>'id' = r->>'parent_id'
          WHERE r->>'action' = 'add_existing' AND (r->'expected_parent_version') IS DISTINCT FROM (t->'parent_version')) THEN
    RAISE EXCEPTION 'WELLS_LOAD_MANIFEST_SHAPE: the manifest is not the approved structure';
  END IF;

  -- Existing targets: by id, exactly the approved fields read from live, no second bulk.
  FOR v_t IN SELECT t FROM jsonb_array_elements(c_targets) t LOOP
    SELECT * INTO v_par FROM public.product_parents WHERE id = (v_t->>'id')::uuid;
    IF NOT FOUND OR EXISTS (SELECT 1 FROM unnest(c_target_fields) f WHERE (to_jsonb(v_par)->f) IS DISTINCT FROM (v_t->f)) THEN
      RAISE EXCEPTION 'WELLS_LOAD_TARGET_CHANGED: parent % (%) is missing or differs from the approved copy', v_t->>'id', v_t->>'name';
    END IF;
    v_before := v_before || jsonb_build_object(v_par.id::text, to_jsonb(v_par));
  END LOOP;
  FOR v_row IN SELECT r FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'add_existing' LOOP
    IF (v_before->(v_row->>'parent_id')->>'name') IS DISTINCT FROM v_row->>'parent_name'
       OR (v_before->(v_row->>'parent_id')->>'product_form') IS DISTINCT FROM v_row->>'product_form' THEN
      RAISE EXCEPTION 'WELLS_LOAD_TARGET_CHANGED: row % does not match parent %', v_row->>'row_id', v_row->>'parent_id';
    END IF;
    IF v_row->'size'->>'size_role' = 'bulk' AND EXISTS (SELECT 1 FROM public.product_parent_members
        WHERE parent_id = (v_row->>'parent_id')::uuid AND size_role = 'bulk') THEN
      RAISE EXCEPTION 'WELLS_LOAD_TARGET_BULK: row % would give % a second bulk', v_row->>'row_id', v_row->>'parent_name';
    END IF;
  END LOOP;

  -- Nothing the load creates may exist yet (active or inactive).
  SELECT string_agg(r->'parent'->>'name', ', ') INTO v_bad FROM jsonb_array_elements(v_m) r
   WHERE r->>'action' = 'create' AND EXISTS (SELECT 1 FROM public.product_parents p WHERE lower(btrim(p.name)) = lower(btrim(r->'parent'->>'name')));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'WELLS_LOAD_PARENT_EXISTS: %', v_bad; END IF;
  SELECT string_agg(r->'size'->>'product_name', ', ') INTO v_bad FROM jsonb_array_elements(v_m) r
   WHERE EXISTS (SELECT 1 FROM public.products p WHERE lower(btrim(p.product_name)) = lower(btrim(r->'size'->>'product_name')));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'WELLS_LOAD_PRODUCT_EXISTS: %', v_bad; END IF;
  IF EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key LIKE c_key || '%') THEN
    RAISE EXCEPTION 'WELLS_LOAD_RECEIPT_EXISTS: a % receipt already exists', c_key;
  END IF;

  SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.id)) INTO v_h_products FROM public.products x;
  SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.id)) INTO v_h_parents FROM public.product_parents x WHERE x.id <> ALL(v_targets);
  SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.product_id)) INTO v_h_members FROM public.product_parent_members x;
  SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.id)) INTO v_h_links FROM public.product_supplier_links x;
  SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.product_id)) INTO v_h_weights FROM public.product_size_net_weight_state x;
  SELECT md5(coalesce((SELECT string_agg(t, E'
' ORDER BY t) FROM (SELECT to_jsonb(x)::text t FROM public.product_parent_copy_passes x) a), '') || '|'
          || coalesce((SELECT string_agg(t, E'
' ORDER BY t) FROM (SELECT to_jsonb(x)::text t FROM public.product_rate_correction_passes x) b), '')) INTO v_h_scratch;
  IF EXISTS (SELECT 1 FROM pg_stat_xact_user_tables WHERE n_tup_ins + n_tup_upd + n_tup_del > 0) THEN
    RAISE EXCEPTION 'WELLS_LOAD_SESSION: this transaction already wrote rows';
  END IF;

  -- Writes 1: sizes for existing parents, in parent-id order, each with the parent's current version.
  FOR v_row IN SELECT r FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'add_existing'
               ORDER BY r->>'parent_id', (r->>'row_id')::int LOOP
    v_ver := COALESCE((v_cur->>(v_row->>'parent_id'))::bigint, (v_row->>'expected_parent_version')::bigint);
    v_res := public.add_product_size((v_row->>'parent_id')::uuid, v_ver, v_row->'size', c_key || (v_row->>'row_id'));
    v_cur := v_cur || jsonb_build_object(v_row->>'parent_id', v_res->'parent_version');
    v_map := v_map || jsonb_build_object(v_row->>'row_id', v_res);
  END LOOP;

  -- Writes 2: each new parent with its first size, then its other sizes, in row order.
  FOR v_row IN SELECT r FROM jsonb_array_elements(v_m) r WHERE r->>'action' IN ('create', 'add_new')
               ORDER BY (r->>'row_id')::int LOOP
    IF v_row->>'action' = 'create' THEN
      v_res := public.create_product_with_parent(v_row->'parent', v_row->'size', c_key || (v_row->>'row_id'));
    ELSE
      v_res := public.add_product_size((v_group->(v_row->>'group_key')->>'parent_id')::uuid,
        (v_group->(v_row->>'group_key')->>'parent_version')::bigint, v_row->'size', c_key || (v_row->>'row_id'));
    END IF;
    v_group := v_group || jsonb_build_object(v_row->>'group_key',
      jsonb_build_object('parent_id', v_res->'parent_id', 'parent_version', v_res->'parent_version'));
    v_map := v_map || jsonb_build_object(v_row->>'row_id', v_res);
  END LOOP;

  SET CONSTRAINTS ALL IMMEDIATE;

  SELECT array_agg(DISTINCT (value->>'product_id')::uuid), array_agg(DISTINCT (value->>'event_id')::bigint)
    INTO v_pids, v_events FROM jsonb_each(v_map);
  SELECT array_agg(DISTINCT (value->>'parent_id')::uuid) INTO v_new_parents FROM jsonb_each(v_group);
  IF cardinality(v_pids) IS DISTINCT FROM 191 OR cardinality(v_events) IS DISTINCT FROM 191
     OR cardinality(v_new_parents) IS DISTINCT FROM 120 OR array_position(v_pids, NULL) IS NOT NULL
     OR array_position(v_events, NULL) IS NOT NULL OR array_position(v_new_parents, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: expected 191 products, 191 events and 120 new parents';
  END IF;

  -- What this transaction wrote, table by table (nested steps included): only the load's tables, nothing deleted,
  -- inserts exactly as expected, and no update outside the tables whose new or target rows the writers maintain.
  SELECT coalesce(jsonb_object_agg(CASE WHEN schemaname = 'public' THEN relname ELSE schemaname || '.' || relname END,
           jsonb_build_array(n_tup_ins, n_tup_upd, n_tup_del)), '{{}}'::jsonb) INTO v_writes
    FROM pg_stat_xact_user_tables WHERE n_tup_ins + n_tup_upd + n_tup_del > 0;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_writes) k WHERE (k = ANY(c_allowed)) IS NOT TRUE)
     OR EXISTS (SELECT 1 FROM jsonb_each(v_writes) e WHERE (e.value->>2)::bigint <> 0 AND (e.key = ANY(c_scratch)) IS NOT TRUE)
     OR EXISTS (SELECT 1 FROM jsonb_each(v_writes) e WHERE e.key = ANY(c_scratch) AND (e.value->>0) <> (e.value->>2))
     OR EXISTS (SELECT 1 FROM jsonb_each(v_writes) e WHERE (e.value->>1)::bigint <> 0 AND (e.key = ANY(c_may_update)) IS NOT TRUE)
     OR (v_writes->'products'->>0)::bigint IS DISTINCT FROM 191
     OR (v_writes->'product_parents'->>0)::bigint IS DISTINCT FROM 120
     OR (v_writes->'product_parent_members'->>0)::bigint IS DISTINCT FROM 191
     OR (v_writes->'product_parent_events'->>0)::bigint IS DISTINCT FROM 191
     OR (v_writes->'product_supplier_links'->>0)::bigint IS DISTINCT FROM 191
     OR (v_writes->'idempotency_keys'->>0)::bigint IS DISTINCT FROM 382
     OR (v_writes->'product_size_net_weight_state'->>0)::bigint
          IS DISTINCT FROM (SELECT count(*) FROM public.product_size_net_weight_state WHERE product_id = ANY(v_pids))
     OR coalesce((v_writes->'cost_history'->>0)::bigint, 0)
          IS DISTINCT FROM (SELECT count(*) FROM public.cost_history WHERE product_id = ANY(v_pids))
     OR EXISTS (SELECT 1 FROM public.cost_history c WHERE c.product_id = ANY(v_pids) AND (c.changed_by = c_actor
          AND c.old_cost IS NULL AND c.new_cost IS NULL AND c.old_tier1_price IS NULL AND c.new_tier1_price IS NULL
          AND c.old_tier2_price IS NULL AND c.new_tier2_price IS NULL AND c.old_tier3_price IS NULL AND c.new_tier3_price IS NULL) IS NOT TRUE)
     OR (v_writes->'product_change_history'->>0)::bigint
          IS DISTINCT FROM (SELECT count(*) FROM public.product_change_history WHERE product_id = ANY(v_pids)) THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: rows written differ from the load''s own rows (%)', v_writes;
  END IF;
  -- Every row that existed before the load is byte-for-byte unchanged (targets are checked separately below).
  IF v_h_products IS DISTINCT FROM (SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.id)) FROM public.products x WHERE x.id <> ALL(v_pids))
     OR v_h_parents IS DISTINCT FROM (SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.id)) FROM public.product_parents x
          WHERE x.id <> ALL(v_targets) AND x.id <> ALL(v_new_parents))
     OR v_h_members IS DISTINCT FROM (SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.product_id)) FROM public.product_parent_members x
          WHERE x.product_id <> ALL(v_pids))
     OR v_h_links IS DISTINCT FROM (SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.id)) FROM public.product_supplier_links x
          WHERE x.product_id <> ALL(v_pids))
     OR v_h_weights IS DISTINCT FROM (SELECT md5(string_agg(to_jsonb(x)::text, E'
' ORDER BY x.product_id)) FROM public.product_size_net_weight_state x
          WHERE x.product_id <> ALL(v_pids))
     OR v_h_scratch IS DISTINCT FROM (SELECT md5(coalesce((SELECT string_agg(t, E'
' ORDER BY t) FROM (SELECT to_jsonb(x)::text t FROM public.product_parent_copy_passes x) a), '') || '|'
          || coalesce((SELECT string_agg(t, E'
' ORDER BY t) FROM (SELECT to_jsonb(x)::text t FROM public.product_rate_correction_passes x) b), ''))) THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: a product, parent, membership, supplier link, weight state or scratch row that existed before the load changed';
  END IF;
  -- Receipts: each of ours records exactly the response this load used, for Mason, from the right writer.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_m) r
       LEFT JOIN public.idempotency_keys k ON k.idempotency_key = c_key || (r->>'row_id')
       WHERE k.id IS NULL
          OR k.operation IS DISTINCT FROM CASE WHEN r->>'action' = 'create' THEN 'create_product_with_parent' ELSE 'add_product_size' END
          OR k.result->'response' IS DISTINCT FROM v_map->(r->>'row_id')
          OR (k.expires_at > now() + interval '6 hours') IS NOT TRUE  -- reconcile needs them for the first hour
          OR (k.result->>'actor_id')::uuid IS DISTINCT FROM c_actor) THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: a load receipt does not match its write';
  END IF;
  IF (SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key LIKE c_key || '%') <> 191 THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: the % receipt namespace holds keys this load did not write', c_key;
  END IF;
  -- The writers' own setup receipts (written in this transaction, stamped with its start time): one per new product, exact.
  IF (SELECT count(*) FROM public.idempotency_keys k WHERE left(k.idempotency_key, 20) = 'product_parent_size:' AND k.created_at = now()) <> 191
     OR (SELECT count(DISTINCT k.result->'response'->'rows'->0->>'product_id') FROM public.idempotency_keys k
          JOIN public.products p ON p.id::text = k.result->'response'->'rows'->0->>'product_id'
         WHERE left(k.idempotency_key, 20) = 'product_parent_size:' AND k.created_at = now() AND p.id = ANY(v_pids)
           AND k.expires_at > now() + interval '6 hours'
           AND k.operation = 'apply_product_setup' AND (k.result->>'actor_id') = c_actor::text
           AND jsonb_typeof(k.result->'response'->'rows') = 'array' AND jsonb_array_length(k.result->'response'->'rows') = 1
           AND k.result->'response'->'inserted_count' = '1'::jsonb
           AND k.result->'response'->'rows'->0->>'product_name' = p.product_name) <> 191 THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: the product-setup receipts do not match the new products one to one';
  END IF;
  -- New weight state: one row per new product, in its starting state.
  IF (SELECT count(*) FROM public.product_size_net_weight_state w WHERE w.product_id = ANY(v_pids)
        AND (to_jsonb(w) - 'product_id') = '{{"pack_generation": 0, "member_generation": 1, "net_weight_version": 0}}'::jsonb) <> 191 THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: a new product''s weight state is not the starting state';
  END IF;

  -- Exact checks, row by row.
  FOR v_row IN SELECT r FROM jsonb_array_elements(v_m) r ORDER BY (r->>'row_id')::int LOOP
    v_res := v_map->(v_row->>'row_id');
    v_pid := CASE WHEN v_row->>'action' = 'add_existing' THEN (v_row->>'parent_id')::uuid
                  ELSE (v_group->(v_row->>'group_key')->>'parent_id')::uuid END;
    SELECT * INTO v_prod FROM public.products WHERE id = (v_res->>'product_id')::uuid;
    SELECT * INTO v_par FROM public.product_parents WHERE id = v_pid;
    IF ((v_res->>'parent_id')::uuid = v_pid
       AND jsonb_typeof(v_res->'event_id') = 'number' AND jsonb_typeof(v_res->'parent_version') = 'number'
       AND (SELECT array_agg(x ORDER BY x COLLATE "C") FROM jsonb_object_keys(v_res) x)
           = ARRAY['event_id', 'parent_id', 'parent_version', 'product_id']::text[]
       AND v_prod.pricing_version = 1 + (CASE WHEN v_row->>'action' = 'add_existing' AND v_prod.rate_per_acre IS NOT NULL THEN 1 ELSE 0 END)
       AND v_prod.product_name = v_row->'size'->>'product_name'
       AND v_prod.inventory_unit = v_row->'size'->>'inventory_unit'
       AND v_prod.container_unit = v_prod.inventory_unit AND v_prod.unit_size = v_prod.inventory_unit
       AND v_prod.container_size = (v_row->'size'->>'container_size')::numeric
       AND v_prod.container_type IS NOT DISTINCT FROM v_row->'size'->>'container_type'
       AND v_prod.manufacturer IS NOT DISTINCT FROM v_row->'size'->>'manufacturer'
       AND v_prod.vendor = v_row->'size'->>'vendor'
       AND v_prod.notes IS NOT DISTINCT FROM v_row->'size'->>'notes'
       AND v_prod.is_rup = (v_row->'size'->>'is_rup')::boolean
       AND v_prod.is_active AND v_par.is_active
       AND v_prod.category = v_par.category AND v_par.category = v_row->>'category'
       AND v_prod.product_form = v_par.product_form AND v_prod.product_form = v_row->>'product_form'
       AND v_prod.epa_registration IS NOT DISTINCT FROM v_par.generic_epa_registration
       AND v_prod.use_timings IS NOT DISTINCT FROM v_par.use_timings
       AND v_prod.rate_unit IS NOT DISTINCT FROM CASE WHEN v_prod.product_form IN ('seed', 'each') THEN v_prod.inventory_unit ELSE v_par.rate_unit END
       AND v_prod.rate_per_acre IS NOT DISTINCT FROM v_par.rate_per_acre
       AND v_prod.suggested_rate IS NOT DISTINCT FROM v_par.suggested_rate
       AND (v_row->>'action' = 'add_existing' OR (v_prod.use_timing IS NULL AND v_prod.epa_registration IS NULL))
       AND (v_row->>'action' <> 'add_existing' OR EXISTS (SELECT 1
             FROM public.products x JOIN public.product_parent_members xm ON xm.product_id = x.id
            WHERE xm.parent_id = v_pid AND x.id <> ALL(v_pids) AND x.is_active AND x.use_timings = v_prod.use_timings
              AND x.use_timing IS NOT DISTINCT FROM v_prod.use_timing))
       AND NOT EXISTS (SELECT 1 FROM jsonb_each(to_jsonb(v_prod)) c WHERE c.key = ANY(c_price_cols) AND c.value <> 'null'::jsonb)
       -- Per-acre: empty when the size has no rate, exactly 0.00 when it has one (no price yet).
       AND NOT EXISTS (SELECT 1 FROM unnest(c_per_acre_cols) k WHERE ((to_jsonb(v_prod)->>k)::numeric
             IS NOT DISTINCT FROM CASE WHEN v_prod.rate_per_acre IS NULL THEN NULL ELSE 0 END) IS NOT TRUE)
       AND (SELECT count(*) FROM public.product_parent_members mm WHERE mm.product_id = v_prod.id) = 1
       AND EXISTS (SELECT 1 FROM public.product_parent_members mm WHERE mm.product_id = v_prod.id AND mm.parent_id = v_pid
                     AND mm.size_role = v_row->'size'->>'size_role' AND mm.added_by = c_actor AND mm.fill_source_product_id IS NULL)
       AND (SELECT count(*) FROM public.product_supplier_links l WHERE l.product_id = v_prod.id) = 1
       AND EXISTS (SELECT 1 FROM public.product_supplier_links l WHERE l.product_id = v_prod.id AND l.vendor_id = c_vendor
                     AND l.is_active AND l.link_status = 'confirmed' AND l.is_preferred AND l.created_by = c_actor
                     AND l.confirmed_by = c_actor AND l.confirmed_at = now())
       -- Cost history: one rate line exactly when a rate was copied from an existing parent (it bumps pricing_version).
       AND (SELECT count(*) FROM public.cost_history c WHERE c.product_id = v_prod.id) = (CASE WHEN v_row->>'action' = 'add_existing' AND v_prod.rate_per_acre IS NOT NULL THEN 1 ELSE 0 END)
       AND NOT EXISTS (SELECT 1 FROM public.cost_history c WHERE c.product_id = v_prod.id
             AND (c.new_pricing_version IS DISTINCT FROM v_prod.pricing_version OR c.new_rate_per_acre IS DISTINCT FROM v_prod.rate_per_acre
                  OR c.new_rate_unit IS DISTINCT FROM v_prod.rate_unit OR c.old_rate_per_acre IS NOT NULL))
       -- History: one empty 'created' line; for sizes added to existing parents, one 'parent_copy' line per copied
       -- label field, carrying exactly the stored value; nothing else.
       AND (SELECT count(*) FROM public.product_change_history h WHERE h.product_id = v_prod.id
             AND h.change_type = 'created' AND h.changed_by = c_actor AND h.field_name IS NULL AND h.old_value IS NULL
             AND h.new_value IS NULL AND h.parent_event_id IS NULL) = 1
       AND NOT EXISTS (SELECT 1 FROM public.product_change_history h WHERE h.product_id = v_prod.id
             AND (h.changed_by IS DISTINCT FROM c_actor
                  OR (h.change_type = 'created' AND NOT ((h.field_name, h.old_value, h.new_value, h.parent_event_id) IS NULL))
                  OR (h.change_type = 'parent_copy' AND (v_row->>'action' <> 'add_existing'
                      OR h.parent_event_id IS DISTINCT FROM (v_res->>'event_id')::bigint OR h.old_value IS NOT NULL
                      OR (h.field_name IN ('rate_unit', 'rate_per_acre', 'use_timing', 'suggested_rate')) IS NOT TRUE
                      OR (CASE h.field_name WHEN 'rate_per_acre' THEN h.new_value::numeric = v_prod.rate_per_acre
                               ELSE h.new_value = to_jsonb(v_prod)->>h.field_name END) IS NOT TRUE))
                  OR (h.change_type IN ('created', 'parent_copy')) IS NOT TRUE))
       AND (SELECT count(*) = count(DISTINCT h.field_name) FROM public.product_change_history h
             WHERE h.product_id = v_prod.id AND h.change_type = 'parent_copy')  -- one line per copied field
       AND (SELECT count(*) FROM public.product_change_history h WHERE h.product_id = v_prod.id AND h.change_type = 'parent_copy')
           = CASE WHEN v_row->>'action' <> 'add_existing' THEN 0
                  ELSE (v_prod.rate_unit IS NOT NULL)::int + (v_prod.rate_per_acre IS NOT NULL)::int
                     + (v_prod.use_timing IS NOT NULL)::int + (v_prod.suggested_rate IS NOT NULL)::int END
       -- Parent event: this product only, snapshots that describe it, the parent as it now stands.
       AND EXISTS (SELECT 1 FROM public.product_parent_events e WHERE e.id = (v_res->>'event_id')::bigint
             AND e.parent_id = v_pid AND e.changed_by = c_actor
             AND e.event_type = CASE WHEN v_row->>'action' = 'create' THEN 'created' ELSE 'size_added' END
             AND jsonb_typeof(e.affected) = 'array' AND jsonb_array_length(e.affected) = 1
             AND e.affected->0->>'product_id' = v_prod.id::text
             AND jsonb_typeof(e.affected->0->'before') = 'object' AND jsonb_typeof(e.affected->0->'after') = 'object'
             AND (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e.affected->0->'before') k) = c_snapshot_keys
             AND (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e.affected->0->'after') k) = c_snapshot_keys
             AND e.affected->0->'before'->>'product_id' = v_prod.id::text
             AND e.affected->0->'after'->>'product_id' = v_prod.id::text
             AND e.affected->0->'after'->>'product_name' = v_prod.product_name
             AND e.affected->0->'before'->>'product_name' = v_prod.product_name
             AND e.affected->0->'after'->'pricing_version' = to_jsonb(v_prod.pricing_version)
             AND e.affected->0->'before'->'pricing_version' = to_jsonb(v_prod.pricing_version - (CASE WHEN v_row->>'action' = 'add_existing' AND v_prod.rate_per_acre IS NOT NULL THEN 1 ELSE 0 END))
             AND e.affected->0->'after'->>'category' = v_prod.category
             AND e.affected->0->'after'->'use_timings' = to_jsonb(v_prod.use_timings)
             AND e.affected->0->'after'->>'epa_registration' IS NOT DISTINCT FROM v_prod.epa_registration
             AND e.affected->0->'after'->>'rate_unit' IS NOT DISTINCT FROM v_prod.rate_unit
             AND e.affected->0->'after'->>'suggested_rate' IS NOT DISTINCT FROM v_prod.suggested_rate
             AND (e.affected->0->'after'->>'rate_per_acre')::numeric IS NOT DISTINCT FROM v_prod.rate_per_acre
             AND jsonb_typeof(e.after_values) = 'object' AND e.after_values->>'name' = v_par.name
             AND e.after_values->>'category' = v_par.category AND e.after_values->>'product_form' = v_par.product_form
             AND e.after_values->'is_active' = 'true'::jsonb AND e.after_values->'parent_version' = v_res->'parent_version'
             AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e.affected) a,
                               LATERAL (VALUES ('before', a->'before'), ('after', a->'after')) s(w, o), jsonb_each(s.o) kv
                              -- Prices empty. Per-acre: 'after' as the product stores it (empty, or 0.00 once a rate is
                              -- copied in); 'before' (taken before the copy) empty or zero.
                              WHERE (kv.key = ANY(c_price_cols) AND kv.value <> 'null'::jsonb)
                                 OR (kv.key = ANY(c_per_acre_cols) AND s.w = 'after' AND (kv.value #>> '{{}}')::numeric
                                       IS DISTINCT FROM (to_jsonb(v_prod)->>kv.key)::numeric)
                                 OR (kv.key = ANY(c_per_acre_cols) AND s.w = 'before'
                                       AND coalesce((kv.value #>> '{{}}')::numeric, 0) <> 0)))) IS NOT TRUE THEN
      RAISE EXCEPTION 'WELLS_LOAD_CHECK: row % (%) does not match the approved manifest', v_row->>'row_id', v_row->'size'->>'product_name';
    END IF;
  END LOOP;

  -- New parents: approved identity, active, nothing else set, version = number of sizes.
  FOR v_k IN SELECT DISTINCT r->>'group_key' FROM jsonb_array_elements(v_m) r WHERE r->>'action' = 'create' LOOP
    SELECT * INTO v_par FROM public.product_parents WHERE id = (v_group->v_k->>'parent_id')::uuid;
    SELECT r INTO v_row FROM jsonb_array_elements(v_m) r WHERE r->>'group_key' = v_k AND r->>'action' = 'create';
    IF (v_par.name = v_row->'parent'->>'name' AND v_par.category = v_row->'parent'->>'category'
        AND v_par.product_form = v_row->'parent'->>'product_form' AND v_par.is_active
        AND v_par.parent_version = (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->>'group_key' = v_k)
        AND v_par.created_by = c_actor AND v_par.updated_by = c_actor AND v_par.updated_at = now()
        AND v_par.generic_epa_registration IS NULL AND v_par.formulation_type IS NULL AND v_par.safener IS NULL
        AND v_par.nickname IS NULL AND v_par.rate_per_acre IS NULL AND v_par.rate_unit IS NULL AND v_par.suggested_rate IS NULL
        AND v_par.use_timings = '{{}}'::text[]) IS NOT TRUE THEN
      RAISE EXCEPTION 'WELLS_LOAD_CHECK: new parent % is not the approved definition', v_row->'parent'->>'name';
    END IF;
  END LOOP;

  -- Existing targets: only version, editor and timestamp moved.
  FOR v_k IN SELECT key FROM jsonb_each(v_before) LOOP
    SELECT * INTO v_par FROM public.product_parents WHERE id = v_k::uuid;
    IF ((to_jsonb(v_par) - 'parent_version' - 'updated_by' - 'updated_at') = ((v_before->v_k) - 'parent_version' - 'updated_by' - 'updated_at')
        AND v_par.parent_version = (v_before->v_k->>'parent_version')::bigint
            + (SELECT count(*) FROM jsonb_array_elements(v_m) r WHERE r->>'parent_id' = v_k)
        AND v_par.updated_by = c_actor AND v_par.updated_at = now()) IS NOT TRUE THEN
      RAISE EXCEPTION 'WELLS_LOAD_CHECK: existing parent % changed beyond the added sizes', v_par.name;
    END IF;
  END LOOP;

  -- Still true at the end: Mason is an active admin, the categories are active, the code is the reviewed revision.
  IF public.is_admin() IS NOT TRUE OR auth.uid() IS DISTINCT FROM c_actor
     OR EXISTS (SELECT DISTINCT r->>'category' c FROM jsonb_array_elements(v_m) r
                 WHERE NOT EXISTS (SELECT 1 FROM public.product_categories pc WHERE pc.name = r->>'category' AND pc.is_active)) THEN
    RAISE EXCEPTION 'WELLS_LOAD_CHECK: Mason or a category stopped being active during the load';
  END IF;
  {FP_QUERY} INTO v_fp;
  IF v_fp IS DISTINCT FROM c_fingerprint THEN
    RAISE EXCEPTION 'WELLS_LOAD_WRITER_CHANGED: app functions or triggers changed during the load (%)', v_fp;
  END IF;

  v_summary := jsonb_build_object('products', cardinality(v_pids), 'new_parents', cardinality(v_new_parents),
    'existing_parents', cardinality(v_targets),
    'roles', (SELECT jsonb_object_agg(k, n) FROM (SELECT r->'size'->>'size_role' k, count(*) n FROM jsonb_array_elements(v_m) r GROUP BY 1) s),
    'rows_written', v_writes, 'manifest_md5', c_manifest_md5, 'fingerprint', v_fp);
{tail}END
$wells$;
COMMIT;
"""


if __name__ == '__main__':
    rows, targets, csv_sha = manifest()
    local = len(sys.argv) == 3 and sys.argv[1] == '--local'
    assert len(sys.argv) == 1 or local, __doc__
    fp, suffix = (sys.argv[2], '_local') if local else (LIVE_FINGERPRINT, '')
    assert re.fullmatch(r'[0-9a-f]{32}', fp), 'fingerprint must be 32 hex characters'
    for name, dry in (('load_dryrun', True), ('load_apply', False)):
        text = block(rows, targets, csv_sha, dry, fp)
        (D / f'{name}{suffix}.sql').write_text(text, encoding='utf-8', newline='\n')
        print(f'{name}{suffix}.sql', hashlib.sha256(text.encode('utf-8')).hexdigest())
