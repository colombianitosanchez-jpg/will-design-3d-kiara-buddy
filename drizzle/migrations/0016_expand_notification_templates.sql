CREATE OR REPLACE FUNCTION private.expand_notification_template(
  _tpl text, _name text, _order_id uuid, _total numeric, _status text, _note text
) RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public'
AS $function$
DECLARE
  n text := COALESCE(NULLIF(btrim(COALESCE(_name, '')), ''), 'cliente');
  code text := CASE WHEN _order_id IS NULL THEN '#WD-PEDIDO'
                    ELSE '#WD-' || upper(left(replace(_order_id::text, '-', ''), 8)) END;
  total text := CASE WHEN _total IS NULL THEN ''
                     ELSE '$' || replace(to_char(round(_total), 'FM999,999,999,990'), ',', '.') END;
  out text := COALESCE(_tpl, '');
BEGIN
  out := replace(replace(replace(replace(out, '{{nombre}}', n), '{nombre}', n), '{{cliente}}', n), '{cliente}', n);
  out := replace(replace(out, '{{pedido}}', code), '{pedido}', code);
  out := replace(replace(out, '{{estado}}', COALESCE(_status, '')), '{estado}', COALESCE(_status, ''));
  out := replace(replace(out, '{{total}}', total), '{total}', total);
  out := replace(replace(out, '{{guia}}', ''), '{guia}', '');
  out := replace(replace(out, '{{nota}}', COALESCE(_note, '')), '{nota}', COALESCE(_note, ''));
  RETURN btrim(regexp_replace(out, '[ \t]{2,}', ' ', 'g'));
END;
$function$;

REVOKE ALL ON FUNCTION private.expand_notification_template(text, text, uuid, numeric, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.enqueue_order_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cfg public.notification_settings;
  ev text;
  tpl text;
  msg text;
  slot timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  SELECT * INTO cfg FROM public.notification_settings ORDER BY created_at LIMIT 1;
  IF cfg.id IS NULL OR cfg.is_enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  ev := NEW.status::text;
  IF COALESCE((cfg.events ->> ev)::boolean, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  tpl := COALESCE(NULLIF(cfg.templates ->> ev, ''), 'Hola {{cliente}}, tu pedido {{pedido}} cambió de estado a ' || ev || '.');
  msg := private.expand_notification_template(tpl, NEW.customer_name, NEW.id, NEW.total_cop::numeric, ev, NULL);

  slot := public.next_working_slot(now(), cfg.working_days, cfg.work_start_hour, cfg.work_end_hour, cfg.timezone);

  INSERT INTO public.notifications_queue (order_id, customer_phone, message, event, status, scheduled_for)
  VALUES (NEW.id, COALESCE(NEW.customer_phone, ''), msg, ev, 'pending', slot);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.enqueue_payment_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cfg public.notification_settings;
  ev text;
  tpl text;
  msg text;
  slot timestamptz;
BEGIN
  IF NEW.payment_status IS NOT DISTINCT FROM OLD.payment_status THEN
    RETURN NEW;
  END IF;

  ev := CASE NEW.payment_status::text
          WHEN 'comprobante_enviado' THEN 'comprobante_enviado'
          WHEN 'pagado' THEN 'pago_confirmado'
          WHEN 'rechazado' THEN 'pago_rechazado'
          ELSE NULL
        END;
  IF ev IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO cfg FROM public.notification_settings ORDER BY created_at LIMIT 1;
  IF cfg.id IS NULL OR cfg.is_enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF COALESCE((cfg.events ->> ev)::boolean, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  tpl := COALESCE(NULLIF(cfg.templates ->> ev, ''),
    CASE ev
      WHEN 'comprobante_enviado' THEN 'Hola {{cliente}}, recibimos el comprobante de tu pedido {{pedido}}. Estamos verificando el pago.'
      WHEN 'pago_confirmado' THEN 'Hola {{cliente}}, confirmamos el pago de tu pedido {{pedido}} ({{total}}). ¡Empezamos a prepararlo!'
      ELSE 'Hola {{cliente}}, no pudimos verificar el comprobante de tu pedido {{pedido}}. {{nota}}'
    END);
  msg := private.expand_notification_template(tpl, NEW.customer_name, NEW.id, NEW.total_cop::numeric, ev, NEW.payment_note);

  slot := public.next_working_slot(now(), cfg.working_days, cfg.work_start_hour, cfg.work_end_hour, cfg.timezone);

  INSERT INTO public.notifications_queue (order_id, customer_phone, message, event, status, scheduled_for)
  VALUES (NEW.id, COALESCE(NEW.customer_phone, ''), msg, ev, 'pending', slot);

  RETURN NEW;
END;
$function$;