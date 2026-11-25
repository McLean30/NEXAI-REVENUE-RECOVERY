"use client";

import { RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Card className="mx-auto mt-6 max-w-xl">
      <EmptyState
        headingLevel="h1"
        icon={<TriangleAlert className="size-6" />}
        title="Something went wrong"
        description="This page couldn't be displayed. Your demo data is unaffected. Please try again."
        action={
          <Button onClick={reset} icon={<RefreshCw className="size-4" aria-hidden />}>
            Try again
          </Button>
        }
      />
    </Card>
  );
}
