"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronsLeft, ChevronsRight, FlaskConical, Menu, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { demoClientStore } from "@/lib/data/demo-client-store";
import { MOBILE_TAB_HREFS, NAV_GROUPS, NAV_ITEMS, isActivePath, type NavItem } from "./nav-items";
import { Wordmark } from "./wordmark";
import { DemoModeBanner } from "./demo-mode-banner";
import { SessionWatcher } from "./session-watcher";
import { SidebarContext } from "./sidebar-context";

const COLLAPSE_KEY = "nexai-rr:sidebar-collapsed";

/* ------------------------------------------------------------------------ */
/* Navigation list                                                          */
/* ------------------------------------------------------------------------ */

interface NavListProps {
  collapsed?: boolean;
  onNavigate?: () => void;
}

function NavList({ pathname, collapsed, onNavigate }: NavListProps & { pathname: string | null }) {
  const activeGroup = NAV_GROUPS.find((g) => g.items.some((i) => isActivePath(pathname, i.href)))?.label ?? null;
  // One category open at a time; it follows the current page when the page moves to another category
  // (adjusted during render, so there is no flash), and the person can still close it.
  const [open, setOpen] = useState<string | null>(activeGroup);
  const [seenActive, setSeenActive] = useState<string | null>(activeGroup);
  if (activeGroup !== seenActive) { setSeenActive(activeGroup); if (activeGroup) setOpen(activeGroup); }
  const headings = useRef<(HTMLButtonElement | null)[]>([]);

  // The compact sidebar keeps every icon visible: nothing is hidden behind a heading it can't show.
  if (collapsed) {
    return (
      <nav aria-label="Main" className="flex flex-col gap-6">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <p className="sr-only">{group.label}</p>
            <ul className="flex flex-col gap-1">
              {group.items.map((item) => (
                <li key={item.href}>
                  <SidebarLink item={item} active={isActivePath(pathname, item.href)} collapsed onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    );
  }

  function onHeadingKey(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = NAV_GROUPS.length - 1;
    const to = e.key === "ArrowDown" ? (index === last ? 0 : index + 1) : e.key === "ArrowUp" ? (index === 0 ? last : index - 1)
      : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null) return;
    e.preventDefault();
    headings.current[to]?.focus();
  }

  return (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {NAV_GROUPS.map((group, index) => {
        const expanded = open === group.label;
        const id = `nav-group-${index}`;
        const holdsActive = group.label === activeGroup;
        return (
          <div key={group.label}>
            <button
              type="button"
              ref={(el) => { headings.current[index] = el; }}
              id={`${id}-heading`}
              aria-expanded={expanded}
              aria-controls={id}
              onClick={() => setOpen(expanded ? null : group.label)}
              onKeyDown={(e) => onHeadingKey(e, index)}
              className={cn(
                "flex h-9 w-full items-center gap-2 rounded-lg px-3 text-left text-[11px] font-semibold tracking-[0.12em] uppercase transition-colors duration-150",
                "hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6cb6ff]",
                expanded || holdsActive ? "text-[#a9bbd1]" : "text-[#7f94ae]",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{group.label}</span>
              {!expanded && holdsActive && <span className="size-1.5 shrink-0 rounded-full bg-[#4aa3f5]" aria-hidden />}
              <ChevronDown
                className={cn("size-3.5 shrink-0 transition-transform duration-[220ms] ease-out motion-reduce:transition-none", expanded ? "rotate-0" : "-rotate-90")}
                aria-hidden
              />
            </button>
            {/* Height animates through grid rows (no measuring, no layout jump); closed items are inert, so Tab skips them. */}
            <div
              id={id}
              role="region"
              aria-labelledby={`${id}-heading`}
              inert={!expanded}
              className={cn(
                "grid transition-[grid-template-rows,opacity] duration-[220ms] ease-out motion-reduce:transition-none",
                expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
              )}
            >
              <ul className="flex min-h-0 flex-col gap-1 overflow-hidden">
                {group.items.map((item, i) => (
                  <li key={item.href} className={cn(i === 0 && "pt-1", i === group.items.length - 1 && "pb-3")}>
                    <SidebarLink item={item} active={isActivePath(pathname, item.href)} onNavigate={onNavigate} />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        );
      })}
    </nav>
  );
}

function SidebarLink({ item, active, collapsed, onNavigate }: { item: NavItem; active: boolean } & NavListProps) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      title={collapsed ? item.label : undefined}
      className={cn(
        "group relative flex h-11 items-center gap-3 rounded-xl px-3 text-[14px] font-medium transition-colors duration-150",
        active ? "bg-white/[0.09] text-white" : "text-[#b7c6d8] hover:bg-white/[0.05] hover:text-white",
        collapsed && "justify-center px-0",
      )}
    >
      {active && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full bg-[#4aa3f5]" aria-hidden />}
      <Icon
        className={cn("size-[18px] shrink-0 transition-colors", active ? "text-[#6cb6ff]" : "text-[#8ea3bd] group-hover:text-white")}
        aria-hidden
      />
      {collapsed ? (
        <span className="sr-only">{item.label}</span>
      ) : (
        <>
          <span className="truncate">{item.label}</span>
          {item.milestone && (
            <span className="ml-auto rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#8ea3bd]">
              M{item.milestone}
            </span>
          )}
        </>
      )}
    </Link>
  );
}

/** Reads the pathname; wrapped in Suspense because it can suspend on dynamic routes. */
function ActiveNavList(props: NavListProps) {
  const pathname = usePathname();
  return <NavList pathname={pathname} {...props} />;
}

function Navigation(props: NavListProps) {
  return (
    <Suspense fallback={<NavList pathname={null} {...props} />}>
      <ActiveNavList {...props} />
    </Suspense>
  );
}

/* ------------------------------------------------------------------------ */
/* Account + demo panel                                                      */
/* ------------------------------------------------------------------------ */

function DemoPanel({ collapsed, onReset }: { collapsed?: boolean; onReset: () => void }) {
  if (collapsed) {
    return (
      <button
        type="button"
        onClick={onReset}
        title="Reset demo data"
        className="mx-auto grid size-11 place-items-center rounded-xl text-[#f5c46b] transition-colors hover:bg-white/[0.06]"
      >
        <RotateCcw className="size-[18px]" aria-hidden />
        <span className="sr-only">Reset demo data</span>
      </button>
    );
  }
  return (
    <div className="rounded-2xl border border-[#f5c46b]/25 bg-[#f5c46b]/[0.07] p-3.5 [@media(max-height:880px)]:p-2.5">
      <p className="flex items-center gap-2 text-xs font-bold tracking-wider text-[#f5c46b] uppercase">
        <FlaskConical className="size-3.5" aria-hidden /> Demo mode
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-[#c4d1e0] [@media(max-height:880px)]:hidden">
        Fictional data only. Changes are saved in this browser, not a database.
      </p>
      <button
        type="button"
        onClick={onReset}
        className="mt-2.5 -ml-2 inline-flex h-9 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-white transition-colors hover:bg-white/[0.07]"
      >
        <RotateCcw className="size-3.5" aria-hidden /> Reset demo data
      </button>
    </div>
  );
}

function AccountArea({ collapsed }: { collapsed?: boolean }) {
  return (
    <div
      className={cn("flex items-center gap-3 rounded-xl px-2 py-2", collapsed && "justify-center px-0")}
      title={collapsed ? "Nexai Demo User — not signed in (demo mode has no sign-in)" : undefined}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#3a5578] to-navy-700 text-xs font-bold text-white ring-2 ring-white/10" aria-hidden>
        ND
      </span>
      {collapsed ? (
        <span className="sr-only">Nexai Demo User, not signed in</span>
      ) : (
        <span className="min-w-0 leading-tight">
          <span className="block truncate text-sm font-semibold text-white">Nexai Demo User</span>
          <span className="block truncate text-xs text-[#8ea3bd]">Demo session · not signed in</span>
        </span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Mobile                                                                    */
/* ------------------------------------------------------------------------ */

function MobileDrawer({ open, onClose, onReset, footer }: { open: boolean; onClose: () => void; onReset: () => void; footer?: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && panelRef.current) {
        const els = panelRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = overflow;
      previouslyFocused?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] lg:hidden">
      <div className="absolute inset-0 animate-fade-in bg-navy-900/60 backdrop-blur-[2px]" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        id="mobile-navigation"
        role="dialog"
        aria-modal="true"
        aria-label="Navigation menu"
        className="safe-bottom absolute inset-y-0 left-0 flex w-[min(20rem,86vw)] animate-slide-in-left flex-col bg-navy shadow-pop"
      >
        <div className="brand-glow-x flex h-16 items-center justify-between border-b border-white/[0.06] px-4">
          <Wordmark />
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="grid size-11 place-items-center rounded-xl text-[#b7c6d8] transition-colors hover:bg-white/[0.07] hover:text-white"
            aria-label="Close menu"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-4">
          <Navigation onNavigate={onClose} />
        </div>
        <div className="space-y-3 border-t border-white/[0.08] p-3">
          {footer ?? (
            <>
              <DemoPanel onReset={onReset} />
              <AccountArea />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function MobileTabBar({ onOpenMenu, menuOpen }: { onOpenMenu: () => void; menuOpen: boolean }) {
  const tabs = MOBILE_TAB_HREFS.map((href) => NAV_ITEMS.find((i) => i.href === href)!);
  return (
    <nav
      aria-label="Quick navigation"
      className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 shadow-[0_-4px_20px_-8px_rgb(20_38_61/0.12)] backdrop-blur-md lg:hidden"
    >
      <ul className="mx-auto grid max-w-lg grid-cols-5">
        <Suspense fallback={tabs.map((t) => <TabLink key={t.href} item={t} active={false} />)}>
          <ActiveTabs tabs={tabs} />
        </Suspense>
        <li>
          <button
            type="button"
            onClick={onOpenMenu}
            aria-expanded={menuOpen}
            aria-controls="mobile-navigation"
            className="flex h-16 w-full flex-col items-center justify-center gap-1 text-[11px] font-semibold text-muted transition-colors hover:text-navy"
          >
            <Menu className="size-5" aria-hidden />
            More
          </button>
        </li>
      </ul>
    </nav>
  );
}

function ActiveTabs({ tabs }: { tabs: NavItem[] }) {
  const pathname = usePathname();
  return tabs.map((t) => <TabLink key={t.href} item={t} active={isActivePath(pathname, t.href)} />);
}

function TabLink({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <li>
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors",
          active ? "text-brand" : "text-muted hover:text-navy",
        )}
      >
        {active && <span className="absolute top-0 h-[3px] w-8 rounded-b-full bg-brand" aria-hidden />}
        <Icon className="size-5" aria-hidden />
        {item.shortLabel}
      </Link>
    </li>
  );
}

/* ------------------------------------------------------------------------ */
/* Shell                                                                     */
/* ------------------------------------------------------------------------ */

interface AppShellProps {
  children: ReactNode;
  /** "demo": fictional browser data, no sign-in. "live": Supabase + staff sign-in. */
  mode: "demo" | "live";
  /** Account area with sign-out (live: staff member; demo: shared demo access). */
  account?: ReactNode;
}

export function AppShell({ children, mode, account }: AppShellProps) {
  const demo = mode === "demo";
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const { toast } = useToast();

  // Restore the desktop sidebar preference after hydration.
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading a browser-only preference after hydration
      if (window.localStorage.getItem(COLLAPSE_KEY) === "1") setCollapsed(true);
    } catch {
      // storage unavailable: keep default
    }
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      } catch {
        // ignore
      }
      return !c;
    });
  };

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const requestReset = useCallback(() => {
    setDrawerOpen(false);
    setConfirmReset(true);
  }, []);
  const cancelReset = useCallback(() => setConfirmReset(false), []);

  const doReset = () => {
    demoClientStore.reset();
    setConfirmReset(false);
    toast({ tone: "success", title: "Demo data reset", description: "The original fictional clients have been restored." });
  };

  return (
    <div className="min-h-dvh">
      <a
        href="#main-content"
        className="sr-only z-[100] rounded-lg bg-brand px-4 py-2 font-semibold text-white focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to main content
      </a>

      {/* Desktop sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden flex-col bg-navy transition-[width] duration-200 ease-out lg:flex",
          "bg-[radial-gradient(120%_60%_at_0%_0%,rgb(22_120_220/0.16),transparent_60%)]",
          collapsed ? "w-[76px]" : "w-[264px]",
        )}
      >
        <div className={cn("brand-glow flex h-[88px] items-center border-b border-white/[0.06] px-5", collapsed && "justify-center px-0")}>
          <Link href="/" className="rounded-xl" aria-label="Nexai Revenue Recovery — Overview">
            <Wordmark collapsed={collapsed} />
          </Link>
        </div>
        <div className={cn("flex-1 overflow-y-auto px-3 pt-3 pb-4", collapsed && "px-2.5")}>
          <Navigation collapsed={collapsed} />
        </div>
        <div className={cn("space-y-3 border-t border-white/[0.08] p-3", collapsed && "px-2.5")}>
          {demo ? (
            <>
              <DemoPanel collapsed={collapsed} onReset={requestReset} />
              {account ? <SidebarContext value={{ collapsed }}>{account}</SidebarContext> : <AccountArea collapsed={collapsed} />}
            </>
          ) : (
            <SidebarContext value={{ collapsed }}>{account}</SidebarContext>
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            className={cn(
              "flex h-10 w-full items-center gap-2 rounded-xl px-3 text-xs font-semibold text-[#8ea3bd] transition-colors hover:bg-white/[0.05] hover:text-white",
              collapsed && "justify-center px-0",
            )}
          >
            {collapsed ? <ChevronsRight className="size-4" aria-hidden /> : <ChevronsLeft className="size-4" aria-hidden />}
            {collapsed ? <span className="sr-only">Expand sidebar</span> : "Collapse sidebar"}
          </button>
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="brand-glow-x sticky top-0 z-40 flex h-16 items-center gap-2 px-3 shadow-[0_6px_20px_-12px_rgb(14_27_44/0.8)] lg:hidden">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-expanded={drawerOpen}
          aria-controls="mobile-navigation"
          className="grid size-11 place-items-center rounded-xl text-[#c4d1e0] transition-colors hover:bg-white/[0.07] hover:text-white"
          aria-label="Open menu"
        >
          <Menu className="size-5" aria-hidden />
        </button>
        <Link href="/" className="rounded-xl" aria-label="Nexai Revenue Recovery — Overview">
          <Wordmark />
        </Link>
        {demo && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-[#f5c46b]/35 bg-[#f5c46b]/10 px-2.5 py-1 text-[11px] font-bold tracking-wider text-[#f5c46b] uppercase">
            <FlaskConical className="size-3" aria-hidden /> Demo
          </span>
        )}
      </header>

      <MobileDrawer
        open={drawerOpen}
        onClose={closeDrawer}
        onReset={requestReset}
        footer={
          demo && !account ? undefined : (
            <>
              {demo && <DemoPanel onReset={requestReset} />}
              <SidebarContext value={{ collapsed: false }}>{account}</SidebarContext>
            </>
          )
        }
      />
      {!demo && <SessionWatcher />}

      <div className={cn("transition-[padding] duration-200 ease-out", collapsed ? "lg:pl-[76px]" : "lg:pl-[264px]")}>
        {demo && <DemoModeBanner />}
        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1400px] px-4 pt-5 pb-28 outline-none sm:px-6 sm:pt-7 lg:px-10 lg:pt-8 lg:pb-14">
          {children}
        </main>
      </div>

      <MobileTabBar onOpenMenu={() => setDrawerOpen(true)} menuOpen={drawerOpen} />

      <ConfirmDialog
        open={confirmReset}
        title="Reset demo data?"
        description="This restores the original fictional clients and discards any demo changes made in this browser. Nothing else is affected."
        confirmLabel="Reset demo data"
        icon={<RotateCcw className="size-5" />}
        onConfirm={doReset}
        onCancel={cancelReset}
      />
    </div>
  );
}
