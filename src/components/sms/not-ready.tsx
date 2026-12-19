import { Database } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";

/** Shown when the SMS migration hasn't been applied to this database. */
export function SmsNotReady({ what = "SMS" }: { what?: string }) {
  return (
    <Card>
      <EmptyState
        icon={<Database className="size-6" />}
        title={`${what} isn't set up in this database yet`}
        description="The database changes are prepared but haven't been applied here. Nothing is lost; everything else works as before."
      />
    </Card>
  );
}
