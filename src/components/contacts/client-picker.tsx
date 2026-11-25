"use client";

import { useRouter } from "next/navigation";
import { useId, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Select } from "@/components/ui/form-controls";
import type { ClientOption } from "@/lib/contacts/types";

/** Choosing a client navigates (?client=…) so every figure on the page is for that client only. */
export function ClientPicker({ clients, value, basePath }: { clients: ClientOption[]; value: string; basePath: string }) {
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
      <label htmlFor={id} className="text-sm font-semibold text-navy">
        Client
      </label>
      <div className="relative min-w-0 sm:w-80">
        <Select
          id={id}
          value={value}
          onChange={(e) => start(() => router.push(`${basePath}?client=${e.target.value}`))}
          aria-describedby={`${id}-hint`}
        >
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.businessName}
              {c.archived ? " (archived)" : ""}
            </option>
          ))}
        </Select>
      </div>
      <span id={`${id}-hint`} className="sr-only">
        Changing the client reloads the page for that client
      </span>
      {pending && <Loader2 className="size-4 animate-spin text-muted" aria-label="Loading" />}
    </div>
  );
}
