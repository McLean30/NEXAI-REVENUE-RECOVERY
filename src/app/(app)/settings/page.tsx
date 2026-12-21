import Link from "next/link";
import type { Metadata } from "next";
import {
  Building,
  Database,
  FlaskConical,
  KeyRound,
  Lock,
  Mail,
  Palette,
  ShieldCheck,
  Sparkles,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/misc";
import { ResetDemoDataButton } from "@/components/layout/reset-demo-data";
import { PushNotificationsSettings } from "@/components/settings/push-notifications";
import { IS_LIVE_MODE, SUPABASE_URL, getServerConfigStatus } from "@/lib/config";
import { getStaffAccess } from "@/lib/auth/staff";
import { Suspense } from "react";
import { ConversationAlertsSettings } from "@/components/settings/conversation-alerts";
import { getAlertSettings } from "@/lib/data/conversations";

export const metadata: Metadata = { title: "Settings" };

interface SettingsArea {
  icon: LucideIcon;
  title: string;
  description: string;
  milestone: number | string;
}

const AREAS: SettingsArea[] = [
  { icon: Building, title: "Nexai account", description: "Company details, billing contact and default commission terms.", milestone: 2 },
  { icon: Workflow, title: "Make.com connections", description: "The NRR 01–04 webhook addresses are set in Vercel's environment settings, not here.", milestone: 3 },
  { icon: Mail, title: "Brevo connections", description: "Per-client sender details and lists. Today, unsent drafts are created through NRR 03 with the Nexai sender.", milestone: 4 },
  { icon: Sparkles, title: "OpenAI configuration", description: "Model choice and usage limits for analysis, copywriting and reply classification.", milestone: 3 },
  { icon: Lock, title: "Security settings", description: "Sign-in policy, multi-factor authentication, session length and audit log access.", milestone: 7 },
  { icon: Palette, title: "Branding", description: "Upload the official Nexai logo and adjust workspace branding.", milestone: 7 },
];

export default function SettingsPage() {
  const envStatus = getServerConfigStatus();
  return (
    <>
      <PageHeader title="Settings" description="Workspace configuration, connections, notifications and security." actions={<Link href="/settings/integrations" className="rounded-xl border border-line bg-surface px-3 py-2 text-sm font-semibold text-navy shadow-card hover:bg-brand-50">Integration Control Centre</Link>} />

      <div className="space-y-6 lg:space-y-8">
        {IS_LIVE_MODE ? (
          <Card id="data-mode" className="scroll-mt-24 overflow-hidden">
            <div className="border-b border-[#bfe8e2] bg-teal-50 px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-center gap-3">
                <span className="grid size-10 place-items-center rounded-xl bg-[#d3f1ec] text-teal-700" aria-hidden>
                  <Database className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[15px] font-semibold text-navy">Data mode: Live</h2>
                  <p className="text-sm text-teal-700">Connected to the shared Nexai Supabase project.</p>
                </div>
                <Badge tone="teal">Live</Badge>
              </div>
            </div>
            <CardBody className="grid gap-6 lg:grid-cols-2">
              <ul className="space-y-2.5 text-sm leading-relaxed text-ink">
                <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Client records are stored in Supabase and available on any device you sign in from.</li>
                <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Only the owner account can sign in (password only). Any other Supabase account is refused.</li>
                <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Row Level Security protects every query in the database, not just in the dashboard.</li>
                <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Client changes are recorded in an access-controlled audit log.</li>
                <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Revenue Recovery tables are prefixed nrr_ and kept separate from other Nexai applications.</li>
              </ul>
              <div className="rounded-2xl border border-line bg-canvas p-4">
                <h3 className="text-sm font-semibold text-navy">Your access</h3>
                <Suspense fallback={<p className="mt-2 text-sm text-muted">Loading…</p>}>
                  <CurrentStaff />
                </Suspense>
                <p className="mt-4 text-xs leading-relaxed text-muted">
                  Supabase project: <span className="font-mono break-all">{SUPABASE_URL.replace(/^https:\/\//, "")}</span>
                </p>
              </div>
            </CardBody>
          </Card>
        ) : (
        <Card id="data-mode" className="scroll-mt-24 overflow-hidden">
          <div className="border-b border-[#f1d9a6] bg-[#fff8ea] px-5 py-4 sm:px-6">
            <div className="flex flex-wrap items-center gap-3">
              <span className="grid size-10 place-items-center rounded-xl bg-[#ffefcc] text-[#9a5800]" aria-hidden>
                <FlaskConical className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-[15px] font-semibold text-navy">Data mode: Demo</h2>
                <p className="text-sm text-[#7a4a0a]">This workspace is not connected to a database and has no real sign-in.</p>
              </div>
              <Badge tone="amber">Demo mode</Badge>
            </div>
          </div>
          <CardBody className="grid gap-6 lg:grid-cols-2">
            <ul className="space-y-2.5 text-sm leading-relaxed text-ink">
              <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />All clients, campaigns and figures are fictional demonstration data.</li>
              <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Client changes are saved in this browser&apos;s local storage only. They are not sent anywhere, are not shared with other devices and are not secure storage.</li>
              <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Forms only accept fictional email domains (such as .example) and require confirmation that details are fictional.</li>
              <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />Access uses one shared demo password, checked on the server. It identifies no individual and only unlocks fictional demo data; sessions expire after 8 hours.</li>
              <li className="flex gap-2.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />No emails are sent and no external services are called.</li>
            </ul>
            <div className="rounded-2xl border border-line bg-canvas p-4">
              <h3 className="text-sm font-semibold text-navy">Demo data in this browser</h3>
              <p className="mt-1 text-sm text-muted">Restore the original fictional clients and remove any demo changes you have made.</p>
              <div className="mt-4">
                <ResetDemoDataButton />
              </div>
            </div>
          </CardBody>
        </Card>
        )}

        {/* Owner-only dashboard: anyone who can open Settings is the owner; the server re-checks every request. */}
        <PushNotificationsSettings live={IS_LIVE_MODE} canEdit />
        {IS_LIVE_MODE && <Suspense fallback={null}><LiveConversationAlerts /></Suspense>}

        <section aria-labelledby="areas-heading">
          <h2 id="areas-heading" className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">
            Not yet configurable in the dashboard
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3">
            {AREAS.map(({ icon: Icon, title, description, milestone }) => (
              <li key={title} className="flex flex-col rounded-2xl border border-line bg-surface p-5 shadow-card">
                <div className="flex items-start justify-between gap-3">
                  <span className="grid size-10 place-items-center rounded-xl bg-ice text-brand" aria-hidden>
                    <Icon className="size-5" />
                  </span>
                  {!IS_LIVE_MODE && <Badge tone="slate">Milestone {milestone}</Badge>}
                </div>
                <h3 className="mt-4 text-[15px] font-semibold text-navy">{title}</h3>
                <p className="mt-1 flex-1 text-sm leading-relaxed text-muted">{description}</p>
                <p className="mt-4 flex items-center gap-1.5 text-xs font-medium text-muted">
                  <Lock className="size-3.5" aria-hidden /> Not configurable here yet
                </p>
              </li>
            ))}
          </ul>
        </section>

        <Card>
          <CardHeader
            title="Environment configuration"
            description="Presence check only — values are never displayed or sent to the browser"
            icon={<KeyRound className="size-[18px]" />}
          />
          <ul className="divide-y divide-line">
            {envStatus.map((v) => (
              <li key={v.key} className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-navy">{v.label}</p>
                  <p className="font-mono text-xs break-all text-muted">{v.key}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={v.serverOnly ? "navy" : "sky"} dot={false}>{v.serverOnly ? "Server only" : "Public"}</Badge>
                  {v.configured ? <Badge tone="teal">Provided</Badge> : <Badge tone="slate">Not set</Badge>}
                </div>
              </li>
            ))}
          </ul>
          <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-muted sm:px-6">
            Make.com webhook URLs are used only by the server, when a person runs NRR 01–04 from the dashboard. Secret keys must only ever be set as
            server-side environment variables, never with a NEXT_PUBLIC_ prefix.
          </p>
        </Card>
      </div>
    </>
  );
}

const ROLE_DESCRIPTIONS = {
  owner: "Owner — full access to every client and the audit log.",
  admin: "Admin — full access to every client and the audit log.",
  operator: "Operator — can view and edit the clients assigned to you, and add new clients.",
  viewer: "Viewer — read-only access to the clients assigned to you.",
} as const;

async function CurrentStaff() {
  const access = await getStaffAccess();
  if (access.status !== "staff") return null;
  return (
    <div className="mt-2 text-sm">
      <p className="font-semibold text-navy">{access.staff.fullName}</p>
      <p className="text-muted">{access.staff.email}</p>
      <p className="mt-2 text-ink">{ROLE_DESCRIPTIONS[access.staff.role]}</p>
    </div>
  );
}

async function LiveConversationAlerts() {
  const s = await getAlertSettings().catch(() => "not_ready" as const);
  if (s === "not_ready") return null;
  return <ConversationAlertsSettings prefs={s.prefs} recent={s.recent} />;
}
