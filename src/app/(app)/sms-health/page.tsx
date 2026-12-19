import type { Metadata } from "next";
import { Suspense } from "react";
import { ShieldAlert } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { SmsHealth } from "@/components/sms/sms-health";
import { SmsNotReady } from "@/components/sms/not-ready";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getSmsControlsAndSettings, getSmsHealth, smsSwitches } from "@/lib/data/sms";
import { ClientSmsSettingsCard, SmsControlsCard } from "@/components/sms/sms-controls";

export const metadata: Metadata = { title: "SMS Health" };

export default function SmsHealthPage() {
  return (
    <>
      <PageHeader title="SMS Health" description="The Android SMS gateway's state, warnings and history. Unknown means unknown — it is never shown as online without a recent check." />
      <Suspense fallback={<Skeleton className="h-[24rem] rounded-2xl" />}>
        {IS_DEMO_MODE ? (
          <Card><EmptyState icon={<ShieldAlert className="size-6" />} title="Not available in demo mode" description="SMS health appears here once a real gateway is registered and reporting." /></Card>
        ) : <Live />}
      </Suspense>
    </>
  );
}

async function Live() {
  const staff = await requireStaff();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  if (!isAdmin) {
    return <Card><EmptyState icon={<ShieldAlert className="size-6" />} title="Owners and admins only" description="The SMS phone is shared across clients, so only owners and admins can see its health." /></Card>;
  }
  const [devices, settings] = await Promise.all([getSmsHealth(), getSmsControlsAndSettings()]);
  if (devices === "not_ready" || settings === "not_ready") return <SmsNotReady what="SMS Health" />;
  return (
    <div className="space-y-6">
      <SmsControlsCard controls={settings.controls} />
      <SmsHealth devices={devices} switches={smsSwitches()} isAdmin={isAdmin} />
      <ClientSmsSettingsCard clients={settings.clients} />
    </div>
  );
}
