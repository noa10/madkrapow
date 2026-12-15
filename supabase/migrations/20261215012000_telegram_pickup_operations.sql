-- Hosted Telegram only. No installation is created by migration: approval and
-- processor identity checks are a separate step. Existing pilot orders stay local.
BEGIN;
CREATE TABLE public.telegram_pickup_installation (
  slot smallint PRIMARY KEY DEFAULT 1 CHECK (slot = 1),
  mode text NOT NULL CHECK (mode IN ('staging','production')),
  binding text NOT NULL UNIQUE CHECK (binding ~ '^[0-9a-f]{64}$'),
  installed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.telegram_pickup_orders (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  binding text NOT NULL REFERENCES public.telegram_pickup_installation(binding),
  checked_at timestamptz,
  issue_code text CHECK (issue_code ~ '^[a-z0-9_]{1,64}$'),
  issue_at timestamptz
);
CREATE INDEX telegram_pickup_poll ON public.telegram_pickup_orders(binding, checked_at NULLS FIRST);

-- Never persist phone numbers, user names, bot tokens, URLs or raw provider errors here.
CREATE TABLE public.telegram_pickup_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.telegram_pickup_orders(order_id) ON DELETE CASCADE,
  audience text NOT NULL CHECK (audience IN ('customer','kitchen')),
  stage text NOT NULL CHECK (stage IN ('preparing','ready','collected','cancelled')),
  target_hash bytea NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','leased','sent','failed','superseded')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 6),
  created_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_until timestamptz,
  outcome text, sent_at timestamptz,
  UNIQUE (order_id,audience,stage)
);
CREATE INDEX telegram_pickup_outbox_due ON public.telegram_pickup_outbox (due_at)
  WHERE state IN ('queued','leased');
ALTER TABLE public.telegram_pickup_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_pickup_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_pickup_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.telegram_pickup_installation,public.telegram_pickup_orders,
  public.telegram_pickup_outbox FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.telegram_pickup_installation TO service_role;

-- Reuse the reservation transaction so installation mapping and checkout are atomic.
-- New Telegram orders still require enabled pickup, a matching opening-hours
-- snapshot and channel consent. Pausing never traps an existing payment link.

