import { Plus } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/misc";
import { OverviewDashboard } from "@/components/dashboard/overview-dashboard";

export default function OverviewPage() {
  return (
    <>
      <PageHeader
        title="Nexai Revenue Recovery"
        description="Your client campaigns, revenue opportunities and results in one place."
        actions={
          <ButtonLink href="/clients/new" icon={<Plus className="size-4" aria-hidden />}>
            Add client
          </ButtonLink>
        }
      />
      <OverviewDashboard />
    </>
  );
}
