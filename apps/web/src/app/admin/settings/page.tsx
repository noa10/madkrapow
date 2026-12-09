import { getServerClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { BotSettingsSection } from "@/components/admin/BotSettingsSection";
import { ReceiptSettingsCard } from "@/components/admin/settings/ReceiptSettingsCard";
import { FulfilmentSettingsCard } from "@/components/admin/settings/FulfilmentSettingsCard";
import { OperatingHoursSettingsCard } from "@/components/admin/settings/OperatingHoursSettingsCard";
import { NoticeBarSettingsCard } from "@/components/admin/settings/NoticeBarSettingsCard";
import { HubboPosHealthCard } from "@/components/admin/settings/HubboPosHealthCard";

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

      <BotSettingsSection />

      <FulfilmentSettingsCard />

      <OperatingHoursSettingsCard />

      <NoticeBarSettingsCard />

      <ReceiptSettingsCard />

      <HubboPosHealthCard />
    </div>
  );
}
