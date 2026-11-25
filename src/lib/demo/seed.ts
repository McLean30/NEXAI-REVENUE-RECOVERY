/**
 * FICTIONAL DEMONSTRATION DATA — Milestone 1.
 *
 * Every business, person, email address and figure in this file is invented.
 * Email addresses use reserved `.example` domains and telephone numbers use
 * Ofcom's drama/fiction ranges (01632 960xxx, 07700 900xxx), so none of them
 * can reach a real person. Do not replace this with real client or customer
 * data: real data belongs in the secured Supabase database (live mode) and is never seeded from here.
 */

import type {
  ActivityEvent,
  Campaign,
  Client,
  ClientPerformance,
  Priority,
} from "@/lib/types/domain";

export const DEMO_CLIENT_IDS = {
  abc: "demo-client-abc-plumbing",
  brightside: "demo-client-brightside-dental",
  oakfield: "demo-client-oakfield-garden-rooms",
  lumen: "demo-client-lumen-skin-clinic",
  kestrel: "demo-client-kestrel-auto-care",
} as const;

export const DEMO_CLIENTS: Client[] = [
  {
    id: DEMO_CLIENT_IDS.abc,
    businessName: "ABC Plumbing & Heating",
    industry: "Plumbing & Heating",
    contactName: "Daniel Archer",
    contactEmail: "daniel@abcplumbing.example",
    contactPhone: "01632 960 214",
    websiteUrl: "https://www.abcplumbing.example",
    businessDescription:
      "Family-run plumbing and heating firm covering the fictional town of Westbrook and surrounding villages. Strong repeat-service customer base built over 15 years.",
    servicesOffered: ["Annual boiler servicing", "Boiler installation", "Bathroom refits", "Emergency call-outs", "Power flushing"],
    approxDatabaseSize: 2400,
    commissionRate: 10,
    status: "active",
    internalNotes:
      "Owner prefers a quick call on Friday mornings. Agreed to personally phone every interested enquiry within one working day.",
    createdAt: "2026-07-14T09:30:00.000Z",
    updatedAt: "2026-11-18T10:12:00.000Z",
    archivedAt: null,
    statusBeforeArchive: null,
  },
  {
    id: DEMO_CLIENT_IDS.brightside,
    businessName: "Brightside Dental Studio",
    industry: "Dental",
    contactName: "Priya Nandakumar",
    contactEmail: "practice.manager@brightsidedental.example",
    contactPhone: "01632 960 587",
    websiteUrl: "https://brightsidedental.example",
    businessDescription:
      "Independent private dental practice with three clinicians. Many patients have lapsed from regular check-ups and hygienist visits.",
    servicesOffered: ["Routine check-ups", "Hygienist appointments", "Teeth whitening", "Invisible aligners"],
    approxDatabaseSize: 3150,
    commissionRate: 5,
    status: "active",
    internalNotes: "Reception team handle bookings. Campaign copy must be reviewed by the practice manager before approval.",
    createdAt: "2026-08-02T13:00:00.000Z",
    updatedAt: "2026-11-12T15:40:00.000Z",
    archivedAt: null,
    statusBeforeArchive: null,
  },
  {
    id: DEMO_CLIENT_IDS.oakfield,
    businessName: "Oakfield Garden Rooms",
    industry: "Building & Home Improvement",
    contactName: "Tom Whitfield",
    contactEmail: "tom@oakfieldgardenrooms.example",
    contactPhone: "07700 900 318",
    websiteUrl: "https://oakfieldgardenrooms.example",
    businessDescription:
      "Designs and builds bespoke garden rooms and home offices. High-value sales with long consideration periods.",
    servicesOffered: ["Garden offices", "Garden rooms", "Summer houses", "Annual maintenance checks"],
    approxDatabaseSize: 640,
    commissionRate: 4,
    status: "onboarding",
    internalNotes: "Awaiting confirmation of how previous enquiries were collected (consent evidence) before any campaign can be sent.",
    createdAt: "2026-10-21T11:15:00.000Z",
    updatedAt: "2026-11-20T09:05:00.000Z",
    archivedAt: null,
    statusBeforeArchive: null,
  },
  {
    id: DEMO_CLIENT_IDS.lumen,
    businessName: "Lumen Skin & Beauty Clinic",
    industry: "Beauty & Aesthetics",
    contactName: "Sophie Laurent",
    contactEmail: "sophie@lumenclinic.example",
    contactPhone: "07700 900 742",
    websiteUrl: "",
    businessDescription: "Boutique skin and beauty clinic. Introductory meeting held; interested in a pilot campaign in the new year.",
    servicesOffered: ["Facials", "Skin consultations", "Laser treatments"],
    approxDatabaseSize: 1200,
    commissionRate: 8,
    status: "prospect",
    internalNotes: "Send proposal summary after the Christmas period.",
    createdAt: "2026-11-17T16:45:00.000Z",
    updatedAt: "2026-11-17T16:45:00.000Z",
    archivedAt: null,
    statusBeforeArchive: null,
  },
  {
    id: DEMO_CLIENT_IDS.kestrel,
    businessName: "Kestrel Auto Care",
    industry: "Automotive",
    contactName: "Gareth Rowe",
    contactEmail: "gareth@kestrelauto.example",
    contactPhone: "01632 960 905",
    websiteUrl: "https://kestrelauto.example",
    businessDescription: "Independent garage offering MOTs, servicing and repairs.",
    servicesOffered: ["MOT testing", "Servicing", "Tyres", "Diagnostics"],
    approxDatabaseSize: 980,
    commissionRate: 8,
    status: "archived",
    internalNotes: "Pilot completed successfully. Owner paused further campaigns while relocating premises — revisit in spring.",
    createdAt: "2026-04-08T10:00:00.000Z",
    updatedAt: "2026-09-30T12:00:00.000Z",
    archivedAt: "2026-09-30T12:00:00.000Z",
    statusBeforeArchive: "paused",
  },
];

