"use client";

import { useId, useMemo, useState } from "react";
import { AlertTriangle, XCircle } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Textarea } from "@/components/ui/form-controls";
import { checkSmsBody, personalise } from "@/lib/sms/compose";
import { SmsPhonePreview } from "./sms-phone-preview";

/** Demo-mode composer: checks and preview only. Nothing is saved or sent. */
export function SmsPlayground({ clientName }: { clientName: string }) {
  const id = useId();
  const [body, setBody] = useState(`Hi {first_name}, it's ${clientName}. Your annual service is due soon. Reply YES to book or STOP to opt out.`);
  const check = useMemo(() => checkSmsBody(body, clientName), [body, clientName]);
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card className="min-w-0">
        <CardHeader title="Try the SMS composer" description="Demo mode: nothing is saved and nothing can be sent." />
        <CardBody className="space-y-3">
          <Field id={`${id}-b`} label="SMS text" required>
            <Textarea id={`${id}-b`} value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={1000} />
          </Field>
          <p className="text-xs text-muted">Longest likely message: {check.estimate.units} units · {check.estimate.segments} part(s) · {check.estimate.encoding}</p>
          <ul className="space-y-1.5 text-sm">
            {check.problems.map((p) => (
              <li key={p.code} className={`flex gap-2 ${p.severity === "block" ? "text-[#912018]" : "text-amber-800"}`}>
                {p.severity === "block" ? <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />}{p.message}
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>
      <SmsPhonePreview text={personalise(body, { first_name: "Alex", business_name: clientName })} sender={clientName} />
    </div>
  );
}
