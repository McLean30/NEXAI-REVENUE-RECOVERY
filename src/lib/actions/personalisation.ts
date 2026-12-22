"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type Fail = { ok: false; code: string; message: string };
type Result<T = undefined> = { ok: true; data: T } | Fail;

/** Change which verified facts every recipient must have. Clears any approval (the database does this). */
export async function setPersonalisationBasisAction(input: unknown): Promise<Result<{ changed: boolean }>> {
  const p = z.object({ kind: z.enum(["email_campaign", "sms_campaign"]), id: z.string().uuid(), basis: z.enum(["first_name", "completed_service", "quote"]) }).strict().safeParse(input);
  if (!p.success) return { ok: false, code: "invalid", message: "Invalid request." };
  if (!IS_LIVE_MODE) return { ok: false, code: "error", message: "Supabase is not configured." };
  const a = await getStaffAccess();
  if (a.status !== "staff" || !canEditClients(a.staff.role)) return { ok: false, code: "forbidden", message: "You can't change this campaign." };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createSupabaseServerClient();
  const { data, error } = await db.rpc("nrr_set_personalisation_basis", { p_kind: p.data.kind, p_id: p.data.id, p_basis: p.data.basis });
  if (error) return { ok: false, code: "db", message: (error.message ?? "Couldn't change the personalisation.").slice(0, 200) };
  revalidatePath("/campaign-studio", "layout");
  return { ok: true, data: { changed: !!data?.changed } };
}
