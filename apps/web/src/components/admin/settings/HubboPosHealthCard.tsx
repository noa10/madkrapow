import { Activity, AlertTriangle, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getServerClient } from "@/lib/supabase/server";
import { env } from "@/lib/validators/env";
import { CIRCUIT_STATES, HEALTH_STATUSES } from "@/lib/hubbopos/constants";

/**
 * Compact HubboPOS sync health indicator.
 *
 * The full integration card was removed from the settings page, but the sync
 * cron still runs whenever `HUBBOPOS_ENABLED` is set in the environment. This
 * is the minimal surface that keeps sync failures visible to admins: it renders
 * whenever the env flag or the `hubbo_pos_enabled` DB flag is on, and shows an
 * explicit "health unavailable" state when the health row cannot be read.
 */

export type HubboPosHealth = {
  /** True when either the env flag or the DB flag is on. */
  enabled: boolean;
  settingsEnabled: boolean;
  envEnabled: boolean;
  healthStatus: string;
  circuitState: string;
  /** null when the pending-queue count could not be read. */
  pendingQueue: number | null;
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  /** Set when the store_settings health row could not be read. */
  unavailableReason: string | null;
};

const HUBBO_POS_HEALTH_COLUMNS =
  "hubbo_pos_enabled, hubbo_pos_health_status, hubbo_pos_circuit_state, hubbo_pos_last_sync_at, hubbo_pos_last_error, hubbo_pos_last_error_at";

export async function HubboPosHealthCard() {
  const health = await loadHubboPosHealth();
  return <HubboPosHealthSummary health={health} />;
}

export async function loadHubboPosHealth(): Promise<HubboPosHealth> {
  const supabase = await getServerClient();

  const [
    { data: settings, error: settingsError },
    { count, error: queueError },
  ] = await Promise.all([
    supabase
      .from("store_settings")
      .select(HUBBO_POS_HEALTH_COLUMNS)
      // store_settings should hold one row; production also carries a demo row,
      // so pin the oldest row — the same row circuit-breaker.ts reads/writes.
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("hubbopos_sync_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
  ]);

  if (settingsError) {
    console.error(
      "[HubboPosHealthCard] Failed to load store settings:",
      settingsError.message
    );
  }
  if (queueError) {
    console.error(
      "[HubboPosHealthCard] Failed to count pending queue:",
      queueError.message
    );
  }

  return {
    enabled: Boolean(settings?.hubbo_pos_enabled) || env.HUBBOPOS_ENABLED,
    settingsEnabled: Boolean(settings?.hubbo_pos_enabled),
    envEnabled: env.HUBBOPOS_ENABLED,
    healthStatus: settings?.hubbo_pos_health_status || HEALTH_STATUSES.UNKNOWN,
    circuitState: settings?.hubbo_pos_circuit_state || CIRCUIT_STATES.CLOSED,
    pendingQueue: queueError ? null : count ?? 0,
    lastSyncAt: settings?.hubbo_pos_last_sync_at ?? null,
    lastError: settings?.hubbo_pos_last_error ?? null,
    lastErrorAt: settings?.hubbo_pos_last_error_at ?? null,
    unavailableReason: settingsError ? settingsError.message : null,
  };
}

const NEUTRAL_BADGE = "bg-muted dark:bg-gray-500/20 text-muted-foreground dark:text-gray-500 border-border dark:border-gray-500/50";

const HEALTH_BADGE: Record<string, string> = {
  [HEALTH_STATUSES.HEALTHY]: "bg-feedback-success-soft dark:bg-emerald-500/20 text-feedback-success dark:text-emerald-500 border-feedback-success-border dark:border-emerald-500/50",
  [HEALTH_STATUSES.DEGRADED]: "bg-feedback-warning-soft dark:bg-amber-500/20 text-feedback-warning dark:text-amber-500 border-feedback-warning-border dark:border-amber-500/50",
  [HEALTH_STATUSES.UNHEALTHY]: "bg-feedback-danger-soft dark:bg-red-500/20 text-feedback-danger dark:text-red-500 border-feedback-danger-border dark:border-red-500/50",
  [HEALTH_STATUSES.UNKNOWN]: NEUTRAL_BADGE,
};

const CIRCUIT_TEXT: Record<string, string> = {
  [CIRCUIT_STATES.CLOSED]: "text-feedback-success dark:text-emerald-500",
  [CIRCUIT_STATES.HALF_OPEN]: "text-feedback-warning dark:text-amber-500",
  [CIRCUIT_STATES.OPEN]: "text-feedback-danger dark:text-red-500",
};

/** MYT (UTC+8) — the restaurant's clock, regardless of server TZ. */
function formatTimestamp(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + 8 * 3600_000);
  return shifted.toISOString().slice(0, 16).replace("T", " ") + " MYT";
}

