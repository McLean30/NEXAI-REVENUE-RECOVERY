import { PERIOD_LABELS, type PeriodPreset } from "@/lib/revenue/dates";

/*
 * Filter bar as a plain GET form: works without JavaScript, the URL is
 * shareable, and the server recalculates every total for the chosen filters.
 */
export interface FilterValues {
  clientId: string | null;
  preset: PeriodPreset | "custom";
  from: string;
  to: string;
  channel?: string | null;
  service?: string | null;
}

const control = "block w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:ring-4 focus:ring-brand/15 focus:outline-none";

export function FilterBar({ action, values, clients, services, showChannel = false, showPeriod = true, extra }: {
  action: string;
  values: FilterValues;
  clients: { id: string; name: string }[];
  services?: string[];
  showChannel?: boolean;
  showPeriod?: boolean;
  extra?: React.ReactNode;
}) {
  return (
    <form method="get" action={action} className="mb-6 grid grid-cols-1 gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card sm:grid-cols-2 lg:grid-cols-6" aria-label="Filters">
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted lg:col-span-2">
        Client
        <select name="client" defaultValue={values.clientId ?? ""} className={control}>
          <option value="">All clients you can see</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {showPeriod && (
        <>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
            Period
            <select name="period" defaultValue={values.preset === "custom" ? "" : values.preset} className={control}>
              {values.preset === "custom" && <option value="">Custom dates</option>}
              {Object.entries(PERIOD_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
            From
            <input type="date" name="from" defaultValue={values.preset === "custom" ? values.from : ""} className={control} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
            To
            <input type="date" name="to" defaultValue={values.preset === "custom" ? values.to : ""} className={control} />
          </label>
        </>
      )}
      {showChannel && (
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
          Channel
          <select name="channel" defaultValue={values.channel ?? ""} className={control}>
            <option value="">All channels</option>
            <option value="email">Email</option>
            <option value="sms">Text message</option>
            <option value="both">Email and text</option>
            <option value="phone">Phone</option>
            <option value="other">Other</option>
            <option value="unknown">Not recorded</option>
          </select>
        </label>
      )}
      {services && services.length > 0 && (
        <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
          Service
          <select name="service" defaultValue={values.service ?? ""} className={control}>
            <option value="">All services</option>
            {services.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      )}
      {extra}
      <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-6 lg:justify-end">
        <a href={action} className="rounded-xl px-3 py-2 text-sm font-semibold text-muted hover:bg-ice">Reset</a>
        <button type="submit" className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600">Apply filters</button>
      </div>
      <p className="text-xs text-muted sm:col-span-2 lg:col-span-6">Custom dates take priority over the period. Dates are UK business days (Europe/London).</p>
    </form>
  );
}
