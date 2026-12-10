import { handleLiveDraftRequest } from "@/lib/campaigns/delivery-routes";

/** Room for the Make.com / Brevo calls (fits every Vercel plan). Owner/admin only; see src/lib/campaigns/delivery-routes.ts. */
export const maxDuration = 60;

export function POST(request: Request): Promise<Response> {
  return handleLiveDraftRequest(request);
}
