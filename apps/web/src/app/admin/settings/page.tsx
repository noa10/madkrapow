import { getServerClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { BotSettingsSection } from "@/components/admin/BotSettingsSection";
import { ReceiptSettingsCard } from "@/components/admin/settings/ReceiptSettingsCard";
import { FulfilmentSettingsCard } from "@/components/admin/settings/FulfilmentSettingsCard";
import { OperatingHoursSettingsCard } from "@/components/admin/settings/OperatingHoursSettingsCard";
import { NoticeBarSettingsCard } from "@/components/admin/settings/NoticeBarSettingsCard";
import { HubboPosHealthCard } from "@/components/admin/settings/HubboPosHealthCard";
import { AppearanceControl } from "@/components/appearance/AppearanceControl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default async function AdminSettingsPage() {
  const supabase = await getServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  const role = user?.app_metadata?.role as string | undefined;
  if (!user || role !== 'admin') {
    redirect('/admin');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold font-display">Settings</h1>
        <p className="text-muted-foreground">Manage your store settings</p>
      </div>

      <Card className="rounded-xl border-border bg-card">
        <CardHeader>
          <CardTitle className="font-display">Appearance</CardTitle>
          <CardDescription>Choose how Mad Krapow looks on this browser. This does not change store settings.</CardDescription>
        </CardHeader>
        <CardContent className="max-w-sm">
          <AppearanceControl label="Color theme" />
        </CardContent>
      </Card>

      <BotSettingsSection />

      <FulfilmentSettingsCard />

      <OperatingHoursSettingsCard />

      <NoticeBarSettingsCard />

      <ReceiptSettingsCard />

      <HubboPosHealthCard />
    </div>
  );
}
