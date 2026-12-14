-- Read-only release gate. Run using psql -X -v ON_ERROR_STOP=1 against the
-- restored, isolated database as the restore administrator. No application RPC
-- is invoked. Compare named objects, not a historical total of granted objects.
DO $verify$
DECLARE
  api_role text;
  subject record;
  object_id oid;
  owner_id oid;
  expected boolean;
  dependency text;
BEGIN
  SET LOCAL search_path = pg_catalog, pg_temp;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_roles
      WHERE rolname = api_role AND NOT rolsuper
        AND rolbypassrls = (api_role = 'service_role')
    ) THEN
      RAISE EXCEPTION 'Offline POS ACL: missing or unexpected role attributes: %', api_role;
    END IF;
  END LOOP;
  IF pg_has_role('anon', 'authenticated', 'MEMBER')
      OR pg_has_role('anon', 'service_role', 'MEMBER')
      OR pg_has_role('authenticated', 'service_role', 'MEMBER') THEN
    RAISE EXCEPTION 'Offline POS ACL: unexpected membership between API roles';
  END IF;

  -- SECURITY INVOKER reports need underlying table access as well as view
  -- grants. Missing policies must not be worked around by disabling RLS.
  IF to_regnamespace('auth') IS NULL
     OR NOT has_schema_privilege('authenticated', 'auth', 'USAGE')
     OR has_function_privilege('authenticated', to_regprocedure('auth.uid()'), 'EXECUTE') IS NOT TRUE
     OR has_function_privilege('authenticated', to_regprocedure('auth.jwt()'), 'EXECUTE') IS NOT TRUE THEN
    RAISE EXCEPTION 'Offline POS ACL: missing managed auth prerequisites for staff reports';
  END IF;
  FOREACH dependency IN ARRAY ARRAY[
    'public.orders', 'public.payments', 'public.refunds',
    'public.order_items', 'public.menu_items', 'public.categories'
  ] LOOP
    object_id := to_regclass(dependency);
    IF NOT EXISTS (SELECT FROM pg_class WHERE oid = object_id AND relrowsecurity)
       OR NOT has_table_privilege('authenticated', object_id, 'SELECT')
       OR NOT has_table_privilege('service_role', object_id, 'SELECT') THEN
      RAISE EXCEPTION 'Offline POS ACL: report dependency missing SELECT or RLS: %', dependency;
    END IF;
  END LOOP;

  FOR subject IN SELECT * FROM (VALUES
    ('public.guard_pos_local_print()',                              false, false),
    ('public.create_pos_order(uuid,jsonb,jsonb)',                  false, true),
    ('public.create_pos_order_once(uuid,jsonb,jsonb)',             false, true),
    ('public.claim_print_jobs(text,integer)',                      false, true),
    ('public.ack_print_job(uuid,boolean,text,uuid)',               false, true),
    ('public.retry_print_job(uuid)',                               false, true),
    ('public.resolve_uncertain_print_job(uuid,text,timestamptz)',  false, true),
    ('public.analytics_top_items(date,date)',                      true,  true),
    ('public.analytics_order_sources(date,date)',                  true,  true)
  ) AS required(signature, staff, backend) LOOP
    object_id := to_regprocedure(subject.signature);
    SELECT proowner INTO owner_id FROM pg_proc
    WHERE oid = object_id AND prokind = 'f' AND prosecdef = (NOT subject.staff);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Offline POS ACL: missing function or wrong execution mode: %', subject.signature;
    END IF;
    -- A total count or direct ACL alone misses PUBLIC defaults, grants through
    -- other roles, and grant options. Check both ACL entries and effective use.
    IF EXISTS (
      SELECT FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
      WHERE p.oid = object_id AND a.grantee <> p.proowner
        AND (a.is_grantable OR a.grantee NOT IN ('authenticated'::regrole, 'service_role'::regrole))
    ) THEN
      RAISE EXCEPTION 'Offline POS ACL: unexpected function grant: %', subject.signature;
    END IF;
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      expected := (api_role = 'authenticated' AND subject.staff)
               OR (api_role = 'service_role' AND subject.backend);
      IF pg_has_role(api_role, owner_id, 'MEMBER')
          OR has_function_privilege(api_role, object_id, 'EXECUTE') IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'Offline POS ACL: incorrect EXECUTE for % on %', api_role, subject.signature;
      END IF;
    END LOOP;
  END LOOP;

  FOR subject IN SELECT * FROM (VALUES
    ('public.pos_order_transactions', false),
    ('public.sales_report_paid_orders', true),
    ('public.analytics_daily_business_summary', true)
  ) AS required(relation, report) LOOP
    object_id := to_regclass(subject.relation);
    SELECT relowner INTO owner_id FROM pg_class
    WHERE oid = object_id AND (
      (subject.report AND relkind = 'v' AND 'security_invoker=true' = ANY(reloptions))
      OR (NOT subject.report AND relkind = 'r' AND relrowsecurity)
    );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Offline POS ACL: missing relation or wrong RLS/invoker mode: %', subject.relation;
    END IF;
    IF EXISTS (
      SELECT FROM pg_class c
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS a
      WHERE c.oid = object_id AND a.grantee <> c.relowner
        AND (a.is_grantable OR a.privilege_type <> 'SELECT'
          OR a.grantee NOT IN ('authenticated'::regrole, 'service_role'::regrole))
    ) OR EXISTS (
      SELECT FROM pg_attribute WHERE attrelid = object_id AND attnum > 0
        AND NOT attisdropped AND cardinality(attacl) > 0
    ) THEN
      RAISE EXCEPTION 'Offline POS ACL: unexpected table or column grant: %', subject.relation;
    END IF;
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      expected := api_role = 'service_role' OR (api_role = 'authenticated' AND subject.report);
      IF pg_has_role(api_role, owner_id, 'MEMBER')
          OR has_table_privilege(api_role, object_id, 'SELECT') IS DISTINCT FROM expected
          OR has_table_privilege(api_role, object_id, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR (expected AND NOT has_schema_privilege(api_role, 'public', 'USAGE')) THEN
        RAISE EXCEPTION 'Offline POS ACL: incorrect relation access for % on %', api_role, subject.relation;
      END IF;
    END LOOP;
  END LOOP;

  IF NOT EXISTS (
    SELECT FROM pg_trigger
    WHERE tgrelid = to_regclass('public.print_jobs') AND tgname = 'trg_guard_pos_local_print'
      AND tgfoid = to_regprocedure('public.guard_pos_local_print()') AND tgenabled IN ('O','A')
  ) THEN
    RAISE EXCEPTION 'Offline POS ACL: local print suppression trigger missing or disabled';
  END IF;
END;
$verify$;
