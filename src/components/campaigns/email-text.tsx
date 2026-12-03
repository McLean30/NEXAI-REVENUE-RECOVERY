import { Fragment, type ReactNode } from "react";
import { BREVO_FIRSTNAME_TOKEN } from "@/lib/campaigns/personalisation";
import { cn } from "@/lib/utils";

/**
 * Displays email text readably: blank lines become paragraphs with spacing,
 * single line breaks are kept. DISPLAY ONLY: the stored text is never changed.
 *
 * In "stored" mode, Brevo's first-name placeholder is shown exactly as saved,
 * as a small code chip that can only break after the "|" (instead of
 * mid-word), so the real syntax stays visible and unaltered.
 */
export function EmailText({ text, mode = "stored", className, testId }: {
  text: string; mode?: "stored" | "preview"; className?: string; testId?: string;
}) {
  const paragraphs = text.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/);
  return (
    <div className={cn("space-y-3 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]", className)} data-testid={testId}>
      {paragraphs.map((p, i) => (
        <p key={i}>
          {p.split("\n").map((line, j) => (
            <Fragment key={j}>
              {j > 0 && <br />}
              {mode === "stored" ? withTokenChips(line) : line}
            </Fragment>
          ))}
        </p>
      ))}
    </div>
  );
}

function withTokenChips(line: string): ReactNode {
  const parts = line.split(BREVO_FIRSTNAME_TOKEN);
  if (parts.length === 1) return line;
  const [head, tail] = BREVO_FIRSTNAME_TOKEN.split("|");
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 && (
        <code className="rounded bg-ice px-1 py-0.5 font-mono text-[0.8em] text-navy" title="Brevo first-name placeholder (filled in by Brevo when sent)">
          <span className="whitespace-nowrap">{head}|</span><wbr /><span className="whitespace-nowrap">{tail}</span>
        </code>
      )}
    </Fragment>
  ));
}
