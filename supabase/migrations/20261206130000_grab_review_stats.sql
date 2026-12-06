-- Whole-table review totals for the homepage showcase.
--
-- The storefront only reads the newest 300 rows (GRAB_REVIEW_FETCH_LIMIT) to
-- pick quote cards, but the "4.5 from 128 GrabFood reviews" header must stay
-- true as the fetcher bot adds reviews daily. Computing count/avg in the
-- database keeps that exact without shipping every row to the server.
create or replace function public.grab_review_stats()
returns table (review_count bigint, average_rating numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select count(*)::bigint as review_count,
         round(avg(rating)::numeric, 2) as average_rating
  from public.grab_reviews;
$$;

comment on function public.grab_review_stats() is
  'Total Grab review count and average rating for the storefront showcase.';

grant execute on function public.grab_review_stats() to anon, authenticated;
