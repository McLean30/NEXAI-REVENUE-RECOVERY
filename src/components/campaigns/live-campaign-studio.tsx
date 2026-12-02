"use client";

import { useState } from "react";
import { createLiveCampaignBackend } from "@/lib/data/campaign-backend";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import type { DatabaseFacts } from "@/lib/campaigns/preparation";
import { DemoCampaignStudio, type ScenarioStatus } from "./demo-campaign-studio";

/** Campaign Studio backed by the database. The backend is created in the browser from server-loaded drafts. */
export function LiveCampaignStudio({ scenarios, drafts, factsByClient }: {
  scenarios: ScenarioStatus[]; drafts: DemoCampaignDraft[]; factsByClient: Record<string, DatabaseFacts>;
}) {
  const [backend] = useState(() => createLiveCampaignBackend(drafts, factsByClient));
  return <DemoCampaignStudio scenarios={scenarios} backend={backend} />;
}
