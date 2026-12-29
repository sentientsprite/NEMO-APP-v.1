import {
  CALL_OPENER,
  groupIssues,
  hostOf,
  issueCountLabel,
  NEUTRAL_OPENER,
  safeUrl,
  talkingPoints,
  type AuditItem,
  type AuditPriority,
  type AuditView,
} from "@/lib/audit-report";

const PRIORITY: Record<AuditPriority, { label: string; cls: string }> = {
  high: { label: "High", cls: "bg-rose-100 text-rose-800" },
  medium: { label: "Medium", cls: "bg-amber-100 text-amber-900" },
  low: { label: "Low", cls: "bg-slate-100 text-slate-700" },
};

function Ext({ href, children }: { href: string | null | undefined; children: React.ReactNode }) {
  const url = safeUrl(href);
  if (!url) return <>{children}</>;
  return (
    <a href={url} target="_blank" rel="noreferrer noopener" className="text-indigo-700 underline">
      {children}
    </a>
  );
}

function Priority({ p }: { p: AuditPriority }) {
  const { label, cls } = PRIORITY[p] ?? PRIORITY.low;
  return <span className={`mr-2 rounded px-1.5 py-0.5 text-xs font-semibold uppercase ${cls}`}>{label}</span>;
}

function Evidence({ item }: { item: AuditItem }) {
  return (
    <p className="mt-1 text-xs text-slate-600">
      <span className="font-semibold">Evidence:</span> {item.evidence}
      {safeUrl(item.sourceUrl) ? (
        <>
          {" "}
          <Ext href={item.sourceUrl}>Check it</Ext>
        </>
      ) : null}
    </p>
  );
}

export function CallOpener() {
  return (
    <div className="rounded-lg border border-emerald-300 bg-white px-3 py-2 text-sm">
      <p className="mb-1 text-xs font-bold uppercase tracking-wide text-emerald-800">Start the call with</p>
      <p className="text-base font-semibold text-slate-900">“{CALL_OPENER}”</p>
    </div>
  );
}

function Issue({ item, opener, afterCallOpener }: { item: AuditItem; opener?: boolean; afterCallOpener?: boolean }) {
  return (
    <li className={`break-words rounded-lg border bg-white px-3 py-2 text-sm ${opener ? "border-rose-300 ring-1 ring-rose-200" : "border-slate-200"}`}>
      {opener ? <p className="mb-1 text-xs font-bold uppercase tracking-wide text-rose-700">{afterCallOpener ? "Lead with this issue" : "Open with this"}</p> : null}
      <p className="font-semibold text-slate-900">
        <Priority p={item.priority} />
        {item.title}
      </p>
      {item.detail ? <p className="mt-1 text-slate-700">{item.detail}</p> : null}
      <Evidence item={item} />
    </li>
  );
}

function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
      <summary className="cursor-pointer font-semibold text-slate-800">{title}</summary>
      <div className="mt-2 break-words">{children}</div>
    </details>
  );
}

function PlainList({ items }: { items: AuditItem[] }) {
  return (
    <ul className="space-y-2">
      {items.map((i) => (
        <li key={i.id}>
          <p className="font-medium text-slate-900">{i.title}</p>
          {i.detail ? <p className="text-slate-700">{i.detail}</p> : null}
          <Evidence item={i} />
        </li>
      ))}
    </ul>
  );
}

export function AuditTalkingPoints({ view, canCall = false }: { view: AuditView; canCall?: boolean }) {
  const points = talkingPoints(view);
  return (
    <div className="space-y-2 break-words">
      {view.warnings.map((w) => (
        <p key={w} className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {w}
        </p>
      ))}
      {canCall ? <CallOpener /> : null}
      {!view.openerId ? (
        <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800">
          {canCall
            ? "No issue is solid enough to lead with. Next, ask: “How do most new customers find you?”"
            : NEUTRAL_OPENER}
        </p>
      ) : null}
      {points.length ? (
        <ol className="space-y-2">
          {points.map((i) => (
            <Issue key={i.id} item={i} opener={i.id === view.openerId} afterCallOpener={canCall} />
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export function AuditResults({ view }: { view: AuditView }) {
  const checked = new Date(view.checkedAt);
  return (
    <div className="mt-1 space-y-4 break-words">
      <p className="text-sm text-slate-700">
        <span className="font-semibold text-slate-900">{issueCountLabel(view.issues.length)}</span>
        {" · "}
        <Ext href={view.website}>{view.websiteLabel}</Ext>
        {view.city ? ` · ${view.city}` : ""}
        {Number.isNaN(checked.getTime())
          ? ""
          : ` · Checked ${checked.toLocaleString("en-US", { timeZone: "America/Denver", dateStyle: "medium", timeStyle: "short" })} MT`}
      </p>

      {groupIssues(view.issues).map((g) => (
        <div key={g.id}>
          <h3 className="mb-2 text-sm font-bold text-slate-900">
            {g.label} <span className="font-normal text-slate-500">({g.items.length})</span>
          </h3>
          <ul className="space-y-2">
            {g.items.map((i) => (
              <Issue key={i.id} item={i} />
            ))}
          </ul>
        </div>
      ))}

      {view.services.length ? (
        <div>
          <h3 className="mb-2 text-sm font-bold text-slate-900">Services to offer</h3>
          <ul className="flex flex-wrap gap-2">
            {view.services.map((s) => (
              <li key={s} className="rounded-full bg-indigo-100 px-3 py-1 text-xs font-medium text-indigo-900">
                {s}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="space-y-2">
        {view.unverified.length ? (
          <Fold title={`Couldn't confirm, check before mentioning (${view.unverified.length})`}>
            <PlainList items={view.unverified} />
          </Fold>
        ) : null}
        {view.working.length ? (
          <Fold title={`What's working (${view.working.length})`}>
            <PlainList items={view.working} />
          </Fold>
        ) : null}
        {view.notApplicable.length ? (
          <Fold title={`Doesn't apply (${view.notApplicable.length})`}>
            <PlainList items={view.notApplicable} />
          </Fold>
        ) : null}
        <Fold title="Background details">
          <dl className="space-y-2">
            {view.facts.map((f) => (
              <div key={f.label}>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{f.label}</dt>
                <dd className="text-slate-900">
                  <Ext href={f.url}>{f.value}</Ext>
                </dd>
              </div>
            ))}
          </dl>
          {view.searchResults.length ? (
            <div className="mt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Top results for their name</p>
              <ol className="mt-1 list-decimal pl-5">
                {view.searchResults.map((u, n) => (
                  <li key={`${n}-${u}`}>
                    <Ext href={u}>{hostOf(u)}</Ext>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          {view.reviews.length ? (
            <div className="mt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Review excerpts</p>
              <ul className="mt-1 space-y-2">
                {view.reviews.map((r, n) => (
                  <li key={n} className="text-slate-700">
                    {r.rating != null ? `${r.rating}★ ` : ""}
                    {r.text}
                    {r.author ? ` (${r.author})` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Fold>
      </div>
    </div>
  );
}
