import { IS_LIVE_MODE } from "@/lib/config";
import { handlePrepareRequest } from "@/lib/integrations/nrr03-handler";
import { handleLivePrepare } from "@/lib/integrations/live-handlers";

/** Room for the 50-second Make.com timeout (fits every Vercel plan). */
export const maxDuration = 60;

/** Live mode: staff session + Supabase. Demo mode (NRR_DEMO_MODE=true only): fictional data. */
export function POST(request: Request): Promise<Response> {
  return IS_LIVE_MODE ? handleLivePrepare(request) : handlePrepareRequest(request);
}
