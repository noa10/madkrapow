import { Activity, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getServerClient } from "@/lib/supabase/server";

/**
 * Compact HubboPOS sync health indicator.
 *
 * The full integration card was removed from the settings page, but the sync
 * cron keeps running whenever `hubbo_pos_enabled` is set. This is the minimal
 * surface that keeps sync failures visible to admins: it renders nothing while
 * the integration is disabled, and otherwise shows health, circuit state,
 * queue backlog, and the last sync error.
 */

export type HubboPosHealth = {
  enabled: boolean;
  healthStatus: string;
  circuitState: string;
  pendingQueue: number;
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
};

const HUBBO_POS_HEALTH_COLUMNS =
  "hubbo_pos_enabled, hubbo_pos_health_status, hubbo_pos_circuit_state, hubbo_pos_last_sync_at, hubbo_pos_last_error, hubbo_pos_last_error_at";

export async function HubboPosHealthCard() {
  const health = await loadHubboPosHealth();
  return <HubboPosHealthSummary health={health} />;
}

export async function loadHubboPosHealth(): Promise<HubboPosHealth> {
  const supabase = await getServerClient();

  const [{ data: settings }, { count }] = await Promise.all([
    supabase
      .from("store_settings")
      .select(HUBBO_POS_HEALTH_COLUMNS)
      // store_settings should hold one row; production also carries a demo row,
      // so pin the oldest row — the real profile the sync cron reads.
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("hubbopos_sync_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
  ]);

  return {
    enabled: Boolean(settings?.hubbo_pos_enabled),
    healthStatus: settings?.hubbo_pos_health_status || "unknown",
    circuitState: settings?.hubbo_pos_circuit_state || "closed",
    pendingQueue: count ?? 0,
    lastSyncAt: settings?.hubbo_pos_last_sync_at ?? null,
    lastError: settings?.hubbo_pos_last_error ?? null,
    lastErrorAt: settings?.hubbo_pos_last_error_at ?? null,
  };
}

const HEALTH_BADGE: Record<string, string> = {
  healthy: "bg-emerald-500/20 text-emerald-500 border-emerald-500/50",
  degraded: "bg-amber-500/20 text-amber-500 border-amber-500/50",
  unhealthy: "bg-red-500/20 text-red-500 border-red-500/50",
};

const CIRCUIT_TEXT: Record<string, string> = {
  closed: "text-emerald-500",
  half_open: "text-amber-500",
  open: "text-red-500",
};

function formatTimestamp(value: string): string {
  return new Date(value).toLocaleString();
}

export function HubboPosHealthSummary({ health }: { health: HubboPosHealth }) {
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
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Health</span>
            <Badge
              className={
                HEALTH_BADGE[health.healthStatus] ??
                "bg-gray-500/20 text-gray-500 border-gray-500/50"
              }
            >
              {health.healthStatus}
            </Badge>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Circuit</span>
            <span
              className={`font-medium ${CIRCUIT_TEXT[health.circuitState] ?? "text-gray-500"}`}
            >
              {health.circuitState}
            </span>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Pending queue</span>
            <Badge variant={health.pendingQueue > 0 ? "destructive" : "secondary"}>
              {health.pendingQueue}
            </Badge>
          </span>
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">Last sync</span>
            <span>{health.lastSyncAt ? formatTimestamp(health.lastSyncAt) : "Never"}</span>
          </span>
        </div>

        {health.lastError && (
          <div className="rounded-xl border border-red-500/20 bg-red-500/10 p-3">
            <div className="flex items-center gap-2">
              <XCircle className="h-4 w-4 text-red-500" />
              <p className="text-sm font-medium text-red-500">Last sync error</p>
            </div>
            <p className="mt-1 text-sm text-red-400">{health.lastError}</p>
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
