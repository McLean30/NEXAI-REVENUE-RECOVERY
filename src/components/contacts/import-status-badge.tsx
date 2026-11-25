import { Badge } from "@/components/ui/badge";

/** An import left "in progress" for over 30 minutes is shown as interrupted (it can be safely re-run). */
export function ImportStatusBadge({ status, createdAt }: { status: "in_progress" | "completed" | "cancelled" | "failed"; createdAt: string }) {
  if (status === "completed") return <Badge tone="teal">Completed</Badge>;
  if (status === "cancelled") return <Badge tone="slate">Cancelled</Badge>;
  if (status === "failed") return <Badge tone="rose">Failed</Badge>;
  // eslint-disable-next-line react-hooks/purity -- display-only age check, rendered on the server per request
  const stale = Date.now() - new Date(createdAt).getTime() > 30 * 60 * 1000;
  return stale ? <Badge tone="amber">Interrupted</Badge> : <Badge tone="blue">In progress</Badge>;
}
