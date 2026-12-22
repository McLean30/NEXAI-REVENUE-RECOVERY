import { DatabaseZap } from "lucide-react";
import { Card, CardBody } from "@/components/ui/card";

/** Shown in live mode when the Supabase settings are missing. Never falls back to demo data. */
export function ConfigurationRequired({ problem = null }: { problem?: string | null }) {
  return (
    <div className="mx-auto max-w-2xl py-10">
      <Card>
        <CardBody className="space-y-3">
          <p className="flex items-center gap-2 text-lg font-bold text-navy">
            <DatabaseZap className="size-5 text-brand" aria-hidden />
            Database configuration required
          </p>
          <p className="text-sm text-muted">
            Nexai Revenue Recovery runs on Supabase. Set <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> in
            the deployment&rsquo;s environment variables, then redeploy. No data is shown until the database is configured.
          </p>
          {problem ? <p className="rounded-lg bg-[#fdeeee] px-3 py-2 text-sm font-medium text-[#b42318]">Staging safety check: {problem}</p> : null}
        </CardBody>
      </Card>
    </div>
  );
}
