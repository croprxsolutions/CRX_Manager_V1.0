-- 20270430090000_job_keeps_label_values.sql
--
-- Written 2026-12-22. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270430090000_job_keeps_label_values.md.
-- Contract: docs/plans/2026-12-22-epa-job-label-snapshot-CONTRACT.md (#2952 part 2, PR A of three).
--
-- WHY (Mason, 2026-12-20): a sprayed job must keep the label values it was sprayed under. Today every printout and
--   check of a sprayed job reads the product's CURRENT REI, PHI, max label rate and signal word, so correcting a
--   product (for example after an EPA number correction) rewrites the record of work already done.
--
-- WHAT (database only; nothing reads the new columns yet, so nothing anyone sees changes):
--   1. job_product_epa (KI-195, 20261204120000: one row per product of a sprayed or finished job, written when the job
--      is first sprayed or finished, or when a product is added to such a job; insert-only, first row wins) gains the
--      label values: rei_hours, phi_days, rei_not_applicable, phi_not_applicable, max_label_rate, max_label_rate_unit,
--      signal_word, plus label_recorded_at and label_source (where the values came from; NULL = none kept).
--   2. A BEFORE INSERT trigger fills them from the product, overwriting anything the insert supplied. The trigger
--      function is STABLE, so it reads with the inserting statement's snapshot: _job_epa_freeze's single
--      INSERT ... SELECT keeps every product of the job, and its EPA numbers, from one catalog version. The KI-195
--      writers (_job_epa_freeze, _trg_job_line_epa_lock) are not changed, and the kept EPA number is not rewritten.
--   2b. A BEFORE UPDATE trigger refuses any change to a row's kept values or provenance once set (owner included);
--      filling a row that has none stays allowed. The products' own CHECK rules are copied onto the kept columns.
--   3. Cutover: with the referenced products locked FOR SHARE (a concurrent correction waits for this transaction),
--      every existing row gets its product's current values: 'cutover' when the row's kept EPA still matches the
--      product (or the row is "Not recorded"), 'cutover_epa_differs' when the product's EPA has changed since. A row
--      whose product no longer exists keeps no values (label_source NULL).
--
-- NOT CHANGED: the KI-195 writers and triggers, every reader (they move in the follow-up readers PR, all together),
--   job_chemicals, products, every grant and policy on job_product_epa (signed-in users who can see the job read
--   every column, as before; only the owner writes).
--
-- ROLLBACK (its own reviewed migration): drop trg_job_product_epa_keep_label and its function; keep the columns
--   (history). While rolled back new rows get label_source NULL and readers use the product (today's behavior).
--   ROLL FORWARD (its own migration; this file's preflight refuses existing columns): re-create the function and the
--   trigger, then fill rows with label_source NULL from the product as section 3 does (those copies are taken at roll
--   forward, not at the spray: a job marked while rolled back keeps the roll-forward-time values). Once the readers
--   PR ships, roll that back first. Any restore that re-inserts kept rows (for example the 20270301100000 reset's
--   rollback from reset_backup_20261123) must also disable trg_job_product_epa_keep_label, or restored rows are
--   stamped 'captured' with restore-time values.

SET LOCAL lock_timeout = '5s';
-- Bounds each statement, so lock waits on many products cannot add up to a long block of job saves.
SET LOCAL statement_timeout = '30s';

CREATE TEMP TABLE job_keeps_label_values_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.job_keeps_label_values_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.job_keeps_label_values_tx) IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regclass('public.job_product_epa') IS NULL
     OR to_regprocedure('public._epa_norm(text)') IS NULL
     OR to_regprocedure('public._job_epa_freeze(uuid)') IS NULL
     OR to_regprocedure('public._trg_job_line_epa_lock()') IS NULL THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_PREFLIGHT: KI-195 kept EPA history (20261204120000) is required';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.job_product_epa'::regclass AND NOT attisdropped
              AND attname IN ('rei_hours', 'phi_days', 'rei_not_applicable', 'phi_not_applicable', 'max_label_rate',
                              'max_label_rate_unit', 'signal_word', 'label_recorded_at', 'label_source'))
     OR to_regprocedure('public._trg_job_product_epa_keep_label()') IS NOT NULL THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_PREFLIGHT: the kept label columns or their trigger already exist';
  END IF;
  -- The KI-195 writers, their trigger dispatcher and the EPA normalizer, unchanged since 20261204120000 (md5 of prosrc
  -- without CR), still owned by postgres, SECURITY DEFINER (the normalizer: invoker) with the fixed search_path.
  IF (SELECT count(*) FROM pg_proc p
       JOIN (VALUES ('public._job_epa_freeze(uuid)', '1dacd87cb353ddc1ca9415cf3c7ebbbe', true),
                    ('public._trg_job_line_epa_lock()', '533ebbc087656b2bd1b16f839dcff4e3', true),
                    ('public._trg_job_epa_freeze()', 'dae7318d7814656d634f9f8644f286ca', true),
                    ('public._epa_norm(text)', 'bebfb53e4d60a15a4fb04d8ff64835e2', false)) AS e(sig, body_md5, definer)
         ON p.oid = to_regprocedure(e.sig)
      WHERE md5(replace(p.prosrc, chr(13), '')) = e.body_md5
        AND p.prosecdef = e.definer
        AND p.proowner = 'postgres'::regrole
        AND p.proconfig = ARRAY['search_path=public, pg_temp']) <> 4 THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_PREFLIGHT: a KI-195 writer, its dispatcher or _epa_norm changed; re-read it before applying';
  END IF;
  -- Their three recording triggers are attached as 20261204120000 defined them and enabled (origin or always).
  IF (SELECT count(*) FROM pg_trigger t
       WHERE NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
         AND replace(pg_get_triggerdef(t.oid), 'public.', '') IN (
           'CREATE TRIGGER trg_job_epa_freeze_on_spray AFTER INSERT OR UPDATE OF job_id ON job_applied_records FOR EACH ROW EXECUTE FUNCTION _trg_job_epa_freeze()',
           'CREATE TRIGGER trg_job_epa_freeze_on_finish AFTER INSERT OR UPDATE OF status ON jobs FOR EACH ROW WHEN ((new.status = ANY (ARRAY[''completed''::text, ''invoiced''::text]))) EXECUTE FUNCTION _trg_job_epa_freeze()',
           'CREATE TRIGGER trg_job_line_epa_lock AFTER INSERT OR UPDATE OF job_id, product_id ON job_chemicals FOR EACH ROW EXECUTE FUNCTION _trg_job_line_epa_lock()')) <> 3 THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_PREFLIGHT: a KI-195 recording trigger is missing, changed or disabled';
  END IF;
  -- No other function inserts into job_product_epa.
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public'
                AND p.prosrc ~* 'insert\s+into\s+(public\.)?job_product_epa'
                AND p.oid NOT IN ('public._job_epa_freeze(uuid)'::regprocedure, 'public._trg_job_line_epa_lock()'::regprocedure)) THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_PREFLIGHT: another function writes job_product_epa; review it first';
  END IF;
