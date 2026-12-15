-- Server-only Telegram pickup pilot. No public checkout endpoint or changes to store flags.
BEGIN;
ALTER TABLE public.bot_sessions
  ADD COLUMN draft_modifiers jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN draft_key text,
  ADD COLUMN pending_order_id uuid,
  -- The trigger consumes the claim token on each handler write and stores NULL.
  ADD COLUMN last_event_token uuid;

-- Do not create a second PostgREST relationship to orders: the reverse pointer
-- is only a guard on the currently reserved attempt, not an order history link.
CREATE UNIQUE INDEX bot_sessions_pending_attempt ON public.bot_sessions(pending_order_id)
  WHERE pending_order_id IS NOT NULL;
REVOKE ALL ON public.bot_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.bot_sessions TO service_role;

-- Retain only hashes of inbound IDs, no text or payment URLs. On a pilot DB,
-- remove completed receipts older than 30 days after the retry window.
CREATE TABLE public.bot_event_receipts (
  event_key bytea PRIMARY KEY,
  actor_key bytea NOT NULL,
  lease_token uuid UNIQUE,
  lease_until timestamptz,
  mutated boolean NOT NULL DEFAULT false,
  completed_at timestamptz
);
CREATE INDEX bot_event_receipts_actor ON public.bot_event_receipts(actor_key, lease_until)
  WHERE completed_at IS NULL;
ALTER TABLE public.bot_event_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bot_event_receipts FROM PUBLIC, anon, authenticated, service_role;

