import { IS_LIVE_MODE } from "@/lib/config";
import { handleAnalyseRequest } from "@/lib/integrations/nrr01-handler";
import { handleLiveAnalyse } from "@/lib/integrations/live-handlers";

/** Room for the 50-second Make.com timeout (fits every Vercel plan). */
export const maxDuration = 60;

/** Live mode: staff session + Supabase. Demo mode (NRR_DEMO_MODE=true only): fictional data. */
export function POST(request: Request): Promise<Response> {
  return IS_LIVE_MODE ? handleLiveAnalyse(request) : handleAnalyseRequest(request);
}
