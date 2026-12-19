import { analyseSms } from "@/lib/sms/segments";
import { cn } from "@/lib/utils";

/** A phone-shaped preview of one personalised SMS, with the length estimate underneath. */
export function SmsPhonePreview({ text, sender, className }: { text: string; sender: string; className?: string }) {
  const info = analyseSms(text);
  return (
    <figure className={cn("mx-auto w-full max-w-[19rem]", className)} aria-label="Phone preview">
      <div className="rounded-[2.2rem] border-[6px] border-navy/90 bg-navy/90 p-1 shadow-lg">
        <div className="overflow-hidden rounded-[1.7rem] bg-canvas">
          <div className="flex items-center justify-center border-b border-line bg-white px-4 py-2.5">
            <span className="truncate text-xs font-semibold text-navy">{sender || "Sender"}</span>
          </div>
          <div className="min-h-[13rem] space-y-2 px-3 py-4">
            {text.trim() ? (
              <p className="max-w-[88%] rounded-2xl rounded-bl-md bg-white px-3 py-2 text-[13px] leading-snug break-words whitespace-pre-wrap text-navy shadow-sm">{text}</p>
            ) : (
              <p className="pt-10 text-center text-xs text-muted">Your message will appear here.</p>
            )}
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-center text-xs text-muted" aria-live="polite">
        {info.characters} characters · {info.encoding} · {info.segments} {info.segments === 1 ? "part" : "parts"}
        {info.segments > 0 && <> · {info.remainingInSegment} left in this part</>}
      </figcaption>
    </figure>
  );
}
