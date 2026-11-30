-- Reverse of 20270409130000_below_cost_reason_named_key_only: restores the 20260812115237 body of
-- _below_cost_reason_from_json (owner and grants are kept by CREATE OR REPLACE). The reason is then again read from any
-- nested string of the payload. Apply as ONE transaction.
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = 'public._below_cost_reason_from_json(jsonb)'::regprocedure
         AND md5(replace(p.prosrc, chr(13), '')) = '9500b7ad6969488858c5ddaa936531c2') <> 1 THEN
    RAISE EXCEPTION 'BELOW_COST_REASON_KEY_REVERSE_PREFLIGHT: the installed body is not the 20270409130000 one; nothing to reverse';
  END IF;
END;
$reverse_preflight$;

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
  IF p_value IS NULL OR p_value = 'null'::jsonb THEN
    RETURN NULL;
  END IF;

  CASE jsonb_typeof(p_value)
    WHEN 'string' THEN
      v_reason := public._below_cost_reason_from_text(p_value #>> '{}');
      IF v_reason IS NULL AND length(btrim(p_value #>> '{}')) > 0
         AND (p_value #>> '{}') NOT LIKE '%Below-cost approved:%' THEN
        -- update_order_items / price_order carry the fresh reason as a plain
        -- below_cost_reason JSON property. The object branch below calls this
        -- string branch only for that named property.
        RETURN NULL;
      END IF;
      RETURN v_reason;
    WHEN 'array' THEN
      FOR v_child IN SELECT value FROM jsonb_array_elements(p_value)
      LOOP
        v_reason := public._below_cost_reason_from_json(v_child);
        IF v_reason IS NOT NULL THEN RETURN v_reason; END IF;
      END LOOP;
    WHEN 'object' THEN
      IF p_value ? 'below_cost_reason' THEN
        v_reason := NULLIF(btrim(p_value->>'below_cost_reason'), '');
        IF v_reason IS NOT NULL THEN RETURN v_reason; END IF;
      END IF;
      FOR v_child IN SELECT value FROM jsonb_each(p_value)
      LOOP
        v_reason := public._below_cost_reason_from_json(v_child);
        IF v_reason IS NOT NULL THEN RETURN v_reason; END IF;
      END LOOP;
    ELSE
      NULL;
  END CASE;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public._below_cost_reason_from_json(jsonb)
  FROM PUBLIC, anon, authenticated;

DO $reverse_postflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = 'public._below_cost_reason_from_json(jsonb)'::regprocedure
         AND md5(replace(p.prosrc, chr(13), '')) = '6fda4d6d7ab47a8781879205d9bdc92e') <> 1 THEN
    RAISE EXCEPTION 'BELOW_COST_REASON_KEY_REVERSE_POSTFLIGHT: the restored body is not the 20260812115237 one';
  END IF;
END;
$reverse_postflight$;
