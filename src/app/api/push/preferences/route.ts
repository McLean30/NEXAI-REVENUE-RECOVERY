import { handlePreferences } from "@/lib/push/handlers";

export const maxDuration = 30;

export function POST(request: Request) {
  return handlePreferences(request);
}
