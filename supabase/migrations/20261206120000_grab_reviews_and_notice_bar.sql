-- Grab reviews mirror + editable homepage notice bar.
--
-- `grab_reviews` is a public, read-only mirror of the merchant's GrabFood
-- feedback. grab-fetcher-bot (a separate repo/process) owns the writes: its
-- daily feedback job upserts each review keyed on Grab's reviewID, using the
-- service role. The storefront only ever reads with the anon key, so the table
-- carries no customer identifiers beyond the display name the bot already
-- trims to a first name.
--
-- The notice bar lives on `store_branding` rather than `store_settings`: it is
-- public storefront copy, and branding is the table already broadcast over
-- realtime to anonymous subscribers.

BEGIN;

CREATE TABLE public.grab_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Grab's own id. The unique constraint is the upsert key, so re-running the
  -- sync can never duplicate a review.
  review_id text NOT NULL UNIQUE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  description text NOT NULL DEFAULT '',
  -- Display name only (first name, trimmed by the bot). Never the full profile.
  customer_name text NOT NULL DEFAULT '',
  review_created_at timestamptz NOT NULL,
  recommended_items text[] NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'grabfood',
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The storefront asks for the newest reviews first.
CREATE INDEX grab_reviews_recent_idx
  ON public.grab_reviews (review_created_at DESC);

ALTER TABLE public.grab_reviews ENABLE ROW LEVEL SECURITY;

-- Reviews are public content: the homepage renders them for anonymous
-- visitors. Writes are deliberately not granted to anon/authenticated — only
-- the service role (the bot) may sync.
DROP POLICY IF EXISTS "grab_reviews_public_select" ON public.grab_reviews;
CREATE POLICY "grab_reviews_public_select"
ON public.grab_reviews FOR SELECT
USING (true);

GRANT SELECT ON public.grab_reviews TO anon, authenticated;
-- Supabase's default privileges grant ALL on new public tables, so the SELECT
-- grant above would otherwise arrive alongside write access. Strip it: nothing
-- but the service role may write a review.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.grab_reviews FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.grab_reviews TO service_role;

-- Notice bar settings. `notice_enabled` defaults to true so the bar is live as
-- soon as this migration lands; the copy is neutral and needs no offer claim.
ALTER TABLE public.store_branding
  ADD COLUMN IF NOT EXISTS notice_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notice_text text NOT NULL
    DEFAULT 'Fresh Thai street food, cooked to order — order now for pickup or delivery',
  -- Seconds for one full pass. Bounded so an admin cannot set a speed that is
  -- unreadable (sub-5s) or looks frozen (over two minutes).
  ADD COLUMN IF NOT EXISTS notice_speed_seconds integer NOT NULL DEFAULT 24
    CHECK (notice_speed_seconds BETWEEN 5 AND 120),
  ADD COLUMN IF NOT EXISTS notice_bg_color text NOT NULL DEFAULT '#00B14F',
  ADD COLUMN IF NOT EXISTS notice_text_color text NOT NULL DEFAULT '#FFFFFF';

COMMIT;
