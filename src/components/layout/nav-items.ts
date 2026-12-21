import {
  ArrowLeftRight,
  BookOpen,
  ClipboardCheck,
  Filter,
  Gauge,
  RotateCcw,
  Target,
  Briefcase,
  CalendarDays,
  ClipboardList,
  Database,
  FileChartColumn,
  TrendingUp,
  Wallet,
  LayoutDashboard,
  Activity,
  Bot,
  MessageSquareReply,
  PoundSterling,
  Settings,
  Sparkles,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: LucideIcon;
  /** Milestone in which the section becomes functional (undefined = available now). */
  milestone?: number | string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Operations",
    items: [
      { href: "/", label: "Overview", shortLabel: "Overview", icon: LayoutDashboard },
      { href: "/clients", label: "Clients", shortLabel: "Clients", icon: Users },
      { href: "/atlas", label: "Atlas", shortLabel: "Atlas", icon: Bot },
    ],
  },
  {
    label: "Revenue recovery",
    items: [
      { href: "/customer-databases", label: "Customer Databases", shortLabel: "Databases", icon: Database },
      { href: "/campaign-studio", label: "Campaign Studio", shortLabel: "Studio", icon: Sparkles, milestone: 3 },
      { href: "/replies-leads", label: "Replies & Leads", shortLabel: "Leads", icon: MessageSquareReply, milestone: 5 },
    ],
  },
  {
    label: "Revenue intelligence",
    items: [
      { href: "/revenue-intelligence", label: "Revenue Overview", shortLabel: "Overview", icon: TrendingUp },
      { href: "/revenue-intelligence/quotations", label: "Lost Quotations", shortLabel: "Quotations", icon: ClipboardList },
      { href: "/revenue-intelligence/diary", label: "Fill My Diary", shortLabel: "Diary", icon: CalendarDays },
      { href: "/revenue-intelligence/jobs", label: "Jobs & Payments", shortLabel: "Jobs", icon: Briefcase },
      { href: "/revenue-intelligence/commission", label: "Revenue & Commission", shortLabel: "Commission", icon: Wallet },
      { href: "/revenue-intelligence/reports", label: "Client Reports", shortLabel: "Reports", icon: FileChartColumn },
      // The earlier Revenue & Commissions ledger, kept as read-only history once Revenue Intelligence is live.
      { href: "/revenue-commissions", label: "Revenue history", shortLabel: "History", icon: PoundSterling },
    ],
  },
  {
    label: "Customer intelligence",
    items: [
      { href: "/customer-intelligence", label: "Customer Overview", shortLabel: "Customers", icon: Gauge },
      { href: "/customer-intelligence/audit", label: "Database Audit", shortLabel: "Audit", icon: ClipboardCheck },
      { href: "/customer-intelligence/reactivation", label: "Reactivation", shortLabel: "Reactivation", icon: RotateCcw },
      { href: "/customer-intelligence/cross-selling", label: "Cross-Selling", shortLabel: "Cross-sell", icon: ArrowLeftRight },
      { href: "/customer-intelligence/opportunities", label: "Opportunity Centre", shortLabel: "Opportunities", icon: Target },
      { href: "/customer-intelligence/segments", label: "Customer Segments", shortLabel: "Segments", icon: Filter },
      { href: "/customer-intelligence/catalogue", label: "Service Catalogue", shortLabel: "Catalogue", icon: BookOpen },
    ],
  },
  {
    label: "Workspace",
    items: [
      { href: "/sms-health", label: "SMS Health", shortLabel: "SMS Health", icon: Activity },
      { href: "/settings", label: "Settings", shortLabel: "Settings", icon: Settings },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** Items shown in the mobile bottom tab bar (the rest live in the menu drawer). */
export const MOBILE_TAB_HREFS = ["/", "/clients", "/campaign-studio", "/replies-leads"];

const EXACT_HREFS = new Set(["/", "/revenue-intelligence", "/customer-intelligence"]);

export function isActivePath(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  // Section landing pages are active only on themselves, not on their sub-pages.
  if (EXACT_HREFS.has(href)) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}