export const DEMO_CAMPAIGNS: Campaign[] = [
  { id: "demo-campaign-01", clientId: DEMO_CLIENT_IDS.abc, name: "Annual Boiler Service Reminder", status: "active", date: "2026-11-10T09:00:00.000Z", dateLabel: "Started", interestedEnquiries: 14, segment: "Boiler customers with no service in 14+ months" },
  { id: "demo-campaign-02", clientId: DEMO_CLIENT_IDS.brightside, name: "Six-Month Check-Up Recall", status: "active", date: "2026-11-04T08:30:00.000Z", dateLabel: "Started", interestedEnquiries: 7, segment: "Patients overdue a routine check-up" },
  { id: "demo-campaign-03", clientId: DEMO_CLIENT_IDS.brightside, name: "Hygienist Visit Reconnect", status: "active", date: "2026-11-18T08:30:00.000Z", dateLabel: "Started", interestedEnquiries: 3, segment: "Patients with no hygienist visit in 12+ months" },
  { id: "demo-campaign-04", clientId: DEMO_CLIENT_IDS.brightside, name: "Teeth Whitening Winter Offer", status: "awaiting_review", date: "2026-11-22T14:00:00.000Z", dateLabel: "Submitted", interestedEnquiries: 0, segment: "Past cosmetic treatment patients" },
  { id: "demo-campaign-05", clientId: DEMO_CLIENT_IDS.abc, name: "Winter Heating Check-Up", status: "scheduled", date: "2026-12-01T09:00:00.000Z", dateLabel: "Scheduled for", interestedEnquiries: 0, segment: "Heating customers in rural postcodes" },
  { id: "demo-campaign-06", clientId: DEMO_CLIENT_IDS.oakfield, name: "Garden Office Planning Season", status: "awaiting_review", date: "2026-11-24T11:00:00.000Z", dateLabel: "Submitted", interestedEnquiries: 0, segment: "Past quote requests from 2024–2025" },
  { id: "demo-campaign-07", clientId: DEMO_CLIENT_IDS.oakfield, name: "Maintenance Check Reminder", status: "draft", date: "2026-11-21T10:00:00.000Z", dateLabel: "Created", interestedEnquiries: 0, segment: "Customers with installs older than 3 years" },
  { id: "demo-campaign-08", clientId: DEMO_CLIENT_IDS.abc, name: "Bathroom Refit Reconnect", status: "completed", date: "2026-10-03T09:00:00.000Z", dateLabel: "Completed", interestedEnquiries: 6, segment: "Past bathroom enquiries not converted" },
  { id: "demo-campaign-09", clientId: DEMO_CLIENT_IDS.kestrel, name: "MOT Due Reminder", status: "paused", date: "2026-09-12T09:00:00.000Z", dateLabel: "Paused", interestedEnquiries: 2, segment: "Vehicles with MOT due within 60 days" },
  { id: "demo-campaign-10", clientId: DEMO_CLIENT_IDS.abc, name: "Power Flush Upgrade", status: "approved", date: "2026-11-23T16:20:00.000Z", dateLabel: "Approved", interestedEnquiries: 0, segment: "Systems older than 8 years" },
];

