"use client";

import { useState } from "react";
import { createLiveCampaignBackend } from "@/lib/data/campaign-backend";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import type { DatabaseFacts } from "@/lib/campaigns/preparation";
import { DemoCampaignStudio, type BrevoRoutes, type ScenarioStatus } from "./demo-campaign-studio";

/**
 * Campaign Studio backed by the database. The backend is created in the browser
 * from server-loaded drafts and kept in step with every later server render.
 *
 * Why the sync matters: with Cache Components, Next.js keeps visited pages
 * alive (hidden with React Activity) instead of unmounting them, so this
 * component's state survives navigation. Campaigns saved elsewhere (for example
 * from Customer Databases) arrive as new props on the next visit or refresh;
 * without syncing, the studio would keep showing the list from its first visit.
 */
export function LiveCampaignStudio({ scenarios, drafts, factsByClient, brevoRoutes }: {
  scenarios: ScenarioStatus[]; drafts: DemoCampaignDraft[]; factsByClient: Record<string, DatabaseFacts>; brevoRoutes?: BrevoRoutes;
}) {
  const [backend] = useState(() => createLiveCampaignBackend(drafts, factsByClient));
  // React's "adjust state when a prop changes" pattern: the studio below reads the
  // updated list in this same render, so it is never one step behind the server.
  const [seen, setSeen] = useState({ drafts, factsByClient });
  if (seen.drafts !== drafts || seen.factsByClient !== factsByClient) {
    setSeen({ drafts, factsByClient });
    backend.sync(drafts, factsByClient, { notify: false });
  }
  return <DemoCampaignStudio scenarios={scenarios} backend={backend} brevoRoutes={brevoRoutes} />;
}
