import { handleAtlasBoundary } from "@/lib/atlas/boundaries";

/** Atlas intelligence boundary (prepared, NOT active: 404 unless NRR_ATLAS_ENDPOINTS_ENABLED=true). See docs/atlas.md. */
export function POST(request: Request): Promise<Response> {
  return handleAtlasBoundary("operational", request);
}
