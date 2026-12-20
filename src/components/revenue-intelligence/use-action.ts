"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useToast } from "@/components/ui/toast";

type ActionResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

/** Run a server action with a pending state, a toast and a refresh of the server-rendered page. */
export function useAction() {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run<T>(action: () => Promise<ActionResult<T>>, opts: { success?: string | ((data: T) => string); onDone?: (data: T) => void; refresh?: boolean } = {}) {
    setError(null);
    startTransition(async () => {
      const res = await action();
      if (!res.ok) {
        setError(res.message);
        toast({ tone: "error", title: res.message });
        return;
      }
      if (opts.success) toast({ tone: "success", title: typeof opts.success === "function" ? opts.success(res.data) : opts.success });
      opts.onDone?.(res.data);
      if (opts.refresh !== false) router.refresh();
    });
  }
  return { run, pending, error, setError };
}