-- Do not hold a DB transaction open over a provider request. Only one event
-- per chat at once. Return "busy" (retryable by provider), never ack in flight.
CREATE FUNCTION public.claim_bot_event(
  p_platform text, p_user_id text, p_event_id text, p_token uuid
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor bytea := sha256(convert_to(p_platform || ':' || p_user_id, 'UTF8'));
  event_hash bytea := sha256(convert_to(p_platform || ':' || p_event_id, 'UTF8'));
  receipt public.bot_event_receipts%ROWTYPE;
BEGIN
  IF p_platform IS DISTINCT FROM 'telegram' OR coalesce(length(p_event_id),0) NOT BETWEEN 1 AND 512
     OR coalesce(length(p_user_id),0) NOT BETWEEN 1 AND 256 OR p_token IS NULL THEN
    RAISE EXCEPTION 'bot_event_invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(encode(actor, 'hex'), 0));
  SELECT * INTO receipt FROM public.bot_event_receipts WHERE event_key = event_hash FOR UPDATE;
  IF FOUND AND receipt.actor_key <> actor THEN RAISE EXCEPTION 'bot_event_invalid'; END IF;
  IF receipt.completed_at IS NOT NULL THEN RETURN 'done'; END IF;
  IF EXISTS (SELECT 1 FROM public.bot_event_receipts
              WHERE actor_key = actor AND completed_at IS NULL AND lease_until > clock_timestamp()) THEN
    RETURN 'busy';
  END IF;
  INSERT INTO public.bot_event_receipts(event_key,actor_key,lease_token,lease_until)
    VALUES (event_hash,actor,p_token,clock_timestamp()+interval '90 seconds')
  ON CONFLICT (event_key) DO UPDATE
    SET lease_token = excluded.lease_token, lease_until = excluded.lease_until
    WHERE bot_event_receipts.actor_key = excluded.actor_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'bot_event_invalid'; END IF;
  RETURN CASE WHEN receipt.mutated THEN 'recover' ELSE 'start' END;
END;
$$;

CREATE FUNCTION public.finish_bot_event(p_token uuid,p_success boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.bot_event_receipts SET lease_token=NULL, lease_until=NULL,
    completed_at=CASE WHEN p_success THEN clock_timestamp() ELSE NULL END
    WHERE lease_token=p_token AND completed_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.guard_bot_session_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  changed boolean := false;
BEGIN
  IF NEW.platform IS DISTINCT FROM 'telegram' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    changed := (OLD.cart_json,OLD.contact_json,OLD.current_state,OLD.draft_key,OLD.draft_modifiers,
                OLD.selected_item_id,OLD.selected_modifier_group_index)
       IS DISTINCT FROM (NEW.cart_json,NEW.contact_json,NEW.current_state,NEW.draft_key,NEW.draft_modifiers,
                         NEW.selected_item_id,NEW.selected_modifier_group_index);
    IF OLD.pending_order_id IS NOT NULL AND NEW.pending_order_id IS NOT NULL AND changed THEN
      RAISE EXCEPTION 'bot_payment_pending';
    END IF;
    -- Automatic cleanup before dispatch isn't the incoming customer's action.
    IF OLD.last_interaction_at < now() - interval '30 minutes' AND NEW.current_state = 'idle'
       AND OLD.pending_order_id IS NULL THEN changed := false; END IF;
  END IF;
  IF NEW.last_event_token IS NOT NULL THEN
    UPDATE public.bot_event_receipts SET mutated = mutated OR changed
      WHERE lease_token=NEW.last_event_token AND lease_until>clock_timestamp()
        AND actor_key=sha256(convert_to(NEW.platform || ':' || NEW.platform_user_id, 'UTF8'));
    IF NOT FOUND THEN RAISE EXCEPTION 'bot_event_expired'; END IF;
    NEW.last_event_token := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_bot_session_write BEFORE INSERT OR UPDATE ON public.bot_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_bot_session_write();

-- A single session is reused across many orders. The confirmation key is
-- short-lived; the order UUID is the durable Stripe idempotency identity.
CREATE FUNCTION public.reserve_bot_pickup(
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
  IF NOT FOUND OR cfg.telegram_bot_enabled IS NOT TRUE
     OR (NOT p_cancel AND (cfg.pickup_enabled IS NOT TRUE OR cfg.operating_hours IS DISTINCT FROM p_hours))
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
    'customer_id',ticket.customer_id,'total_cents',ticket.total_cents,'stripe_session_id',ticket.stripe_session_id,
    'expires_at',floor(extract(epoch FROM ticket.created_at))+3600);
END;
$$;

CREATE FUNCTION public.attach_bot_pickup(p_session_id uuid,p_order_id uuid,p_stripe_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(length(p_stripe_id),0)=0 THEN RETURN false; END IF;
  UPDATE public.orders o SET stripe_session_id=p_stripe_id
    WHERE o.id=p_order_id AND o.status='pending' AND o.bot_session_id=p_session_id
      AND o.source = 'telegram' AND o.delivery_type='self_pickup'
      AND o.payment_method='stripe' AND (o.stripe_session_id IS NULL OR o.stripe_session_id=p_stripe_id)
      AND EXISTS (SELECT 1 FROM public.bot_sessions WHERE id=p_session_id AND platform='telegram' AND pending_order_id=o.id);
  RETURN FOUND;
END;
$$;

-- Apply the same session lifecycle whether payment is confirmed by the signed
-- Stripe webhook or the existing server verifier. Never clear a newer cart.
CREATE FUNCTION public.settle_bot_pickup_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bot_sessions WHERE id=NEW.bot_session_id AND platform='telegram' AND pending_order_id=NEW.id)
    THEN RETURN NEW; END IF;
  -- Staff can progress the kitchen ticket after payment, but a bare status
  -- edit must not leave a payable link outstanding or manufacture a receipt.
  IF current_setting('role', true) IN ('anon','authenticated') THEN
    RAISE EXCEPTION 'bot_payment_requires_gateway';
  END IF;
  IF NEW.status <> 'cancelled' THEN
    IF NEW.status <> 'preparing' OR NEW.payment_method IS DISTINCT FROM 'stripe'
       OR NEW.stripe_session_id IS NULL OR NEW.stripe_session_id IS DISTINCT FROM OLD.stripe_session_id
       OR NEW.stripe_payment_intent_id IS NULL OR NEW.total_cents IS DISTINCT FROM OLD.total_cents
       THEN RAISE EXCEPTION 'bot_payment_requires_gateway'; END IF;
    -- Verified Stripe finalisation advances pending -> preparing. Commit the
    -- ledger entry in *that* transaction. The shared finaliser finds it by
    -- external_ref and never needs a second insert; a failed insert rolls back.
    INSERT INTO public.payments(order_id,method,amount_cents,currency,status,external_ref,paid_at,raw)
      VALUES(NEW.id,'stripe',NEW.total_cents,'MYR','succeeded',NEW.stripe_session_id,now(),
        jsonb_build_object('provider','stripe','session_id',NEW.stripe_session_id,
                           'amount_total',NEW.total_cents,'currency','myr'))
      ON CONFLICT (external_ref) WHERE external_ref IS NOT NULL DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM public.payments
                   WHERE external_ref=NEW.stripe_session_id AND order_id=NEW.id AND method='stripe'
                     AND amount_cents=NEW.total_cents AND currency='MYR' AND status='succeeded')
      THEN RAISE EXCEPTION 'bot_payment_reconciliation_required'; END IF;
  END IF;
  UPDATE public.bot_sessions
     SET pending_order_id=NULL,draft_key=NULL,draft_modifiers='[]',selected_item_id=NULL,
         selected_modifier_group_index=NULL,address_json=NULL,
         current_state=CASE WHEN NEW.status='cancelled' THEN 'viewing_cart' ELSE 'idle' END,
         cart_json=CASE WHEN NEW.status='cancelled' THEN cart_json ELSE '[]'::jsonb END,
         contact_json=NULL,last_interaction_at=now()
   WHERE id=NEW.bot_session_id AND platform='telegram' AND pending_order_id=NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER settle_bot_pickup_session AFTER UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status<>'pending' AND NEW.bot_session_id IS NOT NULL
    AND NEW.source = 'telegram' AND NEW.delivery_type='self_pickup')
  EXECUTE FUNCTION public.settle_bot_pickup_session();