export function HubboPosHealthSummary({ health }: { health: HubboPosHealth }) {
  if (health.unavailableReason) {
    return (
      <Card className="bg-card border-border shadow-sm rounded-xl">
        <CardHeader>
          <CardTitle className="font-display flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-feedback-warning dark:text-amber-500" />
            HubboPOS sync
          </CardTitle>
          <CardDescription>Health unavailable</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Could not read HubboPOS sync health from store settings:{" "}
            <span className="text-feedback-warning dark:text-amber-500">{health.unavailableReason}</span>
          </p>
        </CardContent>
      </Card>
    );
  }

  if (!health.enabled) return null;

  return (
    <Card className="bg-card border-border shadow-sm rounded-xl">
      <CardHeader>
        <CardTitle className="font-display flex items-center gap-2">
          <Activity className="h-5 w-5" />
          HubboPOS sync
        </CardTitle>
        <CardDescription>
          Health of the POS sync cron. Only shown while the integration is enabled.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {health.envEnabled && !health.settingsEnabled && (
          <div className="rounded-xl border border-feedback-warning-border dark:border-amber-500/20 bg-feedback-warning-soft dark:bg-amber-500/10 p-3 text-sm text-feedback-warning dark:text-amber-500">
            <span className="font-medium">
              HUBBOPOS_ENABLED is on, but hubbo_pos_enabled is off in store settings.
            </span>{" "}
            The cron still runs, but its health updates match no rows.
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Health</span>
            <Badge className={HEALTH_BADGE[health.healthStatus] ?? NEUTRAL_BADGE}>
              {health.healthStatus}
            </Badge>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Circuit</span>
            <span
              className={`font-medium ${CIRCUIT_TEXT[health.circuitState] ?? "text-muted-foreground dark:text-gray-500"}`}
            >
              {health.circuitState}
            </span>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Pending queue</span>
            <Badge
              variant={
                health.pendingQueue !== null && health.pendingQueue > 0
                  ? "destructive"
                  : "secondary"
              }
              title={
                health.pendingQueue === null
                  ? "Pending queue count unavailable"
                  : undefined
              }
            >
              {health.pendingQueue ?? "—"}
            </Badge>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Last sync</span>
            <span>{health.lastSyncAt ? formatTimestamp(health.lastSyncAt) : "Never"}</span>
          </span>
        </div>

        {health.lastError && (
          <div className="rounded-xl border border-feedback-danger-border dark:border-red-500/20 bg-feedback-danger-soft dark:bg-red-500/10 p-3">
            <div className="flex items-center gap-2">
              <XCircle className="h-4 w-4 text-feedback-danger dark:text-red-500" />
              <p className="text-sm font-medium text-feedback-danger dark:text-red-500">Last sync error</p>
            </div>
            <p className="mt-1 text-sm text-feedback-danger dark:text-red-400">{health.lastError}</p>
            {health.lastErrorAt && (
              <p className="mt-1 text-xs text-muted-foreground">
                {formatTimestamp(health.lastErrorAt)}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
