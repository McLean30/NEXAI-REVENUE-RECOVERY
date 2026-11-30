import type { Metadata } from "next";
import { CheckCheck, ClipboardList, Lightbulb, MousePointerClick, PenLine, Send, Sparkles, Target, Workflow } from "lucide-react";
import { FutureSection } from "@/components/placeholders/future-section";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { INTEGRATION_STATUS_LABELS, MAKE_SCENARIOS } from "@/lib/integrations/registry";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { DemoCampaignStudio } from "@/components/campaigns/demo-campaign-studio";
import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SEGMENTS, DEMO_SEGMENT_KEYS, demoDatabaseStats, eligibilityIndicator, getDemoContacts } from "@/lib/demo/customer-database";
import type { DatabaseFacts, SegmentFacts } from "@/lib/campaigns/preparation";

export const metadata: Metadata = { title: "Campaign Studio" };

export default function CampaignStudioPage() {
  if (IS_DEMO_MODE) {
    const statuses = MAKE_SCENARIOS.map((s) => ({
      id: s.id,
      name: s.name,
      label: INTEGRATION_STATUS_LABELS[s.status],
      tone: s.status === "connected_tested" || s.status === "connected_safety_tested" ? ("teal" as const) : s.status === "connected_untested" ? ("sky" as const) : ("slate" as const),
    }));
    return (
      <>
        <PageHeader
          title="Campaign Studio"
          description="Review and edit AI-generated campaign drafts for the fictional demo client. Nothing here can send email."
        />
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
          <DemoCampaignStudio scenarios={statuses} {...demoFacts()} />
        </Suspense>
      </>
    );
  }
  const scenarios = MAKE_SCENARIOS.filter((s) => s.id !== "nrr-04");
  return (
    <FutureSection
      title="Campaign Studio"
      description="Plan, write and approve AI-assisted reactivation campaigns for each client."
      milestone={3}
      milestoneName="AI Campaign Studio"
      heroIcon={Sparkles}
      heroTitle="From customer insight to approved campaign"
      heroText={
        <p>
          Campaign Studio will connect to Nexai&apos;s existing Make.com scenarios to analyse eligible customer segments,
          recommend strategies and draft professional email copy. A person reviews and approves every campaign before a
          Brevo draft is prepared. Nothing is sent automatically.
        </p>
      }
      plannedActionLabel="Start a campaign"
      capabilities={[
        { icon: MousePointerClick, title: "Select a client", description: "Start from a client workspace with its approved business information." },
        { icon: Target, title: "Analyse eligible segments", description: "Identify groups of eligible past customers worth reconnecting with." },
        { icon: Lightbulb, title: "Campaign recommendations", description: "Receive suggested campaign opportunities and choose a strategy." },
        { icon: PenLine, title: "Create & edit email copy", description: "Generate draft emails, then review and edit every word before approval." },
        { icon: CheckCheck, title: "Human approval", description: "Campaign content must be explicitly approved before anything moves forward." },
        { icon: ClipboardList, title: "Brevo drafts & tracking", description: "Prepare an approved Brevo campaign draft and track its status." },
      ]}
      workflowTitle="Planned campaign flow"
      workflow={[
        { title: "Analyse", description: "NRR 01 reviews business information and aggregate segments.", tag: "NRR 01" },
        { title: "Recommend & choose strategy", description: "Nexai selects the campaign approach that suits the client." },
        { title: "Write", description: "NRR 02 drafts the campaign email from the approved strategy.", tag: "NRR 02" },
        { title: "Review & approve", description: "A person edits and approves the final content. The approval is recorded." },
        { title: "Prepare Brevo draft", description: "NRR 03 prepares the approved draft in Brevo. Sending controls arrive in Milestone 4.", tag: "NRR 03" },
      ]}
      safeguards={[
        "No live Make.com webhook calls exist in this version.",
        "No Brevo connection, no outbound emails and no scheduling.",
        "Every campaign requires recorded human approval of its final content.",
        "AI receives approved business information and aggregate segments only.",
        "Webhook URLs and API keys will be held server-side, never in the browser.",
      ]}
    >
      <Card>
        <CardHeader
          title="Existing Make.com scenarios"
          description="NRR 01 runs from Customer Databases on fictional data; the others are connected in later milestones"
          icon={<Workflow className="size-[18px]" />}
        />
        <ul className="grid divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0">
          {scenarios.map((s) => (
            <li key={s.id} className="p-5 sm:p-6">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={s.status === "not_connected" ? "slate" : "teal"}>{INTEGRATION_STATUS_LABELS[s.status]}</Badge>
                <Badge tone="blue" dot={false}>Milestone {s.milestone}</Badge>
              </div>
              <h3 className="mt-3 text-[15px] font-semibold text-navy">{s.name}</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">{s.purpose}</p>
              {s.notes && <p className="mt-2 rounded-lg bg-[#fff8ea] px-3 py-2 text-xs font-medium text-[#7a4a0a]">{s.notes}</p>}
            </li>
          ))}
        </ul>
        <p className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
          <Send className="size-3.5" aria-hidden /> This page makes no network requests to Make.com or Brevo.
        </p>
      </Card>
    </FutureSection>
  );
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
