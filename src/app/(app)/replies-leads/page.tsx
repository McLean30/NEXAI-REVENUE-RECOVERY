import type { Metadata } from "next";
import { BadgeCheck, CalendarCheck, Handshake, Inbox, ListChecks, MessageSquareReply, PhoneForwarded, Tags, UserCheck } from "lucide-react";
import { FutureSection } from "@/components/placeholders/future-section";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge, type Tone } from "@/components/ui/badge";
import { REPLY_CATEGORIES } from "@/lib/integrations/registry";
import { PageHeader } from "@/components/ui/misc";
import { DemoRepliesLeads } from "@/components/replies/demo-replies-leads";
import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SEGMENTS, DEMO_SEGMENT_KEYS } from "@/lib/demo/customer-database";

export const metadata: Metadata = { title: "Replies & Leads" };

const CATEGORY_TONES: Record<(typeof REPLY_CATEGORIES)[number], Tone> = {
  Interested: "teal",
  "Pricing Question": "blue",
  "Booking Request": "teal",
  "General Question": "sky",
  "Not Interested": "slate",
  "Unsubscribe Request": "amber",
  Complaint: "rose",
  "Out of Office": "slate",
  Unclear: "violet",
};

export default function RepliesLeadsPage() {
  if (IS_DEMO_MODE) {
    return (
      <>
        <PageHeader
          title="Replies & Leads"
          description="Analyse fictional customer replies with NRR 04, then decide and record what happens. You make every customer contact personally."
        />
        <DemoRepliesLeads segments={DEMO_SEGMENT_KEYS.map((k) => DEMO_SEGMENTS[k].label)} />
      </>
    );
  }
  return (
    <FutureSection
      title="Replies & Leads"
      description="Classify campaign replies and make sure every interested customer reaches the business owner quickly."
      milestone={5}
      milestoneName="Reply analyser & human follow-up"
      heroIcon={MessageSquareReply}
      heroTitle="When a customer shows interest, a person takes over"
      heroText={
        <p>
          The NRR 04 AI Reply Analyser will help classify incoming replies. Interested customers are handed straight to the
          business owner or their team, who personally continue the conversation. The AI never negotiates, quotes prices,
          books work or sends sales replies.
        </p>
      }
      plannedActionLabel="Open reply inbox"
      capabilities={[
        { icon: Inbox, title: "Interested enquiries", description: "A focused list of customers who want to hear more, by client." },
        { icon: Tags, title: "Reply categories", description: "Each reply labelled by the analyser and checked by a person where needed." },
        { icon: PhoneForwarded, title: "Human hand-over", description: "Track when each enquiry was passed to the business owner." },
        { icon: UserCheck, title: "Follow-up status", description: "Record whether the customer has been contacted by the business." },
        { icon: CalendarCheck, title: "Bookings", description: "Note when an enquiry becomes a booking or appointment." },
        { icon: Handshake, title: "Sale outcomes", description: "Mark whether the opportunity became a sale, ready for revenue tracking." },
      ]}
      workflow={[
        { title: "Reply received", description: "A customer replies to a campaign email.", tag: "Inbox" },
        { title: "AI classification", description: "NRR 04 suggests a category such as Interested or Unsubscribe Request.", tag: "NRR 04" },
        { title: "Unsubscribes honoured", description: "Unsubscribe requests and complaints are added to the client's suppression list." },
        { title: "Hand-over to the business", description: "Interested customers are passed to the owner or their team to contact personally." },
        { title: "Outcome tracked", description: "Nexai records contact, booking and sale status during regular client check-ins." },
      ]}
      safeguards={[
        "The AI only classifies replies — it never responds to customers.",
        "No automatic negotiation, price promises, bookings or sales replies.",
        "Unsubscribe requests are always honoured and suppressed for future campaigns.",
        "Gmail, Outlook and Brevo replies are not connected in this version.",
      ]}
    >
      <Card>
        <CardHeader
          title="Planned reply categories"
          description="Labels the analyser will use"
          icon={<ListChecks className="size-[18px]" />}
        />
        <ul className="flex flex-wrap gap-2 p-5 sm:p-6">
          {REPLY_CATEGORIES.map((c) => (
            <li key={c}>
              <Badge tone={CATEGORY_TONES[c]} className="px-3 py-1 text-[13px]">{c}</Badge>
            </li>
          ))}
        </ul>
        <p className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
          <BadgeCheck className="size-3.5 text-teal-700" aria-hidden /> Interested, Pricing Question and Booking Request replies are always handed to a person.
        </p>
      </Card>
    </FutureSection>
  );
}
