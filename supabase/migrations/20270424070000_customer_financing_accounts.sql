-- Store lenders' account references separately from ordinary customer records.
-- The existing Customer Setup roles apply. Office always has this page.
-- Match the screen's trim for edge spaces. The control-character checks also forbid pasted line breaks.
CREATE TABLE public.customer_financing_accounts (
  customer_id uuid PRIMARY KEY REFERENCES public.customers(id) ON DELETE RESTRICT,
  cfa_account_number text CHECK (
    char_length(cfa_account_number) BETWEEN 1 AND 128
    AND cfa_account_number = btrim(cfa_account_number, U&'\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    AND cfa_account_number !~ '[[:cntrl:]]'
  ),
  john_deere_financial_account_number text CHECK (
    char_length(john_deere_financial_account_number) BETWEEN 1 AND 128
    AND john_deere_financial_account_number = btrim(john_deere_financial_account_number, U&'\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    AND john_deere_financial_account_number !~ '[[:cntrl:]]'
  ),
  dll_account_number text CHECK (
    char_length(dll_account_number) BETWEEN 1 AND 128
    AND dll_account_number = btrim(dll_account_number, U&'\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    AND dll_account_number !~ '[[:cntrl:]]'
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  row_version bigint NOT NULL DEFAULT 1
);

ALTER TABLE public.customer_financing_accounts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.customer_financing_accounts
  FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
REVOKE ALL (customer_id, cfa_account_number, john_deere_financial_account_number, dll_account_number, created_at, updated_at, row_version)
  ON TABLE public.customer_financing_accounts
  FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

GRANT SELECT ON TABLE public.customer_financing_accounts TO authenticated;
GRANT INSERT (customer_id, cfa_account_number, john_deere_financial_account_number, dll_account_number)
  ON TABLE public.customer_financing_accounts TO authenticated;
GRANT UPDATE (cfa_account_number, john_deere_financial_account_number, dll_account_number)
  ON TABLE public.customer_financing_accounts TO authenticated;

CREATE POLICY customer_financing_accounts_select ON public.customer_financing_accounts
  FOR SELECT TO authenticated USING (
    (SELECT public.is_billing_staff())
    OR ((SELECT public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')))
  );

CREATE POLICY customer_financing_accounts_insert ON public.customer_financing_accounts
  FOR INSERT TO authenticated WITH CHECK (
    (SELECT public.is_billing_staff())
    OR ((SELECT public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')))
  );

CREATE POLICY customer_financing_accounts_update ON public.customer_financing_accounts
  FOR UPDATE TO authenticated USING (
    (SELECT public.is_billing_staff())
    OR ((SELECT public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')))
  );

CREATE TRIGGER customer_financing_accounts_updated_at
  BEFORE UPDATE ON public.customer_financing_accounts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE TRIGGER customer_financing_accounts_row_version
  BEFORE UPDATE ON public.customer_financing_accounts
  FOR EACH ROW EXECUTE FUNCTION public.bump_record_row_version();

-- Table writes and their activity entries commit together with the same actor.
CREATE FUNCTION public.log_customer_financing_accounts_change() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := (SELECT auth.uid());
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF num_nonnulls(NEW.cfa_account_number, NEW.john_deere_financial_account_number, NEW.dll_account_number) = 0 THEN
      RETURN NEW;
    END IF;
  ELSIF (NEW.cfa_account_number, NEW.john_deere_financial_account_number, NEW.dll_account_number)
      IS NOT DISTINCT FROM (OLD.cfa_account_number, OLD.john_deere_financial_account_number, OLD.dll_account_number) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'customer_updated', 'Financing account details updated', v_actor, 'customer', NEW.customer_id, NEW.customer_id
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.log_customer_financing_accounts_change()
  FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

CREATE TRIGGER customer_financing_accounts_activity
  AFTER INSERT OR UPDATE ON public.customer_financing_accounts
  FOR EACH ROW EXECUTE FUNCTION public.log_customer_financing_accounts_change();
