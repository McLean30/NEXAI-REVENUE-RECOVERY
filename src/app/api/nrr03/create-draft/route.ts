import { handleCreateDraftRequest } from "@/lib/integrations/nrr03-draft-handler";

/** Room for the 50-second Make.com timeout (fits every Vercel plan). */
export const maxDuration = 60;

export function POST(request: Request): Promise<Response> {
  return handleCreateDraftRequest(request);
}
