import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { liveConfig } from "@/lib/live/config";
import { serviceDb } from "@/lib/live/service-db";
import { unsubscribeConfig, verifyUnsubscribe } from "@/lib/campaigns/unsubscribe";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false, follow: false } };

/** Public page a customer reaches from an email. Showing it changes nothing; the button unsubscribes. */
export default function UnsubscribePage({ params, searchParams }: PageProps<"/u/[token]">) {
  return (
    <main className="grid min-h-dvh place-items-center bg-[#f5f7fa] px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-[#e3e8ef] bg-white p-6 shadow-sm">
        <Suspense fallback={<p className="text-sm text-[#5b6b7f]">Loading…</p>}>
          <Body params={params} searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function Body({ params, searchParams }: { params: PageProps<"/u/[token]">["params"]; searchParams: PageProps<"/u/[token]">["searchParams"] }) {
  await connection();
  const { token } = await params;
  const sp = await searchParams;
  const cfg = unsubscribeConfig();
  const secret = liveConfig().secret;
  const ref = cfg ? verifyUnsubscribe(token, cfg.secret) : null;
  const info = ref && secret ? (await serviceDb().rpc("nrr_unsubscribe", { p_secret: secret, p_kind: ref.kind, p_ref: ref.id, p_apply: false, p_method: "link" })).data : null;
  if (!ref || !info || info.status === "not_found") {
    return (<><h1 className="text-xl font-semibold text-[#14243a]">This link isn&apos;t valid</h1>
      <p className="mt-2 text-sm leading-relaxed text-[#5b6b7f]">It may have been copied incompletely. To stop these emails, reply to the email with the word UNSUBSCRIBE.</p></>);
  }
  const business = String(info.business_name ?? "this business");
  if (sp.done === "1" || info.status === "already_unsubscribed") {
    return (<><h1 className="text-xl font-semibold text-[#14243a]">You&apos;re unsubscribed</h1>
      <p className="mt-2 text-sm leading-relaxed text-[#5b6b7f]">{business} won&apos;t send you marketing emails any more. This takes effect immediately.</p></>);
  }
  return (
    <>
      <h1 className="text-xl font-semibold text-[#14243a]">Unsubscribe from {business} emails?</h1>
      <p className="mt-2 text-sm leading-relaxed text-[#5b6b7f]">You&apos;ll stop receiving marketing emails from {business}. Other businesses aren&apos;t affected.</p>
      <form method="post" action={`/api/unsubscribe/${token}`} className="mt-5">
        <input type="hidden" name="confirm" value="1" />
        <button type="submit" className="h-11 w-full rounded-xl bg-[#14243a] px-4 text-sm font-semibold text-white hover:bg-[#1d3352] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2f7be5]">
          Unsubscribe
        </button>
      </form>
    </>
  );
}
