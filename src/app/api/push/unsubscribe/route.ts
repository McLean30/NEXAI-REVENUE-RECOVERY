import { handleUnsubscribe } from "@/lib/push/handlers";

export const maxDuration = 30;

export function POST(request: Request) {
  return handleUnsubscribe(request);
}
