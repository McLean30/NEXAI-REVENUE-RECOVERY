import type { Metadata } from "next";
import { Suspense } from "react";
import { Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady, RiRestricted, Section } from "@/components/revenue-intelligence/shared";
import { CiTabs, ClientPicker } from "@/components/customer-intelligence/shared";
import { CatalogueManager, RulesManager, SettingsForm } from "@/components/customer-intelligence/catalogue-client";
import { resolveClient } from "@/components/customer-intelligence/page-utils";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getIntelSettings, getScanSchedule, getScheduledJobs, listCrossSellRules, listServices } from "@/lib/data/customer-intelligence";
import { JobsPanel } from "@/components/customer-intelligence/jobs-panel";

export const metadata: Metadata = { title: "Service Catalogue" };

export default function CataloguePage({ searchParams }: PageProps<"/customer-intelligence/catalogue">) {
  return (
    <>
      <PageHeader eyebrow="Customer intelligence" title="Service Catalogue"
        description="What this client offers, how often each service repeats and what it typically costs. Only active services approved by an owner or admin are used for reminders, seasonal suggestions and cross-selling." />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="The Service Catalogue works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/customer-intelligence/catalogue">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const { clients, client } = await resolveClient(params.client);
  if (!client) return <Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client to build its catalogue." /></Card>;
  const [services, rules, settings, schedule] = await Promise.all([listServices(client.id), listCrossSellRules(client.id), getIntelSettings(client.id), getScanSchedule()]);
  if (services === "not_ready" || rules === "not_ready" || settings === "not_ready") return (<><CiTabs active="/customer-intelligence/catalogue" /><RiNotReady what="Customer Intelligence" /></>);
  const canEdit = canEditClients(staff.role);
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const jobs = isAdmin ? await getScheduledJobs() : null;
  return (
    <div className="space-y-6">
      <CiTabs active="/customer-intelligence/catalogue" clientId={client.id} />
      <ClientPicker action="/customer-intelligence/catalogue" clients={clients} clientId={client.id} />
      <Section title="Services" description={`${services.filter((s) => s.active && s.approvedAt).length} in use of ${services.length}.`}>
        <CatalogueManager clientId={client.id} services={services} canEdit={canEdit} isAdmin={isAdmin} />
      </Section>
      <div id="rules">
        <Section title="Cross-selling rules" description="Each rule says which earlier purchase makes another service worth suggesting, and when. A rule between services marked incompatible is refused.">
          <RulesManager clientId={client.id} services={services} rules={rules} isAdmin={isAdmin} />
        </Section>
      </div>
      <Section title="Thresholds, contact limits and scoring" description={`${settings.saved ? "Saved for this client." : "Using the defaults."} Daily scan for the whole system: ${schedule?.enabled ? `on at ${schedule.local_time.slice(0, 5)}` : "off"}.`}>
        <SettingsForm clientId={client.id} settings={settings} canEdit={canEdit} isAdmin={isAdmin} />
      </Section>
      {jobs && jobs !== "not_ready" && (
        <div id="scheduled-jobs">
          <Section title="Scheduled jobs" description="Recurring work for the whole system. Both are off until an owner activates them; each run is recorded here.">
            <JobsPanel jobs={jobs.jobs} runs={jobs.runs} isAdmin={isAdmin} />
          </Section>
        </div>
      )}
    </div>
  );
}