/**
 * Revenue figures sum to £12,450 across clients (demo only). With each
 * client's agreed rate this gives £975.50 earned, £458 paid and
 * £517.50 outstanding commission.
 */
export const DEMO_PERFORMANCE: ClientPerformance[] = [
  { clientId: DEMO_CLIENT_IDS.abc, revenueRecoveredPence: 625_000, commissionPaidPence: 25_000, interestedEnquiries: 20, bookingsMade: 11 },
  { clientId: DEMO_CLIENT_IDS.brightside, revenueRecoveredPence: 485_000, commissionPaidPence: 10_000, interestedEnquiries: 10, bookingsMade: 8 },
  { clientId: DEMO_CLIENT_IDS.kestrel, revenueRecoveredPence: 135_000, commissionPaidPence: 10_800, interestedEnquiries: 2, bookingsMade: 2 },
];

export const DEMO_PRIORITIES: Priority[] = [
  { id: "demo-priority-1", kind: "replies", title: "5 interested replies need attention", detail: "Pass to the business owner for a personal follow-up today", clientId: DEMO_CLIENT_IDS.abc, level: "high", statusLabel: "Today" },
  { id: "demo-priority-2", kind: "approval", title: "2 campaigns awaiting approval", detail: "Teeth Whitening Winter Offer · Garden Office Planning Season", clientId: null, level: "high", statusLabel: "Review" },
  { id: "demo-priority-3", kind: "follow_up", title: "Follow up with ABC Plumbing & Heating", detail: "Weekly results call — confirm which enquiries became bookings", clientId: DEMO_CLIENT_IDS.abc, level: "medium", statusLabel: "Fri 27 Nov" },
  { id: "demo-priority-4", kind: "payment", title: "£375 commission payment due", detail: "October verified sales — awaiting client payment", clientId: DEMO_CLIENT_IDS.abc, level: "medium", statusLabel: "Due 30 Nov" },
  { id: "demo-priority-5", kind: "review", title: "Review results from a completed campaign", detail: "Bathroom Refit Reconnect — 6 interested enquiries", clientId: DEMO_CLIENT_IDS.abc, level: "low", statusLabel: "This week" },
];

export const DEMO_ACTIVITY: ActivityEvent[] = [
  { id: "demo-activity-1", clientId: DEMO_CLIENT_IDS.abc, type: "call", summary: "Weekly results call: 3 enquiries booked in for boiler services.", actor: "Nexai Demo User", occurredAt: "2026-11-20T09:15:00.000Z" },
  { id: "demo-activity-2", clientId: DEMO_CLIENT_IDS.abc, type: "campaign", summary: "Annual Boiler Service Reminder went live.", actor: "Nexai Demo User", occurredAt: "2026-11-10T09:00:00.000Z" },
  { id: "demo-activity-3", clientId: DEMO_CLIENT_IDS.abc, type: "note", summary: "Owner asked for a separate campaign for power flushing.", actor: "Nexai Demo User", occurredAt: "2026-11-05T14:30:00.000Z" },
  { id: "demo-activity-4", clientId: DEMO_CLIENT_IDS.brightside, type: "campaign", summary: "Teeth Whitening Winter Offer submitted for practice manager review.", actor: "Nexai Demo User", occurredAt: "2026-11-22T14:00:00.000Z" },
  { id: "demo-activity-5", clientId: DEMO_CLIENT_IDS.brightside, type: "call", summary: "Monthly check-in: 8 recall bookings confirmed by reception.", actor: "Nexai Demo User", occurredAt: "2026-11-12T15:40:00.000Z" },
  { id: "demo-activity-6", clientId: DEMO_CLIENT_IDS.oakfield, type: "note", summary: "Requested evidence of how previous enquiries were collected.", actor: "Nexai Demo User", occurredAt: "2026-11-20T09:05:00.000Z" },
  { id: "demo-activity-7", clientId: DEMO_CLIENT_IDS.oakfield, type: "client_created", summary: "Client added as a prospect.", actor: "Nexai Demo User", occurredAt: "2026-10-21T11:15:00.000Z" },
  { id: "demo-activity-8", clientId: DEMO_CLIENT_IDS.lumen, type: "client_created", summary: "Client added as a prospect after introductory meeting.", actor: "Nexai Demo User", occurredAt: "2026-11-17T16:45:00.000Z" },
  { id: "demo-activity-9", clientId: DEMO_CLIENT_IDS.kestrel, type: "client_archived", summary: "Client archived while the business relocates.", actor: "Nexai Demo User", occurredAt: "2026-09-30T12:00:00.000Z" },
];
