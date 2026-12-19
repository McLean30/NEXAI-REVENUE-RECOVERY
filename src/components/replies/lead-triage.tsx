"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Mail, MessageSquare, Siren, UserRoundCheck } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { updateLeadTriageAction } from "@/lib/actions/lead-triage";
import {
  CLASSIFICATIONS, CLASSIFICATION_LABELS, HANDOVER, HANDOVER_LABELS, PRIORITIES, PRIORITY_LABELS, QUALIFICATION, QUALIFICATION_LABELS,
  STAGES, STAGE_LABELS, type LeadTriage, type Priority,
} from "@/lib/replies/triage";
import { formatDateTime } from "@/lib/format";

export const PRIORITY_TONES: Record<Priority, Tone> = { urgent: "rose", high: "amber", normal: "slate", low: "slate" };

export function ChannelBadge({ channel }: { channel: "email" | "sms" }) {
  return (
    <Badge tone={channel === "sms" ? "violet" : "sky"} dot={false}>
      <span className="inline-flex items-center gap-1">{channel === "sms" ? <MessageSquare className="size-3" aria-hidden /> : <Mail className="size-3" aria-hidden />}{channel === "sms" ? "SMS" : "Email"}</span>
    </Badge>
  );
}

/** Banner for a possible safety emergency: always shown above everything else. */
export function SafetyBanner() {
  return (
    <div role="alert" className="flex gap-3 rounded-xl border-2 border-[#f6cbc7] bg-[#fdeeee] p-4 text-[#7f1d16]" data-testid="flag-safety">
      <Siren className="mt-0.5 size-5 shrink-0" aria-hidden />
      <p className="text-sm"><strong>Possible safety emergency — urgent human attention.</strong> Contact the customer and the client now. If anyone is in immediate danger, advise them to call 999 or, for gas, the National Gas Emergency line on 0800 111 999. This lead is excluded from all sales automation.</p>
    </div>
  );
}

export function LeadTriagePanel({ replyId, triage: t, canEdit, currentUserId }: { replyId: string; triage: LeadTriage; canEdit: boolean; currentUserId?: string | null }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  async function save(patch: Record<string, unknown>, success: string) {
    setBusy(true);
    const r = await updateLeadTriageAction(replyId, patch);
    setBusy(false);
    if (!r.ok) {
      toast({ tone: "error", title: "Not saved", description: r.message });
      if (r.code === "unauthenticated") router.push("/sign-in?reason=expired");
      return;
    }
    toast({ tone: "success", title: success });
    router.refresh();
  }

  const assigned = t.assignedTo === null ? "Unassigned" : t.assignedTo === currentUserId ? "You" : "Another team member";
  return (
    <Card data-testid="lead-triage">
      <CardHeader
        title="Lead triage"
        description="Classification, priority and handover. Changing these never contacts anyone."
        icon={<UserRoundCheck className="size-[18px]" />}
        action={<span className="flex flex-wrap gap-1.5"><ChannelBadge channel={t.channel} /><Badge tone={PRIORITY_TONES[t.priority]}>{PRIORITY_LABELS[t.priority]}</Badge></span>}
      />
      <CardBody className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>{t.readAt ? `Read ${formatDateTime(t.readAt)}` : "Unread"}</span>
          <span aria-hidden>·</span>
          <span>Assigned: {assigned}</span>
          <span aria-hidden>·</span>
          <span>{t.automationAllowed ? "Automation allowed" : "Excluded from automation"}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => save({ read: !t.readAt }, t.readAt ? "Marked unread" : "Marked read")}>{t.readAt ? "Mark unread" : "Mark read"}</Button>
          {canEdit && (t.assignedTo === currentUserId
            ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ assign: "none" }, "Unassigned")}>Unassign</Button>
            : <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ assign: "me" }, "Assigned to you")}>Assign to me</Button>)}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${id}-c`} label="Classification" hint="Opt-out suppresses this channel straight away. Safety emergencies can't be un-flagged.">
            <Select id={`${id}-c`} value={t.classification ?? ""} disabled={!canEdit || busy} onChange={(e) => save({ classification: e.target.value || null }, "Classification saved")}>
              <option value="">Not classified yet</option>
              {CLASSIFICATIONS.map((c) => <option key={c} value={c}>{CLASSIFICATION_LABELS[c]}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-p`} label="Priority">
            <Select id={`${id}-p`} value={t.priority} disabled={!canEdit || busy || t.safetyEmergency} onChange={(e) => save({ priority: e.target.value }, "Priority saved")}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-q`} label="Qualification">
            <Select id={`${id}-q`} value={t.qualification} disabled={!canEdit || busy} onChange={(e) => save({ qualification: e.target.value }, "Qualification saved")}>
              {QUALIFICATION.map((q) => <option key={q} value={q}>{QUALIFICATION_LABELS[q]}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-s`} label="Conversation stage">
            <Select id={`${id}-s`} value={t.stage} disabled={!canEdit || busy} onChange={(e) => save({ stage: e.target.value }, "Stage saved")}>
              {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-h`} label="Client handover">
            <Select id={`${id}-h`} value={t.handover} disabled={!canEdit || busy} onChange={(e) => save({ handover: e.target.value }, "Handover saved")}>
              {HANDOVER.map((h) => <option key={h} value={h}>{HANDOVER_LABELS[h]}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-f`} label="Follow-up due" hint={t.followUpRequired ? "A person must follow this up." : undefined}>
            <div className="flex gap-2">
              <Input id={`${id}-f`} type="date" value={t.followUpDue ?? ""} disabled={!canEdit || busy} onChange={(e) => save({ followUpDue: e.target.value || null, followUpRequired: Boolean(e.target.value) || t.followUpRequired }, "Follow-up saved")} />
              <label className="flex shrink-0 items-center gap-1.5 text-xs"><input type="checkbox" checked={t.followUpRequired} disabled={!canEdit || busy || t.safetyEmergency} onChange={(e) => save({ followUpRequired: e.target.checked }, "Follow-up saved")} /> Required</label>
            </div>
          </Field>
        </div>
        <p className="text-xs text-muted">Replying to the customer from here isn&apos;t available yet: contact them personally. Internal notes are under Manual lead management.</p>
      </CardBody>
    </Card>
  );
}