END;
$preflight$;

-- ---------------------------------------------------------------------------------------------
-- 0. Lock the products the cutover copies, BEFORE taking the job_product_epa table lock
-- ---------------------------------------------------------------------------------------------
-- Products first, then the history table (the order a spray save takes them: KEY SHARE on products is compatible with
-- FOR SHARE), so this migration never holds the table while waiting on a product. A product correction that commits
-- before this point is copied; one that starts after waits for this transaction. A correction already holding its row
-- makes this wait at most lock_timeout, then the apply fails cleanly and is retried.
DO $lock$
BEGIN
  PERFORM 1 FROM public.products p
   WHERE p.id IN (SELECT k.product_id FROM public.job_product_epa k)
   ORDER BY p.id FOR SHARE;
END;
$lock$;

-- ---------------------------------------------------------------------------------------------
-- 1. The kept label values
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.job_product_epa
  ADD COLUMN rei_hours integer,
  ADD COLUMN phi_days integer,
  ADD COLUMN rei_not_applicable boolean NOT NULL DEFAULT false,
  ADD COLUMN phi_not_applicable boolean NOT NULL DEFAULT false,
  ADD COLUMN max_label_rate numeric,
  ADD COLUMN max_label_rate_unit text,
  ADD COLUMN signal_word text,
  ADD COLUMN label_recorded_at timestamptz,
  ADD COLUMN label_source text,
  ADD CONSTRAINT job_product_epa_label_source_check
    CHECK (label_source IN ('captured', 'cutover', 'cutover_epa_differs')),
  ADD CONSTRAINT job_product_epa_label_source_when
    CHECK ((label_source IS NULL) = (label_recorded_at IS NULL)),
  -- The products rules the copied values already satisfy (20260213200000, 20270303130000).
  ADD CONSTRAINT job_product_epa_signal_word_check
    CHECK (signal_word IS NULL OR signal_word IN ('Danger', 'Warning', 'Caution')),
  ADD CONSTRAINT job_product_epa_rei_not_applicable_blank CHECK (NOT (rei_not_applicable AND rei_hours IS NOT NULL)),
  ADD CONSTRAINT job_product_epa_phi_not_applicable_blank CHECK (NOT (phi_not_applicable AND phi_days IS NOT NULL));
