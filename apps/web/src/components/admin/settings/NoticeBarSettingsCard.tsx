"use client";

import { useEffect, useState } from "react";
import { Megaphone } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { NoticeBar } from "@/components/home/NoticeBar";
import {
  NOTICE_SPEED_MAX,
  NOTICE_SPEED_MIN,
  type NoticePatch,
  type NoticeSettings,
} from "@/lib/storefront/notice";

/**
 * Admin editor for the pinned homepage notice bar.
 *
 * Every field that differs from the last server-confirmed state is PATCHed, so
 * a stale tab cannot silently revert another one. The preview above the form is
 * the real `NoticeBar`, so the admin sees exactly what the homepage will show.
 */
export function NoticeBarSettingsCard() {
  const [settings, setSettings] = useState<NoticeSettings | null>(null);
  const [saved, setSaved] = useState<NoticeSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const res = await fetch("/api/admin/notice-settings", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as
          | { success?: boolean; settings?: NoticeSettings; error?: string }
          | null;
        if (!res.ok || !data?.settings) {
          throw new Error(data?.error ?? "Failed to load notice settings");
        }
        if (!active) return;
        setSettings(data.settings);
        setSaved(data.settings);
        setError(null);
      } catch {
        if (active) setError("Failed to load notice settings");
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, []);

  const update = <K extends keyof NoticeSettings>(key: K, value: NoticeSettings[K]) => {
    if (!settings) return;
    setSettings({ ...settings, [key]: value });
    setSuccess(false);
  };

  const buildPatch = (): NoticePatch => {
    if (!settings || !saved) return {};
    const patch: NoticePatch = {};
    if (settings.enabled !== saved.enabled) patch.enabled = settings.enabled;
    if (settings.text !== saved.text) patch.text = settings.text;
    if (settings.speedSeconds !== saved.speedSeconds) {
      patch.speedSeconds = settings.speedSeconds;
    }
    if (settings.bgColor !== saved.bgColor) patch.bgColor = settings.bgColor;
    if (settings.textColor !== saved.textColor) patch.textColor = settings.textColor;
    return patch;
  };

  const dirty = Object.keys(buildPatch()).length > 0;
  const canSave = !!settings && dirty && !saving && settings.text.trim().length > 0;

  const handleSave = async () => {
    if (!canSave) return;
    const patch = buildPatch();
    if (Object.keys(patch).length === 0) return;

    setSaving(true);
    setError(null);
    setSuccess(false);

    // The form controls are disabled while `saving`, so the response below can
    // replace the whole settings object without discarding an in-flight edit.

    try {
      const res = await fetch("/api/admin/notice-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => null)) as
        | { success?: boolean; settings?: NoticeSettings; error?: string }
        | null;
      if (!res.ok || !data?.settings) {
        throw new Error(data?.error ?? "Failed to save notice settings");
      }
      setSettings(data.settings);
      setSaved(data.settings);
      setSuccess(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save notice settings");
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
            <Megaphone className="h-5 w-5" />
            Notice bar
          </CardTitle>
          <CardDescription>
            The scrolling announcement pinned above the homepage header.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-feedback-danger dark:text-red-500">{error ?? "Failed to load notice settings"}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="bg-card border-border shadow-sm rounded-xl">
      <CardHeader>
        <CardTitle className="font-display flex items-center gap-2">
          <Megaphone className="h-5 w-5" />
          Notice bar
        </CardTitle>
        <CardDescription>
          A message that scrolls across the top of the homepage. Changes apply to
          visitors within a minute, and to this preview immediately.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="rounded-xl overflow-hidden border border-border">
          {settings.enabled ? (
            <NoticeBar
              text={settings.text || "Your notice will appear here"}
              speedSeconds={settings.speedSeconds}
              bgColor={settings.bgColor}
              textColor={settings.textColor}
            />
          ) : (
            <p className="p-3 text-sm text-muted-foreground">
              The notice bar is hidden on the homepage.
            </p>
          )}
        </div>

        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="notice-enabled">Show on the homepage</Label>
            <p className="text-sm text-muted-foreground">
              Hides the bar everywhere without losing the message you wrote.
            </p>
          </div>
          <Switch
            id="notice-enabled"
            checked={settings.enabled}
            disabled={saving}
            onCheckedChange={(checked) => update("enabled", checked)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="notice-text">Message</Label>
          <Input
            id="notice-text"
            value={settings.text}
            maxLength={200}
            disabled={saving}
            onChange={(e) => update("text", e.target.value)}
            placeholder="Fresh Thai street food, cooked to order"
          />
          <p className="text-xs text-muted-foreground">
            {settings.text.length}/200 characters
          </p>
        </div>

        <div className="space-y-1">
          <Label htmlFor="notice-speed">
            Speed — {settings.speedSeconds}s per loop
          </Label>
          <input
            id="notice-speed"
            type="range"
            min={NOTICE_SPEED_MIN}
            max={NOTICE_SPEED_MAX}
            step={1}
            value={settings.speedSeconds}
            disabled={saving}
            onChange={(e) => update("speedSeconds", Number(e.target.value))}
            className="w-full accent-[var(--ember)]"
          />
          <p className="text-xs text-muted-foreground">
            Lower is faster. {NOTICE_SPEED_MIN}s–{NOTICE_SPEED_MAX}s; visitors who
            ask for reduced motion see a static bar.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="notice-bg">Background colour</Label>
            <div className="flex items-center gap-2">
              <input
                id="notice-bg"
                type="color"
                value={settings.bgColor}
                disabled={saving}
                onChange={(e) => update("bgColor", e.target.value)}
                className="h-9 w-12 cursor-pointer rounded-md border border-border bg-transparent"
              />
              <Input
                aria-label="Background colour hex"
                value={settings.bgColor}
                disabled={saving}
                onChange={(e) => update("bgColor", e.target.value)}
                className="font-mono uppercase"
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="notice-fg">Text colour</Label>
            <div className="flex items-center gap-2">
              <input
                id="notice-fg"
                type="color"
                value={settings.textColor}
                disabled={saving}
                onChange={(e) => update("textColor", e.target.value)}
                className="h-9 w-12 cursor-pointer rounded-md border border-border bg-transparent"
              />
              <Input
                aria-label="Text colour hex"
                value={settings.textColor}
                disabled={saving}
                onChange={(e) => update("textColor", e.target.value)}
                className="font-mono uppercase"
              />
            </div>
          </div>
        </div>

        {error && <p className="text-sm text-feedback-danger dark:text-red-500">{error}</p>}
        {success && <p className="text-sm text-feedback-success dark:text-emerald-500">Notice bar saved</p>}

        <Button onClick={handleSave} disabled={!canSave}>
          {saving ? "Saving..." : "Save notice bar"}
        </Button>
      </CardContent>
    </Card>
  );
}
