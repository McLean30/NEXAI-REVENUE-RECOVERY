"use client";

import { LogOut } from "lucide-react";
import { useFormStatus } from "react-dom";
import { signOutAction } from "@/lib/actions/auth";
import type { NrrStaffRole } from "@/lib/types/database";
import { cn, initials } from "@/lib/utils";
import { useSidebar } from "./sidebar-context";

const ROLE_LABELS: Record<NrrStaffRole, string> = { owner: "Owner", admin: "Admin", operator: "Operator", viewer: "Viewer" };

export interface AccountSummary {
  fullName: string;
  email: string;
  role: NrrStaffRole;
}

/** Signed-in staff member with a sign-out button (live mode). */
export function LiveAccount({ account }: { account: AccountSummary }) {
  const { collapsed } = useSidebar();
  return (
    <div className={cn("flex items-center gap-3 rounded-xl px-2 py-2", collapsed && "flex-col gap-2 px-0")}>
      <span
        className="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#2b8cf0] to-brand text-xs font-bold text-white ring-2 ring-white/10"
        title={collapsed ? `${account.fullName} (${ROLE_LABELS[account.role]})` : undefined}
        aria-hidden
      >
        {initials(account.fullName)}
      </span>
      {collapsed ? (
        <span className="sr-only">
          Signed in as {account.fullName}, {ROLE_LABELS[account.role]}
        </span>
      ) : (
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-semibold text-white">{account.fullName}</span>
          <span className="block truncate text-xs text-[#8ea3bd]">
            {ROLE_LABELS[account.role]} · {account.email}
          </span>
        </span>
      )}
      <form action={signOutAction}>
        <SignOutButton />
      </form>
    </div>
  );
}

function SignOutButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      title="Sign out"
      className="grid size-10 shrink-0 place-items-center rounded-xl text-[#b7c6d8] transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
    >
      <LogOut className="size-[18px]" aria-hidden />
      <span className="sr-only">{pending ? "Signing out…" : "Sign out"}</span>
    </button>
  );
}

export function AccountSkeleton() {
  return (
    <div className="flex items-center gap-3 px-2 py-2" aria-hidden>
      <span className="size-9 animate-pulse rounded-full bg-white/10" />
      <span className="h-3 flex-1 animate-pulse rounded bg-white/10" />
    </div>
  );
}
