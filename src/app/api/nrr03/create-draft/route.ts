import { IS_LIVE_MODE } from "@/lib/config";
import { handleCreateDraftRequest } from "@/lib/integrations/nrr03-draft-handler";
import { handleLiveCreateDraft } from "@/lib/integrations/live-handlers";

/** Room for the 50-second Make.com timeout (fits every Vercel plan). */
export const maxDuration = 60;

/** Live mode: staff session + Supabase. Demo mode (NRR_DEMO_MODE=true only): fictional data. */
export function POST(request: Request): Promise<Response> {
  return IS_LIVE_MODE ? handleLiveCreateDraft(request) : handleCreateDraftRequest(request);
}
