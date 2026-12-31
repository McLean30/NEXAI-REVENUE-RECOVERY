import { handleAtlasBoundary } from "@/lib/atlas/boundaries";

/** Atlas: every specialist's facts in one call (404 unless NRR_ATLAS_ENDPOINTS_ENABLED=true). See docs/atlas-intelligence-2027-01.md. */
export function POST(request: Request): Promise<Response> {
  return handleAtlasBoundary("briefing", request);
}
