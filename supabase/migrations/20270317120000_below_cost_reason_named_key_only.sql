-- #2755 (found by Taha in review of #2741): the admin's below-cost reason is read only from the field the screen sends
-- it in, never from other text in the saved lines.
-- actor-binding-check: exempt -- pure IMMUTABLE helper, no table access; EXECUTE stays revoked from PUBLIC, anon and
-- authenticated. The public wrappers that call it (through _begin_below_cost_money_write) are unchanged.
--
-- WHY: _below_cost_reason_from_json (20260812115237, its only definition) searched EVERY nested string of the payload for
-- a "Below-cost approved:" line. A quote line note, a section note or an invoice line description that held such a line
-- then counted as the admin's reason on a later save: no prompt, no shown-list check (#2617), and the note text logged
-- as the approval reason.
--
-- WHAT: _below_cost_reason_from_json now reads only what the callers send (src/lib/belowCostApproval.ts
-- withBelowCostReason):
-- 1. a top-level string (create_direct_order, bulk_import_order pass to_jsonb(p_notes)): its "Below-cost approved:" line,
--    exactly as before;
-- 2. a top-level object (convert_quote_to_order, draw_down_quote, restore_quote_version, duplicate_quote pass
--    jsonb_build_object('below_cost_reason', ...); an object p_items): its below_cost_reason key;
-- 3. a top-level array (save_quote p_sections; save_invoice, update_order_items, price_order, create_rush_order p_items):
--    the below_cost_reason key of its object elements, the first non-blank one.
-- Nothing else: no other key, no deeper level, no string inside an array or object.
-- OUT OF SCOPE (deliberate): the order-notes line in case 1 stays accepted, because the deployed app sends the reason
-- for create_direct_order and bulk_import_order that way today. Binding those two paths to a fresh prompt is #2742
-- (its own migration gives them p_below_cost_reason; it relies on cases 1 and 2 here); #2691 later requires the marker.
-- Same signature, owner, grants, IMMUTABLE, SECURITY INVOKER and search_path. No row, column, grant or trigger change.
--
-- ROLLBACK: scripts/smoke/below-cost-reason-named-key-only-reverse.sql restores the 20260812115237 body, proven by
-- scripts/smoke/prove-below-cost-reason-named-key-only-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname = '_below_cost_reason_from_json'
         AND p.oid = 'public._below_cost_reason_from_json(jsonb)'::regprocedure
         AND md5(replace(p.prosrc, chr(13), '')) = '6fda4d6d7ab47a8781879205d9bdc92e'
         AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef AND p.provolatile = 'i'
         AND p.prorettype = 'text'::regtype
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
         AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                          WHERE a.privilege_type = 'EXECUTE'
                            AND (a.grantee = 0 OR a.grantee IN ('anon'::regrole, 'authenticated'::regrole)))) <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname = '_below_cost_reason_from_json') <> 1 THEN
    RAISE EXCEPTION 'BELOW_COST_REASON_KEY_PREFLIGHT: _below_cost_reason_from_json is not the reviewed 20260812115237 body, or its header or grants changed';
  END IF;
  PERFORM set_config('crx.bcr_xid', pg_current_xact_id()::text, true);
  PERFORM set_config('crx.bcr_acl', (SELECT coalesce(proacl::text, '') FROM pg_proc
    WHERE oid = 'public._below_cost_reason_from_json(jsonb)'::regprocedure), true);
END;
$preflight$;

CREATE OR REPLACE FUNCTION public._below_cost_reason_from_json(p_value jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_child jsonb;
  v_reason text;
BEGIN
  CASE jsonb_typeof(p_value)
    WHEN 'string' THEN
      -- Order notes (create_direct_order, bulk_import_order): the "Below-cost approved:" line.
      RETURN public._below_cost_reason_from_text(p_value #>> '{}');
    WHEN 'object' THEN
      RETURN NULLIF(btrim(p_value->>'below_cost_reason'), '');
    WHEN 'array' THEN
      -- Line and section payloads: only each top-level element's named key, never its notes or nested lines.
      FOR v_child IN SELECT value FROM jsonb_array_elements(p_value)
      LOOP
        IF jsonb_typeof(v_child) = 'object' THEN
          v_reason := NULLIF(btrim(v_child->>'below_cost_reason'), '');
          IF v_reason IS NOT NULL THEN RETURN v_reason; END IF;
        END IF;
      END LOOP;
    ELSE
      NULL;
  END CASE;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public._below_cost_reason_from_json(jsonb)
  FROM PUBLIC, anon, authenticated;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = 'public._below_cost_reason_from_json(jsonb)'::regprocedure
         AND md5(replace(p.prosrc, chr(13), '')) = '9500b7ad6969488858c5ddaa936531c2'
         AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef AND p.provolatile = 'i'
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]) <> 1 THEN
    RAISE EXCEPTION 'BELOW_COST_REASON_KEY_POSTFLIGHT: the function is not the body this file installs, or its header changed';
  END IF;
  IF (SELECT coalesce(proacl::text, '') FROM pg_proc WHERE oid = 'public._below_cost_reason_from_json(jsonb)'::regprocedure)
     IS DISTINCT FROM current_setting('crx.bcr_acl', true) THEN
    RAISE EXCEPTION 'BELOW_COST_REASON_KEY_POSTFLIGHT: the grants changed across the replacement';
  END IF;
  IF current_setting('crx.bcr_xid', true) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BELOW_COST_REASON_KEY_POSTFLIGHT: the preflight did not run in this transaction; apply this file as ONE transaction';
  END IF;
END;
$postflight$;