CREATE FUNCTION public.release_bot_pickup(p_session_id uuid,p_order_id uuid,p_stripe_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
  UPDATE public.orders SET status='cancelled'
    WHERE id=p_order_id AND status='pending' AND bot_session_id=p_session_id
      AND source = 'telegram' AND delivery_type='self_pickup' AND payment_method='stripe'
      AND stripe_session_id IS NOT DISTINCT FROM p_stripe_id
      AND EXISTS (SELECT 1 FROM public.bot_sessions WHERE id=p_session_id AND platform='telegram' AND pending_order_id=p_order_id);
  -- The signed expiry webhook can win the race with an explicit cancel.
  -- Reuse its result only for that same, already cancelled, matching order.
  IF NOT FOUND AND NOT EXISTS (
    SELECT 1 FROM public.orders o JOIN public.bot_sessions s ON s.id=o.bot_session_id
     WHERE o.id=p_order_id AND o.bot_session_id=p_session_id AND o.status='cancelled'
       AND o.stripe_session_id IS NOT DISTINCT FROM p_stripe_id AND o.source='telegram' AND s.platform='telegram'
       AND o.payment_method='stripe' AND o.delivery_type='self_pickup'
       AND s.pending_order_id IS NULL AND s.current_state='viewing_cart'
  ) THEN RAISE EXCEPTION 'bot_session_changed'; END IF;
  SELECT to_jsonb(s) INTO result FROM public.bot_sessions s WHERE s.id=p_session_id;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_bot_session_write(),public.settle_bot_pickup_session(),
  public.claim_bot_event(text,text,text,uuid),public.finish_bot_event(uuid,boolean),
  public.reserve_bot_pickup(uuid,text,text,text,jsonb,boolean,uuid),public.attach_bot_pickup(uuid,uuid,text),
  public.release_bot_pickup(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_bot_event(text,text,text,uuid),
  public.finish_bot_event(uuid,boolean),public.reserve_bot_pickup(uuid,text,text,text,jsonb,boolean,uuid),
  public.attach_bot_pickup(uuid,uuid,text),public.release_bot_pickup(uuid,uuid,text) TO service_role;
COMMIT;