CREATE OR REPLACE FUNCTION public.reserve_bot_pickup(
  p_session_id uuid, p_platform text, p_user_id text, p_draft_key text,
  p_hours jsonb, p_cancel boolean, p_token uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.bot_sessions%ROWTYPE;
  cfg public.store_settings%ROWTYPE;
  ticket public.orders%ROWTYPE;
  food public.menu_items%ROWTYPE;
  opt public.modifiers%ROWTYPE;
  person uuid;
  line jsonb;
  choice jsonb;
  choices uuid[];
  line_id uuid;
  selected integer;
  qty integer;
  amount integer := 0;
  unit_price integer;
  item_group record;
  contact_name text;
  contact_phone text;
BEGIN
  IF p_platform IS DISTINCT FROM 'telegram' THEN RAISE EXCEPTION 'bot_session_changed'; END IF;
  SELECT * INTO s FROM public.bot_sessions
    WHERE id=p_session_id AND platform='telegram' AND platform_user_id=p_user_id FOR UPDATE;
  IF NOT FOUND OR coalesce(length(p_draft_key),0) NOT BETWEEN 1 AND 128
      OR s.draft_key IS DISTINCT FROM p_draft_key
      OR NOT EXISTS (SELECT 1 FROM public.bot_event_receipts
        WHERE lease_token=p_token AND lease_until>clock_timestamp()
          AND actor_key=sha256(convert_to(s.platform||':'||s.platform_user_id,'UTF8'))) THEN
    RAISE EXCEPTION 'bot_session_changed';
  END IF;

  SELECT * INTO cfg FROM public.store_settings ORDER BY created_at, id LIMIT 1 FOR SHARE;
  IF NOT FOUND OR (s.pending_order_id IS NULL AND
     (cfg.telegram_bot_enabled IS NOT TRUE OR
       (NOT p_cancel AND (cfg.pickup_enabled IS NOT TRUE OR cfg.operating_hours IS DISTINCT FROM p_hours))))
    THEN RAISE EXCEPTION 'bot_pickup_disabled'; END IF;

  IF s.pending_order_id IS NOT NULL THEN
    -- Resume before loading the mutable menu. The pending order is immutable.
    SELECT * INTO ticket FROM public.orders
      WHERE id=s.pending_order_id AND bot_session_id=s.id AND status='pending'
        AND source='telegram' AND payment_method='stripe' AND delivery_type='self_pickup';
    IF NOT FOUND OR s.current_state <> 'awaiting_payment' THEN RAISE EXCEPTION 'bot_session_changed'; END IF;
  ELSE
    IF p_cancel OR s.current_state <> 'confirming_order'
       OR s.last_interaction_at < now()-interval '30 minutes'
       OR jsonb_typeof(s.cart_json)<>'array' OR jsonb_array_length(s.cart_json) NOT BETWEEN 1 AND 100
       THEN RAISE EXCEPTION 'bot_session_changed'; END IF;
    contact_name := btrim(s.contact_json->>'name');
    contact_phone := btrim(s.contact_json->>'phone');
    IF coalesce(length(contact_name),0) NOT BETWEEN 1 AND 120
       OR coalesce(contact_phone,'') !~ '^\+60(11[0-9]{8}|1[02-9][0-9]{7})$'
       THEN RAISE EXCEPTION 'bot_contact_invalid'; END IF;

    SELECT id INTO person FROM public.customers
      WHERE telegram_id=s.platform_user_id;
    IF person IS NULL THEN
      INSERT INTO public.customers(name,phone,telegram_id)
        VALUES(contact_name,contact_phone,s.platform_user_id)
        RETURNING id INTO person;
    END IF;

    -- The interim totals and lines exist only within this transaction.
    INSERT INTO public.orders(order_number,customer_id,customer_name,customer_phone,status,
      subtotal_cents,delivery_fee_cents,discount_cents,total_cents,order_kind,delivery_type,
      fulfillment_type,dispatch_status,kitchen_lead_minutes,include_cutlery,payment_method,source,bot_session_id)
    VALUES ('MK'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),
      person,contact_name,contact_phone,'pending',0,0,0,0,'standard','self_pickup',
      'asap','not_ready',coalesce(cfg.kitchen_lead_minutes,20),coalesce(cfg.cutlery_default,true),
      'stripe','telegram',s.id)
    RETURNING * INTO ticket;

    INSERT INTO public.telegram_pickup_orders(order_id,binding)
      SELECT ticket.id,i.binding FROM public.telegram_pickup_installation i WHERE i.slot=1;
    IF NOT FOUND THEN RAISE EXCEPTION 'bot_pickup_unbound'; END IF;

    FOR line IN SELECT value FROM jsonb_array_elements(s.cart_json) LOOP
      SELECT mi.* INTO food FROM public.menu_items mi JOIN public.categories c ON c.id=mi.category_id
        WHERE mi.id=(line->>'menuItemId')::uuid AND mi.is_available AND mi.archived_at IS NULL
          AND c.is_active AND c.archived_at IS NULL FOR SHARE OF mi,c;
      IF NOT FOUND OR food.price_cents IS DISTINCT FROM (line->>'priceCents')::integer
         OR food.name IS DISTINCT FROM line->>'name' OR coalesce(line->>'quantity','') !~ '^[1-9][0-9]?$'
         OR jsonb_typeof(line->'modifiers') IS DISTINCT FROM 'array'
         THEN RAISE EXCEPTION 'bot_item_changed'; END IF;
      qty := (line->>'quantity')::integer;
      unit_price := food.price_cents;
      choices := ARRAY[]::uuid[];
      INSERT INTO public.order_items(order_id,menu_item_id,menu_item_name,menu_item_price_cents,
          quantity,line_total_cents,image_url)
        VALUES(ticket.id,food.id,food.name,food.price_cents,qty,food.price_cents*qty,food.image_url)
        RETURNING id INTO line_id;
      FOR choice IN SELECT value FROM jsonb_array_elements(line->'modifiers') LOOP
        SELECT m.* INTO opt FROM public.modifiers m
          JOIN public.menu_item_modifier_groups j ON j.modifier_group_id=m.modifier_group_id
          JOIN public.modifier_groups g ON g.id=j.modifier_group_id
          WHERE m.id=(choice->>'modifierId')::uuid AND j.menu_item_id=food.id
            AND m.is_available AND m.archived_at IS NULL AND g.archived_at IS NULL
          FOR SHARE OF m,j,g;
        IF NOT FOUND OR opt.id=ANY(choices)
           OR opt.price_delta_cents IS DISTINCT FROM (choice->>'priceDeltaCents')::integer
           OR opt.name IS DISTINCT FROM choice->>'name'
           THEN RAISE EXCEPTION 'bot_item_changed'; END IF;
        choices := array_append(choices,opt.id);
        unit_price := unit_price + opt.price_delta_cents;
        INSERT INTO public.order_item_modifiers(order_item_id,modifier_id,modifier_name,modifier_price_delta_cents)
          VALUES(line_id,opt.id,opt.name,opt.price_delta_cents);
      END LOOP;
      FOR item_group IN
        SELECT g.id, greatest(g.min_selections, CASE WHEN j.is_required THEN 1 ELSE 0 END) AS minimum,
               g.max_selections AS maximum
          FROM public.menu_item_modifier_groups j JOIN public.modifier_groups g ON g.id=j.modifier_group_id
          WHERE j.menu_item_id=food.id AND g.archived_at IS NULL FOR SHARE OF j,g
      LOOP
        SELECT count(*) INTO selected FROM public.modifiers
          WHERE id=ANY(choices) AND modifier_group_id=item_group.id;
        IF selected NOT BETWEEN item_group.minimum AND item_group.maximum THEN
          RAISE EXCEPTION 'bot_item_changed'; END IF;
      END LOOP;
      IF unit_price < 0 THEN RAISE EXCEPTION 'bot_item_changed'; END IF;
      UPDATE public.order_items SET line_total_cents=unit_price*qty WHERE id=line_id;
      amount := amount + unit_price*qty;
    END LOOP;
    IF amount NOT BETWEEN 1 AND 99999999 THEN RAISE EXCEPTION 'bot_item_changed'; END IF;
    UPDATE public.orders SET subtotal_cents=amount,total_cents=amount WHERE id=ticket.id RETURNING * INTO ticket;
    UPDATE public.bot_sessions SET pending_order_id=ticket.id,current_state='awaiting_payment',
      address_json=NULL,last_event_token=p_token WHERE id=s.id;
  END IF;

  RETURN jsonb_build_object('order_id',ticket.id,'order_number',ticket.order_number,
    'display_code',ticket.display_code,'kitchen_lead_minutes',ticket.kitchen_lead_minutes,
    'customer_id',ticket.customer_id,'total_cents',ticket.total_cents,'stripe_session_id',ticket.stripe_session_id,
    'expires_at',floor(extract(epoch FROM ticket.created_at))+3600);
