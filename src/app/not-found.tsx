import { Compass, LayoutDashboard } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";

export default function NotFound() {
  return (
    <Card className="mx-auto mt-6 max-w-xl">
      <EmptyState
        headingLevel="h1"
        icon={<Compass className="size-6" />}
        title="Page not found"
        description="The page you're looking for doesn't exist or has moved."
        action={
          <ButtonLink href="/" icon={<LayoutDashboard className="size-4" aria-hidden />}>
            Go to overview
          </ButtonLink>
        }
      />
    </Card>
  );
}
