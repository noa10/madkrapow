'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { evaluatePrintHealth, type PrintHealth, type PrintMetrics } from '@/lib/printing/health'

interface MetricsResponse {
  ok: boolean
  enabled: boolean
  metrics: PrintMetrics | null
  error?: string
}

const POLL_MS = 30_000

function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

function Metric({ label, value, tone }: { label: string; value: number; tone?: 'warning' | 'danger' }) {
  const color =
    tone === 'danger' && value > 0
      ? 'text-feedback-danger dark:text-red-600'
      : tone === 'warning' && value > 0
        ? 'text-feedback-warning dark:text-amber-600'
        : 'text-foreground'
  return (
    <div className="rounded-lg border p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-2 text-3xl font-semibold tabular-nums ${color}`}>{value}</p>
    </div>
  )
}

export default function PrintingPage() {
  const [data, setData] = useState<MetricsResponse | null>(null)
  const [health, setHealth] = useState<PrintHealth | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/print/metrics', { cache: 'no-store' })
      const body = (await res.json()) as MetricsResponse
      if (!res.ok) throw new Error(body.error || 'Failed to load print metrics')
      setData(body)
      setHealth(body.metrics ? evaluatePrintHealth(body.metrics) : null)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load print metrics')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [load])

  if (loading) {
    return <div className="p-6 text-sm text-muted-foreground">Loading print metrics…</div>
  }

  if (error && !data) {
    return (
      <div className="space-y-4 p-6">
        <p className="text-sm text-feedback-danger dark:text-red-600">{error}</p>
        <Button variant="outline" onClick={() => void load()}>
          <RefreshCw className="mr-2 h-4 w-4" /> Retry
        </Button>
      </div>
    )
  }

  if (!data?.enabled) {
    return (
      <div className="space-y-4 p-6">
        <h1 className="text-2xl font-semibold">Printing</h1>
        <p className="text-sm text-muted-foreground">
          Print queue V2 is paused. Auto-printing is off — no jobs are claimed
          — while manual reprints keep working. Set PRINT_JOBS_V2=true to
          resume, or read the queue metrics once it is enabled.
        </p>
      </div>
    )
  }

  const metrics = data.metrics!
  const healthy = health?.healthy ?? true

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Printing</h1>
          <p className="text-sm text-muted-foreground">
            Durable print queue health and throughput. Refreshes every 30 seconds.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Badge
            variant={healthy ? 'secondary' : 'destructive'}
            className={healthy ? 'bg-feedback-success-soft text-feedback-success dark:bg-emerald-600 dark:text-white' : undefined}
          >
            {healthy ? 'Healthy' : 'Needs attention'}
          </Badge>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className="mr-2 h-4 w-4" /> Refresh
          </Button>
        </div>
      </div>

      {error && <p className="text-sm text-feedback-danger dark:text-red-600">{error}</p>}

      {health && !healthy && (
        <Card className="border-red-200 bg-red-50">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base text-red-700">
              <AlertTriangle className="h-4 w-4" /> Alerts
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-inside list-disc space-y-1 text-sm text-red-700">
              {health.alerts.map((alert) => (
                <li key={alert}>{alert}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {healthy && (
        <div className="flex items-center gap-2 text-sm text-emerald-700">
          <CheckCircle2 className="h-4 w-4" /> No print queue alerts.
        </div>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Jobs right now
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Metric label="Pending" value={metrics.jobs.pending} tone="warning" />
          <Metric label="Printing" value={metrics.jobs.printing} />
          <Metric label="Printed (24h)" value={metrics.jobs.printed} />
          <Metric label="Failed (24h)" value={metrics.jobs.failed} tone="danger" />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Last 24 hours
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <Metric label="Claimed" value={metrics.events.claimed} />
          <Metric label="Printed" value={metrics.events.printed} />
          <Metric label="Ack failed" value={metrics.events.ack_failed} tone="danger" />
          <Metric label="Lease expiries" value={metrics.events.lease_expired} tone="warning" />
          <Metric label="Expired" value={metrics.events.expired ?? 0} tone="warning" />
          <Metric label="Retried" value={metrics.events.retried} />
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Oldest pending job</CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold tabular-nums">
            {formatAge(metrics.oldest_pending_age_seconds)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Stuck leases</CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold tabular-nums">
            {metrics.stuck_leases}
          </CardContent>
        </Card>
      </section>
    </div>
  )
}
