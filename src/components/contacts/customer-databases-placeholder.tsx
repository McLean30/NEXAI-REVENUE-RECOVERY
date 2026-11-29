import { BadgeCheck, CalendarClock, Copy, Database, FileSpreadsheet, Filter, History, MailX, ShieldCheck } from "lucide-react";
import { FutureSection } from "@/components/placeholders/future-section";

/** Shown in DEMO mode only: customer data requires the secure Supabase database. */
export function CustomerDatabasesPlaceholder() {
  return (
    <FutureSection
      title="Customer Databases"
      description="Each client's past customers, with the eligibility and suppression records needed to contact them lawfully."
      milestone="2B"
      milestoneName="Live mode only"
      heroIcon={Database}
      heroTitle="Client-specific customer databases"
      heroText={
        <>
          <p>
            Every client will have its own isolated customer database. Before anyone is contacted, the platform will check
            marketing eligibility, consent or soft opt-in evidence, and suppression lists.
          </p>
          <p className="mt-2 font-semibold text-white">
            CSV imports, saved segments and eligibility editing need live mode (individual Supabase sign-in and Row Level Security), so they are disabled in demo mode. The fictional, read-only demo database is on the Customer Databases page.
          </p>
        </>
      }
      plannedActionLabel="Import customer CSV"
      capabilities={[
        { icon: FileSpreadsheet, title: "CSV uploads", description: "Import customer lists per client with column mapping and a preview before anything is saved." },
        { icon: BadgeCheck, title: "Contact validation", description: "Check email formats and flag incomplete or invalid records before they enter a campaign." },
        { icon: Copy, title: "Duplicate handling", description: "Detect duplicate customers within a client's database and merge or skip them safely." },
        { icon: ShieldCheck, title: "Consent & soft opt-in evidence", description: "Record the lawful basis for marketing to each customer, with when and how it was captured." },
        { icon: MailX, title: "Unsubscribes & suppression", description: "Maintain a per-client do-not-contact list that every campaign automatically excludes." },
        { icon: Filter, title: "Customer segmentation", description: "Group eligible customers by service, last purchase date and other aggregate attributes." },
        { icon: CalendarClock, title: "Last-contact dates", description: "Track when each customer was last contacted so nobody is over-messaged." },
        { icon: History, title: "Campaign frequency history", description: "See how often each segment has been contacted across past campaigns." },
      ]}
      workflow={[
        { title: "Upload a client's customer list", description: "A CSV export from the client's booking or accounts system is uploaded into that client's workspace only." },
        { title: "Validate and de-duplicate", description: "Records are checked, duplicates resolved and problems shown for review." },
        { title: "Confirm marketing eligibility", description: "Each record is marked with its lawful basis (consent or soft opt-in) and evidence. Ineligible customers are excluded." },
        { title: "Apply suppression", description: "Unsubscribed, complained or bounced addresses are removed automatically." },
        { title: "Build segments", description: "Eligible customers are grouped into aggregate segments for Campaign Studio — the AI only sees aggregates." },
      ]}
      safeguards={[
        "Each client's customers are stored separately and protected by database-level access rules.",
        "Only customers with a recorded lawful basis can be included in a campaign.",
        "Suppressed addresses are excluded from every campaign, permanently.",
        "AI analysis uses aggregated segment data, not individual customer records.",
        "No real customer data is accepted until secure authentication and storage are verified.",
      ]}
    />
  );
}
