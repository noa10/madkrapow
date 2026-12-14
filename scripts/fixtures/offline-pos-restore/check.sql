SELECT 'orders',count(*),sum(total_cents),md5(string_agg(to_jsonb(t)::text,',' order by id)) FROM orders t;
SELECT 'payments',count(*),sum(amount_cents),md5(string_agg(to_jsonb(t)::text,',' order by id)) FROM payments t;
SELECT 'items',count(*),md5(string_agg(to_jsonb(t)::text,',' order by id)) FROM order_items t;
SELECT 'ledger',count(*),md5(string_agg(to_jsonb(t)::text,',' order by idempotency_key)) FROM pos_order_transactions t;
SELECT 'order events',count(*),md5(string_agg(to_jsonb(t)::text,',' order by id)) FROM order_events t;
SELECT 'print jobs',count(*),md5(string_agg(to_jsonb(t)::text,',' order by id)) FROM print_jobs t;
SELECT 'print events',count(*),md5(string_agg(to_jsonb(t)::text,',' order by id)) FROM print_job_events t;
SELECT 'summary',order_date,order_count,revenue_cents FROM analytics_daily_business_summary order by order_date;
SELECT 'reports',order_number,report_payment_method,report_amount_cents,(report_paid_at at time zone 'Asia/Kuala_Lumpur')::date FROM sales_report_paid_orders order by order_number;
SELECT 'print states', o.order_number, pj.job_type,pj.status, left(pj.last_error,24) FROM orders o left join print_jobs pj on o.id = pj.order_id order by o.order_number,pj.job_type;

-- Compare the actual staff-facing projection as well, not just the owner's
-- totals. The invoker views and analytics functions must work through RLS.
SET request.jwt.claims = '{"role":"authenticated","sub":"99999999-9999-4999-8999-999999999999","app_metadata":{"role":"admin"}}';
SET ROLE authenticated;
SELECT 'staff reports', count(*), sum(report_amount_cents) FROM public.sales_report_paid_orders;
SELECT 'staff summary', sum(order_count), sum(revenue_cents) FROM public.analytics_daily_business_summary;
SELECT 'staff items',public.analytics_top_items(current_date-2,current_date+1)->>'items_sold';
SELECT 'staff sources',public.analytics_order_sources(current_date-2,current_date+1)->0->>'order_count';
RESET ROLE;