COMMENT ON COLUMN public.job_product_epa.label_source IS
  'Where the kept label values came from: captured (copied when the row was written: spray, finish or a product added to a marked job), cutover (copied at 20270430090000 from the product; its EPA still matched the kept number, or the row is Not recorded), cutover_epa_differs (copied at 20270430090000, but the product''s EPA had changed since the job kept its number, so the values may be the replacement label''s). NULL: no label values kept; readers use the product.';
COMMENT ON COLUMN public.job_product_epa.label_recorded_at IS
  'When the label values on this row were copied. NULL exactly when label_source is NULL.';
COMMENT ON TABLE public.job_product_epa IS
  'EPA number and label values (REI, PHI, not-applicable flags, max label rate and unit, signal word) a sprayed or finished job keeps for each product it had. Insert-only, first row wins (20261204120000, 20270430090000).';

-- ---------------------------------------------------------------------------------------------
-- 2. Keeping them at insert
-- ---------------------------------------------------------------------------------------------
-- STABLE: reads with the inserting statement's snapshot, so one INSERT ... SELECT keeps one catalog version.
-- Runs inside the owner-run KI-195 writers (app roles cannot insert). Invoker rights; no app role may execute it.
CREATE FUNCTION public._trg_job_product_epa_keep_label() RETURNS trigger
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $function$
DECLARE
  v_p record;
BEGIN
  SELECT p.rei_hours, p.phi_days, p.rei_not_applicable, p.phi_not_applicable,
         p.max_label_rate, p.max_label_rate_unit, p.signal_word
    INTO v_p FROM public.products p WHERE p.id = NEW.product_id;
  IF FOUND THEN
    NEW.rei_hours := v_p.rei_hours;
    NEW.phi_days := v_p.phi_days;
    NEW.rei_not_applicable := COALESCE(v_p.rei_not_applicable, false);
    NEW.phi_not_applicable := COALESCE(v_p.phi_not_applicable, false);
    NEW.max_label_rate := v_p.max_label_rate;
    NEW.max_label_rate_unit := v_p.max_label_rate_unit;
    NEW.signal_word := v_p.signal_word;
    NEW.label_recorded_at := clock_timestamp();
    NEW.label_source := 'captured';
  ELSE
    NEW.rei_hours := NULL;
    NEW.phi_days := NULL;
    NEW.rei_not_applicable := false;
    NEW.phi_not_applicable := false;
    NEW.max_label_rate := NULL;
    NEW.max_label_rate_unit := NULL;
    NEW.signal_word := NULL;
    NEW.label_recorded_at := NULL;
    NEW.label_source := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._trg_job_product_epa_keep_label() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._trg_job_product_epa_keep_label() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_job_product_epa_keep_label BEFORE INSERT ON public.job_product_epa
FOR EACH ROW EXECUTE FUNCTION public._trg_job_product_epa_keep_label();

-- Once kept, kept: no UPDATE (by any role, the owner included) may change a row's kept label values or provenance.
-- Filling a row that has none (label_source NULL, as section 3 and a roll-forward do) is allowed. Row deletes are
-- unchanged from KI-195 (no app role may delete).
CREATE FUNCTION public._trg_job_product_epa_label_final() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $function$
BEGIN
  IF OLD.label_source IS NOT NULL
     AND (NEW.rei_hours, NEW.phi_days, NEW.rei_not_applicable, NEW.phi_not_applicable, NEW.max_label_rate,
          NEW.max_label_rate_unit, NEW.signal_word, NEW.label_recorded_at, NEW.label_source)
         IS DISTINCT FROM
         (OLD.rei_hours, OLD.phi_days, OLD.rei_not_applicable, OLD.phi_not_applicable, OLD.max_label_rate,
          OLD.max_label_rate_unit, OLD.signal_word, OLD.label_recorded_at, OLD.label_source) THEN
    RAISE EXCEPTION 'JOB_KEPT_LABEL_IS_FINAL: a sprayed job''s kept label values cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._trg_job_product_epa_label_final() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._trg_job_product_epa_label_final() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_job_product_epa_label_final BEFORE UPDATE ON public.job_product_epa
FOR EACH ROW EXECUTE FUNCTION public._trg_job_product_epa_label_final();

