BEGIN;

-- A transient family of failures must not replace an existing actionable
-- alert; a subsequent recovery would otherwise erase that prior issue.
CREATE OR REPLACE FUNCTION public.record_telegram_pickup_issue(p_order_id uuid,p_binding text,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.telegram_pickup_orders SET
    issue_code=CASE WHEN issue_code='recipient_mismatch' OR
      (p_code='processor_unavailable' AND issue_code IS NOT NULL AND issue_code<>p_code)
      THEN issue_code ELSE p_code END,
    issue_at=CASE WHEN issue_code='recipient_mismatch' OR
      (p_code='processor_unavailable' AND issue_code IS NOT NULL AND issue_code<>p_code)
      THEN issue_at WHEN p_code IS NULL THEN NULL ELSE now() END
    WHERE order_id=p_order_id AND binding=p_binding;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.record_telegram_pickup_issue(uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_telegram_pickup_issue(uuid,text,text) TO service_role;

-- A recovered processor read cannot verify or erase an unrelated operator issue.
CREATE FUNCTION public.clear_telegram_pickup_processor_issue(p_order_id uuid, p_binding text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  UPDATE public.telegram_pickup_orders SET issue_code=NULL, issue_at=NULL
    WHERE order_id=p_order_id AND binding=p_binding AND issue_code='processor_unavailable';
$$;

REVOKE ALL ON FUNCTION public.clear_telegram_pickup_processor_issue(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clear_telegram_pickup_processor_issue(uuid,text) TO service_role;

COMMIT;