END;
$$;


-- Claim a bounded, fair set: unchecked rows first, then least recently polled.
-- Only the installation that created a pending checkout may reconcile it.
CREATE FUNCTION public.list_telegram_pickup_reconciliation(p_limit integer,p_binding text)
RETURNS TABLE(order_id uuid,bot_session_id uuid,order_number text,customer_id uuid,display_code text,
  total_cents integer,status text,created_at timestamptz,stripe_session_id text)
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  WITH batch AS (
    SELECT m.order_id FROM public.telegram_pickup_orders m
      JOIN public.orders o ON o.id=m.order_id
      WHERE m.binding=p_binding AND o.source='telegram' AND o.delivery_type='self_pickup'
        AND o.payment_method='stripe' AND o.status='pending' AND o.bot_session_id IS NOT NULL
        AND (m.checked_at IS NULL OR m.checked_at < now()-interval '70 seconds')
        AND ((o.stripe_session_id IS NOT NULL AND o.created_at < now()-interval '2 minutes')
          OR o.created_at < now()-interval '31 minutes')
      ORDER BY m.checked_at NULLS FIRST,o.created_at,m.order_id
      LIMIT greatest(1,least(coalesce(p_limit,5),25)) FOR UPDATE OF m SKIP LOCKED
  ), leased AS (
    UPDATE public.telegram_pickup_orders m SET checked_at=now()
      FROM batch WHERE m.order_id=batch.order_id RETURNING m.order_id
  )
  SELECT o.id,o.bot_session_id,o.order_number::text,o.customer_id,o.display_code::text,
    o.total_cents::integer,o.status::text,o.created_at,o.stripe_session_id::text
    FROM leased JOIN public.orders o ON o.id=leased.order_id;
$$;

