"use client";

import { LogOut } from "lucide-react";
import { useFormStatus } from "react-dom";
import { demoSignOutAction } from "@/lib/actions/demo-auth";
import { cn } from "@/lib/utils";
import { useSidebar } from "./sidebar-context";

/** Shared-password demo session: no individual identity, just sign-out. */
export function DemoAccount() {
  const { collapsed } = useSidebar();
  return (
    <div className={cn("flex items-center gap-3 rounded-xl px-2 py-2", collapsed && "flex-col gap-2 px-0")}>
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#3a5578] to-navy-700 text-xs font-bold text-white ring-2 ring-white/10" aria-hidden>
        D
      </span>
      {collapsed ? (
        <span className="sr-only">Demo access (shared password)</span>
      ) : (
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-semibold text-white">Demo access</span>
          <span className="block truncate text-xs text-[#8ea3bd]">Shared password · fictional data</span>
        </span>
      )}
      <form action={demoSignOutAction}>
        <SignOut />
      </form>
    </div>
  );
}

function SignOut() {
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
