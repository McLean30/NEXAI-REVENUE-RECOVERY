import type { Metadata } from "next";
import { INTEGRATION_STATUS_LABELS, MAKE_SCENARIOS, formatVerifiedOn } from "@/lib/integrations/registry";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";
import { MessageSquareText, Repeat } from "lucide-react";
import { DemoCampaignStudio, type BrevoRoutes, type ScenarioStatus } from "@/components/campaigns/demo-campaign-studio";
import { getMakeWebhookUrl } from "@/lib/integrations/make-webhook";
import { BREVO_CLEANUP_ENV, NRR07_ENV } from "@/lib/integrations/nrr07-brevo-cleanup";
import { brevoApiKey } from "@/lib/brevo/api";
import { LiveCampaignStudio } from "@/components/campaigns/live-campaign-studio";
import { requireStaff } from "@/lib/auth/staff";
import { factsForClients, listLiveCampaigns } from "@/lib/data/workflow";
import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SEGMENTS, DEMO_SEGMENT_KEYS, demoDatabaseStats, eligibilityIndicator, getDemoContacts } from "@/lib/demo/customer-database";
import type { DatabaseFacts, SegmentFacts } from "@/lib/campaigns/preparation";

export const metadata: Metadata = { title: "Campaign Studio" };

export default function CampaignStudioPage() {
  const statuses = MAKE_SCENARIOS.map((s) => ({
    id: s.id,
    name: s.name,
    label: s.status === "live_tested" && s.verifiedOn ? `${INTEGRATION_STATUS_LABELS[s.status]} · ${formatVerifiedOn(s.verifiedOn)}` : INTEGRATION_STATUS_LABELS[s.status],
    tone: s.status === "live_tested" ? ("teal" as const) : s.status === "connected_untested" ? ("sky" as const) : ("slate" as const),
    detail: s.evidence,
    server: serverLine(s.setting),
  }));
  if (IS_DEMO_MODE) {
    return (
      <>
        <PageHeader
          title="Campaign Studio"
          description="Review and edit AI-generated campaign drafts for the fictional demo client. Nothing here can send email."
          actions={<ButtonLink href="/campaign-studio/sms" variant="secondary" icon={<MessageSquareText className="size-4" aria-hidden />}>SMS composer</ButtonLink>}
        />
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
          <DemoCampaignStudio scenarios={statuses} {...demoFacts()} />
        </Suspense>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Campaign Studio"
        description="Review and edit AI-generated campaign drafts and prepare Brevo drafts. Sending happens only after owner approval, and only where it is switched on for this server."
        actions={<div className="flex flex-wrap gap-2"><ButtonLink href="/campaign-studio/follow-ups" variant="secondary" icon={<Repeat className="size-4" aria-hidden />}>Follow-ups</ButtonLink><ButtonLink href="/campaign-studio/sms" variant="secondary" icon={<MessageSquareText className="size-4" aria-hidden />}>SMS campaigns</ButtonLink></div>}
      />
      <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
        <LiveStudio scenarios={statuses} brevoRoutes={brevoRoutes()} />
      </Suspense>
    </>
  );
}

async function LiveStudio({ scenarios, brevoRoutes }: { scenarios: ScenarioStatus[]; brevoRoutes: BrevoRoutes }) {
  await requireStaff();
  const drafts = await listLiveCampaigns();
  const factsByClient = await factsForClients(drafts.map((d) => d.clientId));
  return <LiveCampaignStudio scenarios={scenarios} drafts={drafts} factsByClient={factsByClient} brevoRoutes={brevoRoutes} />;
}

/** Whether this server has a scenario's setting. Settings only: nothing is contacted. */
function serverLine(setting: string | undefined): string | undefined {
  if (!setting) return undefined;
  const present = setting === "NRR_INBOUND_REPLIES_ENABLED" ? process.env.NRR_INBOUND_REPLIES_ENABLED === "true"
    : setting === "MAKE_BREVO_CLEANUP_WEBHOOK_URL" ? getMakeWebhookUrl(BREVO_CLEANUP_ENV) !== null || getMakeWebhookUrl(NRR07_ENV) !== null
    : getMakeWebhookUrl(setting) !== null;
  if (setting === "NRR_INBOUND_REPLIES_ENABLED") return present ? "On this server: capture switched on" : "On this server: capture switched off";
  return present ? "On this server: set up" : "On this server: not set up";
}

/** This server's Brevo routes, from its settings (no Brevo call). */
function brevoRoutes(): BrevoRoutes {
  return {
    apiKey: brevoApiKey() !== null,
    bulkSending: process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true",
    individual: process.env.NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED === "true",
  };
}

/** Aggregate, truthful eligibility figures from the fictional database (no contact details). */
function demoFacts(): { segments: SegmentFacts[]; database: DatabaseFacts } {
  const contacts = getDemoContacts();
  const stats = demoDatabaseStats(contacts);
  return {
    database: { total: stats.total, verifiedEligible: stats.byIndicator.eligible, unverified: stats.byIndicator.unverified, ineligible: stats.byIndicator.ineligible },
    segments: DEMO_SEGMENT_KEYS.map((k) => {
      const m = contacts.filter((c) => c.segment === k);
      const count = (i: string) => m.filter((c) => eligibilityIndicator(c) === i).length;
      return { key: k, label: DEMO_SEGMENTS[k].label, category: DEMO_SEGMENTS[k].category, count: m.length, verifiedEligible: count("eligible"), unverified: count("unverified"), ineligible: count("ineligible") };
    }),
  };
}
