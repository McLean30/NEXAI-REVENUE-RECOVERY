"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";

/** Refresh with a "last updated" time (the server's read time, in UK time). */
export function RefreshBar({ loadedAt }: { loadedAt: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const t = new Date(loadedAt).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <span role="status">Last updated {t}</span>
      <Button size="sm" variant="ghost" icon={<RefreshCw className={`size-4 ${pending ? "animate-spin" : ""}`} />} onClick={() => start(() => router.refresh())}>Refresh</Button>
    </div>
  );
}
