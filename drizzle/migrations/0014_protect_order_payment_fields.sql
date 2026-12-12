CREATE OR REPLACE FUNCTION private.guard_order_payment_fields()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' OR (auth.uid() IS NOT NULL AND private.is_super_admin(auth.uid())) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.payment_status IS DISTINCT FROM 'esperando_pago'::public.payment_status
       OR NEW.payment_reference IS NOT NULL OR NEW.payment_reported_at IS NOT NULL
       OR NEW.payment_confirmed_at IS NOT NULL OR NEW.payment_note IS NOT NULL THEN
      RAISE EXCEPTION 'Solo el Super Admin puede gestionar pagos' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NEW.payment_status IS DISTINCT FROM OLD.payment_status
       OR NEW.payment_reference IS DISTINCT FROM OLD.payment_reference
       OR NEW.payment_reported_at IS DISTINCT FROM OLD.payment_reported_at
       OR NEW.payment_confirmed_at IS DISTINCT FROM OLD.payment_confirmed_at
       OR NEW.payment_note IS DISTINCT FROM OLD.payment_note
       OR NEW.total_cop IS DISTINCT FROM OLD.total_cop
       OR NEW.payment_method_id IS DISTINCT FROM OLD.payment_method_id
       OR NEW.payment_method_name IS DISTINCT FROM OLD.payment_method_name
       OR NEW.public_token IS DISTINCT FROM OLD.public_token THEN
      RAISE EXCEPTION 'Solo el Super Admin puede gestionar pagos' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_order_payment_fields() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER orders_00_guard_payment_fields BEFORE INSERT OR UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION private.guard_order_payment_fields();