-- ---------------------------------------------------------------------------------------------
-- 3. Cutover: rows already kept get today's product values (what every printout shows today)
-- ---------------------------------------------------------------------------------------------
-- After the trigger exists (ALTER TABLE's lock blocks new rows until commit) and with the products locked (section 0),
-- so the copies equal the committed catalog at commit. Locked again now that the table lock is held: a row written
-- between section 0 and the ALTER TABLE may name a product section 0 did not lock; the set is final from here.
DO $lock_again$
BEGIN
  PERFORM 1 FROM public.products p
   WHERE p.id IN (SELECT k.product_id FROM public.job_product_epa k)
   ORDER BY p.id FOR SHARE;
END;
$lock_again$;
UPDATE public.job_product_epa k
   SET rei_hours = p.rei_hours,
       phi_days = p.phi_days,
       rei_not_applicable = COALESCE(p.rei_not_applicable, false),
       phi_not_applicable = COALESCE(p.phi_not_applicable, false),
       max_label_rate = p.max_label_rate,
       max_label_rate_unit = p.max_label_rate_unit,
       signal_word = p.signal_word,
       label_recorded_at = clock_timestamp(),
       label_source = CASE
         WHEN k.not_recorded OR public._epa_norm(p.epa_registration) IS NOT DISTINCT FROM k.epa_registration THEN 'cutover'
         ELSE 'cutover_epa_differs' END
  FROM public.products p
 WHERE p.id = k.product_id
   AND k.label_source IS NULL;

DO $postflight$
BEGIN
  -- Every row of an existing product carries exactly its (locked) product's values.
  IF EXISTS (SELECT 1 FROM public.job_product_epa k JOIN public.products p ON p.id = k.product_id
              WHERE k.label_source IS NULL
                 OR k.label_source NOT IN ('cutover', 'cutover_epa_differs')
                 OR k.rei_hours IS DISTINCT FROM p.rei_hours
                 OR k.phi_days IS DISTINCT FROM p.phi_days
                 OR k.rei_not_applicable IS DISTINCT FROM COALESCE(p.rei_not_applicable, false)
                 OR k.phi_not_applicable IS DISTINCT FROM COALESCE(p.phi_not_applicable, false)
                 OR k.max_label_rate IS DISTINCT FROM p.max_label_rate
                 OR k.max_label_rate_unit IS DISTINCT FROM p.max_label_rate_unit
                 OR k.signal_word IS DISTINCT FROM p.signal_word
                 OR (k.label_source = 'cutover') IS DISTINCT FROM
                    (k.not_recorded OR public._epa_norm(p.epa_registration) IS NOT DISTINCT FROM k.epa_registration)) THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_POSTFLIGHT: a kept row does not carry its product''s label values';
  END IF;
  -- KI-195's own coverage rule still holds: every line of a marked job has its kept row (so every such row has values).
  IF EXISTS (SELECT 1 FROM public.job_chemicals jc JOIN public.job_epa_sprayed s ON s.job_id = jc.job_id
              WHERE NOT EXISTS (SELECT 1 FROM public.job_product_epa l
                                 WHERE l.job_id = jc.job_id AND l.product_id = jc.product_id)) THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_POSTFLIGHT: a line of a sprayed or finished job has no kept row';
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_product_epa k
              WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = k.product_id) AND k.label_source IS NOT NULL) THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_POSTFLIGHT: a row of a deleted product claims kept label values';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
       WHERE t.tgrelid = 'public.job_product_epa'::regclass AND t.tgenabled = 'O' AND NOT t.tgisinternal
         AND ((t.tgname = 'trg_job_product_epa_keep_label' AND f.oid = 'public._trg_job_product_epa_keep_label()'::regprocedure
               AND f.provolatile = 's')
           OR (t.tgname = 'trg_job_product_epa_label_final' AND f.oid = 'public._trg_job_product_epa_label_final()'::regprocedure))
         AND f.proowner = 'postgres'::regrole AND NOT f.prosecdef
         AND f.proconfig = ARRAY['search_path=public, pg_temp']) <> 2 THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_POSTFLIGHT: a keep-label trigger or its function is wrong';
  END IF;
  -- As KI-195 left it: the only grant besides the owner's is authenticated SELECT on the table, no column grants, RLS on,
  -- and no app role runs either trigger function.
  IF EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
              WHERE c.oid = 'public.job_product_epa'::regclass AND a.grantee <> c.relowner
                AND NOT (a.grantee = 'authenticated'::regrole AND a.privilege_type = 'SELECT'))
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.job_product_epa'::regclass AND attacl IS NOT NULL)
     OR NOT has_table_privilege('authenticated', 'public.job_product_epa', 'SELECT')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.job_product_epa'::regclass)
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'public']) r(role),
                       unnest(ARRAY['public._trg_job_product_epa_keep_label()', 'public._trg_job_product_epa_label_final()']) f(sig)
                 WHERE has_function_privilege(r.role, f.sig, 'EXECUTE')) THEN
    RAISE EXCEPTION 'JOB_KEEPS_LABEL_VALUES_POSTFLIGHT: job_product_epa grants are not owner-write, signed-in-read';
  END IF;
END;
$postflight$;
