import {
  Database,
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
      { href: "/revenue-commissions", label: "Revenue & Commissions", shortLabel: "Revenue", icon: PoundSterling, milestone: 6 },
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

export function isActivePath(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
