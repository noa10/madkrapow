"use client";

import { useEffect, useState } from "react";
import { Bike, Store } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

/** Wire shape returned by /api/admin/fulfilment-settings (snake_case). */
interface FulfilmentSettings {
  pickup_enabled: boolean;
  delivery_enabled: boolean;
}

export function FulfilmentSettingsCard() {
  const [settings, setSettings] = useState<FulfilmentSettings | null>(null);
  // What the server last confirmed. PATCHes send only the fields that differ,
  // so a stale card can never silently revert the other switch.
  const [saved, setSaved] = useState<FulfilmentSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const res = await fetch("/api/admin/fulfilment-settings", {
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as
          | (FulfilmentSettings & { error?: string })
          | null;
        if (!res.ok || !data) {
          throw new Error(data?.error ?? "Failed to load fulfilment settings");
        }
        if (!active) return;
        const loaded = {
          pickup_enabled: data.pickup_enabled !== false,
          delivery_enabled: data.delivery_enabled !== false,
        };
        setSettings(loaded);
        setSaved(loaded);
        setError(null);
      } catch {
        if (active) setError("Failed to load fulfilment settings");
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, []);

  const update = (key: keyof FulfilmentSettings, value: boolean) => {
    if (!settings) return;
    setSettings({ ...settings, [key]: value });
    setSuccess(false);
  };

  const bothOff =
    settings !== null && !settings.pickup_enabled && !settings.delivery_enabled;

  const dirty =
    settings !== null &&
    saved !== null &&
    (settings.pickup_enabled !== saved.pickup_enabled ||
      settings.delivery_enabled !== saved.delivery_enabled);

  const handleSave = async () => {
    if (!settings || !saved || saving || bothOff) return;

    const patch: Partial<FulfilmentSettings> = {};
    if (settings.pickup_enabled !== saved.pickup_enabled) {
      patch.pickup_enabled = settings.pickup_enabled;
    }
    if (settings.delivery_enabled !== saved.delivery_enabled) {
      patch.delivery_enabled = settings.delivery_enabled;
    }
    if (Object.keys(patch).length === 0) return;

    setSaving(true);
    setError(null);
    setSuccess(false);

    try {
      const res = await fetch("/api/admin/fulfilment-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => null)) as
        | {
            success?: boolean;
            settings?: FulfilmentSettings;
            error?: string;
          }
        | null;
      if (!res.ok) {
        throw new Error(data?.error ?? "Failed to save fulfilment settings");
      }
      if (data?.settings) {
        const confirmed = {
          pickup_enabled: data.settings.pickup_enabled !== false,
          delivery_enabled: data.settings.delivery_enabled !== false,
        };
        setSettings(confirmed);
        setSaved(confirmed);
      }
      setSuccess(true);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to save fulfilment settings"
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Card className="bg-card border-border shadow-sm rounded-xl">
        <CardContent className="p-6">
          <div className="animate-pulse space-y-4">
            <div className="h-4 bg-muted rounded w-1/3" />
            <div className="h-8 bg-muted rounded" />
            <div className="h-8 bg-muted rounded" />
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!settings) {
    return (
      <Card className="bg-card border-border shadow-sm rounded-xl">
        <CardHeader>
          <CardTitle className="font-display flex items-center gap-2">
            <Bike className="h-5 w-5" />
            Fulfilment
          </CardTitle>
          <CardDescription>
            Choose how customers can receive their orders.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-feedback-danger dark:text-red-500">
            {error ?? "Failed to load fulfilment settings"}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="bg-card border-border shadow-sm rounded-xl">
      <CardHeader>
        <CardTitle className="font-display flex items-center gap-2">
          <Bike className="h-5 w-5" />
          Fulfilment
        </CardTitle>
        <CardDescription>
          Turn delivery or self-pickup on and off on the website. Changes apply
          to new checkouts immediately.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="fulfilment-delivery" className="flex items-center gap-2">
              <Bike className="h-4 w-4" />
              Delivery
            </Label>
            <p className="text-sm text-muted-foreground">
              Shows delivery at checkout and lets customers request a Lalamove
              quote. Turning this off rejects delivery orders on the server.
              GrabFood orders are not affected.
            </p>
          </div>
          <Switch
            id="fulfilment-delivery"
            checked={settings.delivery_enabled}
            onCheckedChange={(checked) => update("delivery_enabled", checked)}
          />
        </div>

        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="fulfilment-pickup" className="flex items-center gap-2">
              <Store className="h-4 w-4" />
              Self-pickup
            </Label>
            <p className="text-sm text-muted-foreground">
              Lets customers collect their order at the store. Turning this off
              rejects pickup orders on the server.
            </p>
          </div>
          <Switch
            id="fulfilment-pickup"
            checked={settings.pickup_enabled}
            onCheckedChange={(checked) => update("pickup_enabled", checked)}
          />
        </div>

        {bothOff && (
          <p className="text-sm text-feedback-warning dark:text-amber-500">
            Keep at least one option on, otherwise customers cannot order.
          </p>
        )}
        {error && <p className="text-sm text-feedback-danger dark:text-red-500">{error}</p>}
        {success && (
          <p className="text-sm text-feedback-success dark:text-emerald-500">Fulfilment settings saved</p>
        )}

        <Button onClick={handleSave} disabled={saving || bothOff || !dirty}>
          {saving ? "Saving..." : "Save fulfilment settings"}
        </Button>
      </CardContent>
    </Card>
  );
}
