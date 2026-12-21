import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady, RiRestricted } from "@/components/revenue-intelligence/shared";
import { RepliesTabs } from "@/components/conversations/shared";
import { ReviewQueue } from "@/components/conversations/review-queue";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listReviewItems } from "@/lib/data/conversations";

export const metadata: Metadata = { title: "Review queue" };

export default function ReviewPage({ searchParams }: PageProps<"/replies-leads/review">) {
  return (
    <>
      <PageHeader title="Replies & Leads" description="Messages that can't safely be matched to one client and customer, or that need an owner or admin first. Assign or dismiss each with a reason." />
      {IS_DEMO_MODE ? <RiNotReady what="The review queue" /> : <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/replies-leads/review">["searchParams"] }) {
  const staff = await requireStaff();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  if (!isAdmin) return (<><RepliesTabs active="review" isAdmin={false} /><RiRestricted title="Owners and admins only" description="The review queue can contain messages for any client, so only owners and admins can see it." /></>);
  const p = await searchParams;
  const items = await listReviewItems(p.all === "1");
  if (items === "not_ready") return (<><RepliesTabs active="review" isAdmin /><RiNotReady what="The review queue" /></>);
  return (
    <>
      <RepliesTabs active="review" isAdmin reviewCount={items.filter((i) => i.status === "open").length} />
      <p className="mb-3 text-sm"><a className="font-semibold text-brand underline" href={p.all === "1" ? "/replies-leads/review" : "/replies-leads/review?all=1"}>{p.all === "1" ? "Show open items only" : "Include resolved items"}</a></p>
      <ReviewQueue items={items} />
    </>
  );
}