CREATE FUNCTION public.record_telegram_pickup_issue(p_order_id uuid,p_binding text,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- A payment success cannot repair a customer identity mismatch. Keep it
  -- visible until an operator verifies and clears the affected order.
  UPDATE public.telegram_pickup_orders SET
    issue_code=CASE WHEN issue_code='recipient_mismatch' THEN issue_code ELSE p_code END,
    issue_at=CASE WHEN issue_code='recipient_mismatch' THEN issue_at WHEN p_code IS NULL THEN NULL ELSE now() END
    WHERE order_id=p_order_id AND binding=p_binding;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.queue_telegram_pickup_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE event_name text; buyer text; kitchen text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.telegram_pickup_orders m WHERE m.order_id=NEW.id) THEN RETURN NEW; END IF;
  event_name := CASE WHEN NEW.status IN ('picked_up','delivered') THEN 'collected' ELSE NEW.status END;
  IF event_name NOT IN ('preparing','ready','collected','cancelled') THEN RETURN NEW; END IF;
  -- Don't deliver old "preparing" after a ticket has already moved on.
  UPDATE public.telegram_pickup_outbox SET state='superseded',lease_token=NULL,lease_until=NULL
    WHERE order_id=NEW.id AND stage<>event_name AND state IN ('queued','leased','failed');
  SELECT s.platform_user_id INTO buyer FROM public.bot_sessions s
    JOIN public.customers c ON c.id=NEW.customer_id AND c.telegram_id=s.platform_user_id
    WHERE s.id=NEW.bot_session_id AND s.platform='telegram';
  IF coalesce(buyer,'') !~ '^[1-9][0-9]*$' THEN
    UPDATE public.telegram_pickup_orders SET issue_code='recipient_mismatch',issue_at=now() WHERE order_id=NEW.id;
  ELSE
    INSERT INTO public.telegram_pickup_outbox(order_id,audience,stage,target_hash)
      VALUES (NEW.id,'customer',event_name,sha256(convert_to(buyer,'UTF8'))) ON CONFLICT DO NOTHING;
  END IF;
  IF event_name='preparing' THEN
    SELECT telegram_kitchen_group_chat_id INTO kitchen FROM public.store_settings ORDER BY created_at,id LIMIT 1;
    IF kitchen ~ '^-[0-9]+$' THEN
      INSERT INTO public.telegram_pickup_outbox(order_id,audience,stage,target_hash)
        VALUES (NEW.id,'kitchen',event_name,sha256(convert_to(kitchen,'UTF8'))) ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER queue_telegram_pickup_status AFTER UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (NEW.source='telegram' AND NEW.bot_session_id IS NOT NULL
     AND NEW.delivery_type='self_pickup' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.queue_telegram_pickup_status();

CREATE FUNCTION public.claim_telegram_pickup_notifications(p_binding text,p_limit integer)
RETURNS TABLE(id uuid,claim_token uuid,attempt integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- A process that disappears after its final send needs human review.
  UPDATE public.telegram_pickup_outbox n SET state='failed',outcome='lease_exhausted',lease_until=NULL,lease_token=NULL
    FROM public.telegram_pickup_orders m WHERE n.order_id=m.order_id AND m.binding=p_binding
      AND n.state='leased' AND n.attempts>=6 AND n.lease_until<=now();
  RETURN QUERY
    WITH batch AS (
      SELECT n.id FROM public.telegram_pickup_outbox n
      JOIN public.telegram_pickup_orders m ON n.order_id=m.order_id
      WHERE m.binding=p_binding AND n.attempts<6 AND
        ((n.state='queued' AND n.due_at<=now()) OR (n.state='leased' AND n.lease_until<=now()))
      ORDER BY n.created_at,n.id LIMIT greatest(1,least(coalesce(p_limit,4),10)) FOR UPDATE OF n SKIP LOCKED
    )
    UPDATE public.telegram_pickup_outbox n SET state='leased',attempts=n.attempts+1,
        lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
      FROM batch WHERE n.id=batch.id RETURNING n.id,n.lease_token,n.attempts::integer;
END;
$$;

-- Re-read the authoritative state immediately before sending. Never redirect
-- an old status to a new owner, customer, group or installation.
CREATE FUNCTION public.telegram_pickup_notification_payload(p_binding text,p_id uuid,p_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  job public.telegram_pickup_outbox%ROWTYPE;
  ticket public.orders%ROWTYPE;
  recipient text;
  items jsonb;
BEGIN
  SELECT n.* INTO job FROM public.telegram_pickup_outbox n
    JOIN public.telegram_pickup_orders m ON m.order_id=n.order_id
    WHERE n.id=p_id AND m.binding=p_binding AND n.lease_token=p_token
      AND n.state='leased' AND n.lease_until>now();
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO ticket FROM public.orders o WHERE o.id=job.order_id AND o.source='telegram'
    AND o.delivery_type='self_pickup' AND o.bot_session_id IS NOT NULL
    AND (CASE WHEN o.status IN ('picked_up','delivered') THEN 'collected' ELSE o.status END)=job.stage;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF job.audience='customer' THEN
    SELECT s.platform_user_id INTO recipient FROM public.bot_sessions s
      JOIN public.customers c ON c.id=ticket.customer_id AND c.telegram_id=s.platform_user_id
      WHERE s.id=ticket.bot_session_id AND s.platform='telegram';
  ELSE
    SELECT telegram_kitchen_group_chat_id INTO recipient FROM public.store_settings ORDER BY created_at,id LIMIT 1;
    SELECT jsonb_agg(jsonb_build_object('name',i.menu_item_name,'quantity',i.quantity,
        'options',(SELECT jsonb_agg(x.modifier_name ORDER BY x.id)
          FROM public.order_item_modifiers x WHERE x.order_item_id=i.id)) ORDER BY i.id)
      INTO items FROM public.order_items i WHERE i.order_id=ticket.id;
  END IF;
  IF recipient IS NULL OR sha256(convert_to(recipient,'UTF8'))<>job.target_hash THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('target',recipient,'audience',job.audience,'stage',job.stage,
     'code',coalesce(nullif(btrim(ticket.display_code),''),ticket.order_number),'total',ticket.total_cents,
     'minutes',ticket.kitchen_lead_minutes,'items',items);
END;
$$;

CREATE FUNCTION public.finish_telegram_pickup_notification(
  p_binding text,p_id uuid,p_token uuid,p_outcome text,p_wait_seconds integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent','retry','rejected','recipient_mismatch','superseded') THEN
    RAISE EXCEPTION 'invalid_notice_outcome';
  END IF;
  UPDATE public.telegram_pickup_outbox n SET outcome=p_outcome,
    state=CASE WHEN p_outcome='sent' THEN 'sent' WHEN p_outcome='superseded' THEN 'superseded'
      WHEN p_outcome='retry' AND n.attempts<6 THEN 'queued' ELSE 'failed' END,
    due_at=now()+make_interval(secs=>greatest(15*(1<<(n.attempts-1)),least(coalesce(p_wait_seconds,0),86400))),
    sent_at=CASE WHEN p_outcome='sent' THEN now() ELSE NULL END,lease_token=NULL,lease_until=NULL
    FROM public.telegram_pickup_orders m WHERE n.order_id=m.order_id AND m.binding=p_binding
      AND n.id=p_id AND n.lease_token=p_token AND n.state='leased' AND n.lease_until>now();
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.telegram_pickup_health(p_binding text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object(
    'failed_notices',(SELECT count(*) FROM public.telegram_pickup_outbox n
      JOIN public.telegram_pickup_orders m ON m.order_id=n.order_id WHERE m.binding=p_binding AND n.state='failed'),
    'overdue_notices',(SELECT count(*) FROM public.telegram_pickup_outbox n
      JOIN public.telegram_pickup_orders m ON m.order_id=n.order_id WHERE m.binding=p_binding
      AND ((n.state='queued' AND n.due_at<now()-interval '3 minutes')
        OR (n.state='leased' AND n.lease_until<now()))),
    'payment_issues',(SELECT count(*) FROM public.telegram_pickup_orders m
       WHERE m.binding=p_binding AND m.issue_code IS NOT NULL),
    'stale_pending',(SELECT count(*) FROM public.telegram_pickup_orders m JOIN public.orders o
       ON o.id=m.order_id WHERE m.binding=p_binding AND o.status='pending' AND o.created_at<now()-interval '70 minutes'));
$$;

REVOKE ALL ON FUNCTION public.list_telegram_pickup_reconciliation(integer,text),
  public.record_telegram_pickup_issue(uuid,text,text),public.queue_telegram_pickup_status(),
  public.claim_telegram_pickup_notifications(text,integer),public.telegram_pickup_notification_payload(text,uuid,uuid),
  public.finish_telegram_pickup_notification(text,uuid,uuid,text,integer),public.telegram_pickup_health(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_telegram_pickup_reconciliation(integer,text),
  public.record_telegram_pickup_issue(uuid,text,text),public.claim_telegram_pickup_notifications(text,integer),
  public.telegram_pickup_notification_payload(text,uuid,uuid),
  public.finish_telegram_pickup_notification(text,uuid,uuid,text,integer),public.telegram_pickup_health(text)
  TO service_role;
COMMIT;
