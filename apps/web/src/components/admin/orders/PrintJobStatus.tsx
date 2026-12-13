'use client'

import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { isUncertainPrint } from '@/lib/printing/outcome'
import type { PrintJob, PrintJobStatus as PrintJobState } from '@/lib/printing/ack'

export const PRINT_JOB_POLL_INTERVAL_MS = 5000

const JOB_TYPE_LABELS: Record<string, string> = {
  kitchen_docket: 'Kitchen docket',
  receipt: 'Receipt',
  grabfood_ticket: 'Grab ticket',
}

const STATUS_LABELS: Record<PrintJobState, string> = {
  pending: 'Pending',
  printing: 'Printing',
  printed: 'Printed',
  failed: 'Failed',
}

const STATUS_BADGE_VARIANTS: Record<
  PrintJobState,
  'secondary' | 'default' | 'outline' | 'destructive'
> = {
  pending: 'secondary',
  printing: 'default',
  printed: 'outline',
  failed: 'destructive',
}

export function printJobTypeLabel(type: string): string {
  return JOB_TYPE_LABELS[type] ?? type
}

export function isPrintJobPollingActive(jobs: PrintJob[]): boolean {
  return jobs.some((job) => job.status === 'pending' || job.status === 'printing')
}

function JobStatusBadge({ status, uncertain = false }: { status: PrintJobState; uncertain?: boolean }) {
  return <Badge variant={STATUS_BADGE_VARIANTS[status]}>{uncertain ? 'Check printer' : STATUS_LABELS[status]}</Badge>
}

function PrintJobStatusSkeleton() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Print jobs</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-3" aria-label="Loading print job status">
          <div className="h-10 animate-pulse rounded-md bg-muted" />
          <div className="h-10 animate-pulse rounded-md bg-muted" />
        </div>
      </CardContent>
    </Card>
  )
}

export function PrintJobStatus({
  orderId,
  canRetry = true,
}: {
  orderId: string
  canRetry?: boolean
}) {
  const [jobs, setJobs] = useState<PrintJob[] | null>(null)
  const [loading, setLoading] = useState(true)
  // `null` until the first status response says the queue is on: the queue is
  // off by default, so rendering the skeleton first would flash a card that
  // then vanishes.
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [retryError, setRetryError] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    let inFlight = false
    let refreshQueued = false
    let interval: ReturnType<typeof setInterval> | null = null
    let shouldPoll = true

    function stopPolling() {
      if (interval !== null) {
        clearInterval(interval)
        interval = null
      }
    }

    function startPolling() {
      if (interval !== null || !shouldPoll) return
      interval = setInterval(() => {
        if (!document.hidden) void refresh()
      }, PRINT_JOB_POLL_INTERVAL_MS)
    }

    async function refresh() {
      if (inFlight) {
        refreshQueued = true
        return
      }
      inFlight = true
      try {
        const res = await fetch(`/api/print/jobs/status?order_id=${encodeURIComponent(orderId)}`, {
          cache: 'no-store',
        })
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean
          enabled?: boolean
          jobs?: PrintJob[]
          error?: string
        } | null
        if (!res.ok) throw new Error(payload?.error || 'Failed to load print job status')
        if (disposed) return
        // The durable queue is off: nothing claims these rows, so the card
        // would show "Pending" forever and poll every 5s for no reason.
        if (payload?.enabled === false) {
          setEnabled(false)
          setJobs(null)
          setLoadError(null)
          shouldPoll = false
          stopPolling()
          return
        }
        setEnabled(true)
        const nextJobs = Array.isArray(payload?.jobs) ? payload.jobs : []
        setJobs(nextJobs)
        setLoadError(null)
        shouldPoll = isPrintJobPollingActive(nextJobs)
        if (shouldPoll) startPolling()
        else stopPolling()
      } catch (err) {
        if (disposed) return
        setLoadError(err instanceof Error ? err.message : 'Failed to load print job status')
      } finally {
        inFlight = false
        if (!disposed) {
          setLoading(false)
          if (refreshQueued) {
            refreshQueued = false
            void refresh()
          }
        }
      }
    }

    void refresh()

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopPolling()
        return
      }
      void refresh()
      startPolling()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      disposed = true
      stopPolling()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [orderId, refreshToken])

  const refreshNow = () => {
    setLoadError(null)
    setRetryError(null)
    if (jobs === null) setLoading(true)
    setRefreshToken((token) => token + 1)
  }

  const handleRetry = async (job: PrintJob, resolution?: 'reprint' | 'verified_printed') => {
    if (resolution && !window.confirm(resolution === 'reprint'
      ? 'Have you checked the printer? Only reprint if the original did not come out or you need another copy.'
      : 'Confirm that you physically checked and found the original print.')) return
    setRetryingId(job.id)
    setRetryError(null)
    try {
      const res = await fetch(`/api/print/jobs/${encodeURIComponent(job.id)}/retry`, {
        method: 'POST',
        ...(resolution ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ resolution, expected_updated_at: job.updated_at }),
        } : {}),
      })
      const payload = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) throw new Error(payload?.error || 'Failed to retry print job')
      setRefreshToken((token) => token + 1)
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : 'Failed to retry print job')
    } finally {
      setRetryingId(null)
    }
  }

  if (enabled === false) return null

  if (loading) return enabled === true ? <PrintJobStatusSkeleton /> : null

  if (loadError && jobs === null) {
    return (
      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle>Print jobs</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p role="alert" className="text-sm text-destructive">
            Unable to load print job status. {loadError}
          </p>
          <Button variant="outline" size="sm" onClick={refreshNow}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" />
            Try again
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Print jobs</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {loadError && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2">
            <p role="alert" className="text-xs text-destructive">
              Unable to refresh print job status. Showing the last known state.
            </p>
            <Button variant="outline" size="sm" onClick={refreshNow}>
              Try again
            </Button>
          </div>
        )}
        {retryError && (
          <p role="alert" className="text-xs text-destructive">
            {retryError}
          </p>
        )}
        {jobs && jobs.length > 0 ? (
          <ul className="space-y-2">
            {jobs.map((job) => (
              <li
                key={job.id}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-2"
              >
                <span className="text-sm font-medium">{printJobTypeLabel(job.job_type)}</span>
                <JobStatusBadge status={job.status} uncertain={isUncertainPrint(job.last_error)} />
                {job.attempts > 0 && (
                  <span className="text-xs text-muted-foreground">Attempts: {job.attempts}</span>
                )}
                {job.last_error && (
                  <p className="w-full text-xs text-destructive">{isUncertainPrint(job.last_error)
                    ? 'No automatic reprint. Check the printer for the original before choosing an action.'
                    : job.last_error}</p>
                )}
                {job.status === 'failed' && canRetry && isUncertainPrint(job.last_error) && (
                  <div className="ml-auto flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" disabled={retryingId === job.id}
                      onClick={() => void handleRetry(job, 'verified_printed')}>
                      Confirm paper printed
                    </Button>
                    <Button variant="outline" size="sm" disabled={retryingId === job.id}
                      onClick={() => void handleRetry(job, 'reprint')}>
                      Reprint after checking
                    </Button>
                  </div>
                )}
                {job.status === 'failed' && canRetry && !isUncertainPrint(job.last_error) && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-auto"
                    onClick={() => void handleRetry(job)}
                    disabled={retryingId === job.id}
                  >
                    {retryingId === job.id ? (
                      <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-2 h-3.5 w-3.5" />
                    )}
                    Retry
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No print jobs for this order.</p>
        )}
      </CardContent>
    </Card>
  )
}
