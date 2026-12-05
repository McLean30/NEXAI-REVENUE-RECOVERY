import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ArrowRight, Megaphone, SearchX, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { CustomerDatabasesPlaceholder } from "@/components/contacts/customer-databases-placeholder";
import { Pagination } from "@/components/contacts/pagination";
import { BucketCounts } from "@/components/segments/segment-counts";
import { EditSegment, MemberFilters, MemberList } from "@/components/segments/segment-detail";
import { StaleNote } from "@/components/segments/segment-workspace";
import { IS_LIVE_MODE } from "@/lib/config";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { getSegmentDetail, MEMBER_PAGE_SIZE } from "@/lib/data/segments";
import { BUCKETS, type Bucket } from "@/lib/segmentation/engine";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = { title: "Segment" };

type Props = PageProps<"/customer-databases/segments/[segmentId]">;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function SegmentPage({ params, searchParams }: Props) {
  if (!IS_LIVE_MODE) return <CustomerDatabasesPlaceholder />;
  return (
    <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
      <Segment params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Segment({ params, searchParams }: Props) {
  const staff = await requireStaff();
  const { segmentId } = await params;
  const sp = await searchParams;
  const search = one(sp.q).slice(0, 100);
  const bucket = (BUCKETS as readonly string[]).includes(one(sp.bucket)) ? (one(sp.bucket) as Bucket) : null;
  const excluded = one(sp.excluded) === "1";
  const page = Math.max(1, Math.min(1000, Number.parseInt(one(sp.page), 10) || 1));
  const detail = await getSegmentDetail(segmentId, { search, bucket, excluded, page });
  if (detail === "not_ready" || !detail) {
    return (
      <Card>
        <EmptyState icon={<SearchX className="size-6" />} title="Segment not found"
          description={detail === "not_ready" ? "Segments need the Phase 6 database update, which hasn't been applied yet." : "It may have been archived, or you don't have access to it."}
          action={<ButtonLink href="/customer-databases/segments" variant="secondary">Back to segments</ButtonLink>} />
      </Card>
    );
  }
  const s = detail.segment;
  const canEdit = canEditClients(staff.role);
  const hrefFor = (p: number) => {
    const q = new URLSearchParams();
    if (search) q.set("q", search);
    if (bucket) q.set("bucket", bucket);
    if (excluded) q.set("excluded", "1");
    q.set("page", String(p));
    return `/customer-databases/segments/${s.id}?${q.toString()}`;
  };

  return (
    <>
      <PageHeader
        title={s.name}
        description={s.description ?? s.ruleText}
        breadcrumbs={[
          { label: "Customer Databases", href: `/customer-databases?client=${s.clientId}` },
          { label: "Segments", href: `/customer-databases/segments?client=${s.clientId}` },
          { label: s.name },
        ]}
      />
      <div className="space-y-6 lg:space-y-8">
        <Card>
          <CardHeader title={s.clientName} description="Live counts for this segment's current members" icon={<Users className="size-[18px]" />}
            action={s.opportunity ? <Badge tone="violet">{s.opportunity.label}</Badge> : undefined} />
          <CardBody className="space-y-4">
            <p className="text-sm text-navy"><strong>Rule:</strong> {s.ruleText}</p>
            <BucketCounts counts={s.counts} />
            <p className="text-sm text-muted">
              Most recent purchase: <strong className="text-navy">{s.latestPurchase ? formatDate(s.latestPurchase) : "not recorded"}</strong>
              {s.counts.unknownDate ? ` · ${s.counts.unknownDate} without a purchase date` : ""}
            </p>
            <StaleNote s={s} canEdit={canEdit} />
            {canEdit && <EditSegment segmentId={s.id} name={s.name} description={s.description} rule={s.rule} values={detail.values} basis={s.basis} />}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Campaigns for this segment" description="Each campaign stays linked to this segment and only ever targets its members" icon={<Megaphone className="size-[18px]" />} />
          <CardBody className="space-y-3">
            {s.campaigns.length === 0 ? (
              <p className="text-sm text-muted">No campaign targets this segment yet.</p>
            ) : (
              <ul className="space-y-2">
                {s.campaigns.map((c) => (
                  <li key={c.id}>
                    <Link href={`/campaign-studio?draft=${c.id}`} className="inline-flex min-h-10 items-center gap-2 font-semibold text-brand hover:underline">
                      {c.name} {c.hasBrevoDraft && <Badge tone="teal">Brevo draft</Badge>} <ArrowRight className="size-4" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <ButtonLink href={`/customer-databases?client=${s.clientId}&segments=${s.id}#segment-campaigns`} variant="secondary" icon={<Megaphone className="size-4" aria-hidden />}>
                Create a campaign for this segment
              </ButtonLink>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={excluded ? "Excluded records" : "Members"} description="Eligibility is shown as it is now; it is never changed by segmentation" icon={<Users className="size-[18px]" />} />
          <MemberFilters search={search} bucket={bucket} excluded={excluded} excludedCount={s.counts.excluded} />
          <MemberList segmentId={s.id} members={detail.members} canEdit={canEdit} excluded={excluded} />
          {detail.total > MEMBER_PAGE_SIZE && <Pagination page={page} pageSize={MEMBER_PAGE_SIZE} total={detail.total} hrefFor={hrefFor} />}
        </Card>
      </div>
    </>
  );
}
