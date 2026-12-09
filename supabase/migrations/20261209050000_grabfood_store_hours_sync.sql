-- Two-way GrabFood store-hours sync.
--
-- Grab wins: `store_settings.operating_hours` is a mirror of the Grab store
-- schedule, refreshed by /api/cron/grabfood/store-hours. A local edit becomes
-- authoritative only after Grab accepts it, so the edit is staged in
-- `desired_hours` until the push succeeds (or the pull reverts it).
--
-- Grab rate-limits the opening-hours update to 5 calls per 24 hours, so the
-- push path is capped in SQL: a push that would exceed the window is held for
-- the next window instead of being sent and rejected.
--
-- Singleton table: one GrabFood outlet per deployment.

CREATE TABLE public.grabfood_store_hours_sync (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    -- Local edit awaiting a push to Grab; NULL when local mirrors Grab.
    desired_hours JSONB,
    desired_at TIMESTAMPTZ,
    -- What Grab last reported / accepted, for the admin status line.
    last_pulled_hours JSONB,
    last_pulled_at TIMESTAMPTZ,
    last_pushed_hours JSONB,
    last_pushed_at TIMESTAMPTZ,
    last_error TEXT,
    -- Claims keep two cron invocations from pushing at once.
    lease_token UUID,
    lease_until TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0,
    -- Pushes sent inside the current 24h window (Grab allows 5).
    push_count INTEGER NOT NULL DEFAULT 0,
    push_window_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.grabfood_store_hours_sync ENABLE ROW LEVEL SECURITY;

-- Staff read and stage hours through the authenticated client in the admin API
-- (`/api/admin/operating-hours`), which already gates the role server-side; the
-- policy repeats the check so a forged request cannot reach the row.
CREATE POLICY staff_read_grabfood_store_hours_sync
    ON public.grabfood_store_hours_sync
    FOR SELECT
    TO authenticated
    USING (
        (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'manager')
    );

CREATE POLICY staff_stage_grabfood_store_hours_sync
    ON public.grabfood_store_hours_sync
    FOR UPDATE
    TO authenticated
    USING (
        (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'manager')
    )
    WITH CHECK (
        (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'manager')
    );

CREATE POLICY staff_insert_grabfood_store_hours_sync
    ON public.grabfood_store_hours_sync
    FOR INSERT
    TO authenticated
    WITH CHECK (
        (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'manager')
    );

REVOKE ALL ON TABLE public.grabfood_store_hours_sync FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.grabfood_store_hours_sync TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.grabfood_store_hours_sync TO service_role;

/**
 * Lease the pending local edit for one push attempt.
 *
 * Returns no row when nothing is pending, another invocation holds the lease,
 * or the 24h window is full — the caller treats all three as "nothing to do".
 * A stale window is rolled over here so the cap never deadlocks.
 */
CREATE OR REPLACE FUNCTION public.claim_grabfood_store_hours_push(p_token UUID)
RETURNS TABLE (desired_hours JSONB, attempts INTEGER, desired_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    RETURN QUERY
    UPDATE public.grabfood_store_hours_sync s
       SET lease_token = p_token,
           lease_until = NOW() + INTERVAL '2 minutes',
           -- Both expressions read the pre-update row.
           push_window_at = CASE
               WHEN s.push_window_at IS NULL OR s.push_window_at <= NOW() - INTERVAL '24 hours'
               THEN NOW()
               ELSE s.push_window_at
           END,
           push_count = CASE
               WHEN s.push_window_at IS NULL OR s.push_window_at <= NOW() - INTERVAL '24 hours'
               THEN 0
               ELSE s.push_count
           END
     WHERE s.desired_hours IS NOT NULL
       AND (s.lease_until IS NULL OR s.lease_until <= NOW())
       AND (
           s.push_window_at IS NULL
           OR s.push_window_at <= NOW() - INTERVAL '24 hours'
           OR s.push_count < 5
       )
    RETURNING s.desired_hours, s.attempts, s.desired_at;
END;
$$;

/**
 * Record the outcome of one push. Success clears the pending edit; a failure
 * keeps it so the next cron tick retries. Every attempt counts against the
 * window, including rejections — the cap is about calls, not successes.
 *
 * `p_desired_at` identifies the edit this push carried. An edit saved while the
 * push was in flight has a newer `desired_at` and survives, so staff never lose
 * a change to a slow request.
 */
CREATE OR REPLACE FUNCTION public.finish_grabfood_store_hours_push(
    p_token UUID,
    p_desired_at TIMESTAMPTZ,
    p_success BOOLEAN,
    p_pushed JSONB,
    p_error TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    UPDATE public.grabfood_store_hours_sync s
       SET lease_token = NULL,
           lease_until = NULL,
           -- Only the edit this push carried is cleared. A newer edit staged
           -- while the request was in flight stays queued.
           desired_hours = CASE
               WHEN p_success AND (s.desired_at IS NULL OR s.desired_at <= p_desired_at)
               THEN NULL
               ELSE s.desired_hours
           END,
           desired_at = CASE
               WHEN p_success AND (s.desired_at IS NULL OR s.desired_at <= p_desired_at)
               THEN NULL
               ELSE s.desired_at
           END,
           last_pushed_hours = CASE WHEN p_success THEN p_pushed ELSE s.last_pushed_hours END,
           last_pushed_at = CASE WHEN p_success THEN NOW() ELSE s.last_pushed_at END,
           attempts = CASE WHEN p_success THEN 0 ELSE s.attempts + 1 END,
           push_count = s.push_count + 1,
           last_error = LEFT(p_error, 500),
           updated_at = NOW()
     WHERE s.singleton
       AND s.lease_token = p_token
       AND s.lease_until > NOW();
    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_grabfood_store_hours_push(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_grabfood_store_hours_push(UUID, TIMESTAMPTZ, BOOLEAN, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_grabfood_store_hours_push(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_grabfood_store_hours_push(UUID, TIMESTAMPTZ, BOOLEAN, JSONB, TEXT) TO service_role;
