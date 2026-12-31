import { headers } from "next/headers";
import Link from "next/link";

import { CallButton } from "@/components/CallButton";
import { DraftEmailButton } from "@/components/DraftEmailButton";
import { LeadQueueTable, type LeadTableRow } from "@/components/LeadQueueTable";
import { RunHunterWorkflowButton } from "@/components/RunHunterWorkflowButton";
import { callStatusBadgeClass, resolveCallStatus } from "@/lib/call-status";
import { emailOutreachBadgeClass, resolveEmailOutreach } from "@/lib/email-outreach";
import { contactRoleLabel, resolveLeadProfile } from "@/lib/lead-profile";
import { leadHref, queueHref, queueView, statusLabel, tableStatusFilter } from "@/lib/lead-queue";
import { auditHintFromLead, hunterPitchFromLead, leadChannel } from "@/lib/lead-ux";
import { createClient } from "@/lib/supabase/server";
import type { OutboundActivity, OutboundLead } from "@/lib/types";
import { isLeadStatus, LEAD_STATUSES } from "@/lib/types";
import { isMobileDevice } from "@/lib/phone";

interface PageProps {
  searchParams: Promise<{ view?: string; status?: string; source?: string; q?: string; limit?: string }>;
}

function sanitizeIlike(q: string): string {
  return q.replace(/[%_,()"\\*]/g, " ").trim().slice(0, 80);
}

export default async function QueuePage({ searchParams }: PageProps) {
  const sp = await searchParams;
  const view = queueView(sp.view);
  const tableStatus = tableStatusFilter(sp.status);
  const callStatus = sp.status && isLeadStatus(sp.status) ? sp.status : "new";
  const source = sp.source?.trim() || "";
  const qRaw = sp.q?.trim() || "";
  const q = sanitizeIlike(qRaw);
  const defaultLimit = view === "call" ? 25 : 500;
  const limitNum = Math.min(2000, Math.max(1, parseInt(sp.limit ?? String(defaultLimit), 10) || defaultLimit));

  const supabase = await createClient();

  let query = supabase.from("outbound_leads").select("*").order("created_at", { ascending: false }).limit(limitNum);

  if (view === "call") query = query.eq("status", callStatus);
  else if (tableStatus !== "all") query = query.eq("status", tableStatus);

  if (source) {
    query = query.ilike("source", `%${source}%`);
  }

  if (q) {
    query = query.or(`name.ilike.%${q}%,phone.ilike.%${q}%,company.ilike.%${q}%,email.ilike.%${q}%`);
  }

  const { data: leads, error } = await query;

  if (error) {
    return <p className="text-red-600">Could not load leads: {error.message}</p>;
  }

  const rows = (leads ?? []) as OutboundLead[];
  const mobile = isMobileDevice((await headers()).get("user-agent"));
  const leadIds = rows.map((lead) => lead.id);
  const { data: activityRows } = leadIds.length
    ? await supabase.from("outbound_activities").select("lead_id, type, note").in("lead_id", leadIds)
    : { data: [] };
  const activitiesByLead = new Map<string, Pick<OutboundActivity, "type" | "note">[]>();
  for (const activity of (activityRows ?? []) as Pick<OutboundActivity, "lead_id" | "type" | "note">[]) {
    const list = activitiesByLead.get(activity.lead_id) ?? [];
    list.push(activity);
    activitiesByLead.set(activity.lead_id, list);
  }

  const { data: all } = await supabase.from("outbound_leads").select("status").limit(2000);
  const counts = new Map<string, number>();
  for (const r of (all ?? []) as { status: string }[]) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);

  const tableRows: LeadTableRow[] = rows.map((lead) => {
    const activities = activitiesByLead.get(lead.id) ?? [];
    return {
      lead,
      email: resolveEmailOutreach(lead, activities),
      call: resolveCallStatus(lead, activities),
    };
  });

  const tabClass = (active: boolean) =>
    `flex min-h-[44px] items-center rounded-full px-4 text-sm font-semibold ${
      active ? "bg-slate-900 text-white" : "bg-white text-slate-800 ring-1 ring-slate-300"
    }`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Outbound queue</h1>
        <p className="text-sm text-slate-600">
          {view === "call"
            ? "Open a lead to audit it, call, and log the outcome."
            : "Every lead is in this table. Status, email status, and call status stay visible."}
        </p>
      </div>

      <nav aria-label="Queue views" className="flex flex-wrap gap-2">
        <Link href={queueHref("all", "table")} aria-current={view === "table" ? "page" : undefined} className={tabClass(view === "table")}>
          Table ({total})
        </Link>
        <Link
          href={queueHref("new", "call")}
          aria-current={view === "call" ? "page" : undefined}
          className={tabClass(view === "call")}
        >
          Calls
        </Link>
      </nav>

      <RunHunterWorkflowButton />

      {view === "call" ? (
        <nav aria-label="Lead status" className="flex flex-wrap gap-2">
          {LEAD_STATUSES.filter((s) => s === "new" || s === callStatus || counts.get(s)).map((s) => (
            <Link key={s} href={queueHref(s, "call")} aria-current={s === callStatus ? "page" : undefined} className={tabClass(s === callStatus)}>
              {statusLabel(s)} ({counts.get(s) ?? 0})
            </Link>
          ))}
        </nav>
      ) : (
        <nav aria-label="Lead status" className="flex flex-wrap gap-2">
          <Link href={queueHref("all", "table")} aria-current={tableStatus === "all" ? "page" : undefined} className={tabClass(tableStatus === "all")}>
            All ({total})
          </Link>
          {LEAD_STATUSES.filter((s) => s === "new" || s === tableStatus || counts.get(s)).map((s) => (
            <Link
              key={s}
              href={queueHref(s, "table")}
              aria-current={s === tableStatus ? "page" : undefined}
              className={tabClass(s === tableStatus)}
            >
              {statusLabel(s)} ({counts.get(s) ?? 0})
            </Link>
          ))}
        </nav>
      )}

      <details open={Boolean(source || qRaw || sp.limit)} className="rounded-xl border border-slate-200 bg-white px-4">
        <summary className="cursor-pointer py-3 text-sm font-medium text-slate-700">Search and filters</summary>
        <form className="grid gap-3 pb-4 sm:grid-cols-2" method="get">
          {view === "call" ? <input type="hidden" name="view" value="call" /> : null}
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-700">Status</span>
            <select
              name="status"
              defaultValue={view === "call" ? callStatus : tableStatus}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base"
            >
              {view === "table" ? <option value="all">All</option> : null}
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-700">Limit</span>
            <select name="limit" defaultValue={String(limitNum)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base">
              {(view === "call" ? [10, 25, 50, 100] : [50, 100, 250, 500, 2000]).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm sm:col-span-2">
            <span className="mb-1 block font-medium text-slate-700">Source contains</span>
            <input
              name="source"
              defaultValue={source}
              placeholder="e.g. hunter_weak_presence"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base"
            />
          </label>
          <label className="text-sm sm:col-span-2">
            <span className="mb-1 block font-medium text-slate-700">Search name / phone / company / email</span>
            <input name="q" defaultValue={qRaw} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base" />
          </label>
          <div className="sm:col-span-2">
            <button type="submit" className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white">
              Apply filters
            </button>
          </div>
        </form>
      </details>

      {view === "table" ? (
        <LeadQueueTable rows={tableRows} fromStatus={tableStatus} />
      ) : (
        <ul className="space-y-3">
          {rows.length === 0 ? (
            <li className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-600">
              {callStatus === "new" && !source && !q ? "No new leads. Run Hunter to find more." : "No leads match these filters."}
            </li>
          ) : (
            rows.map((lead) => {
              const channel = leadChannel(lead);
              const audit = auditHintFromLead(lead);
              const hunterPitch = hunterPitchFromLead(lead);
              const outreach = resolveEmailOutreach(lead, activitiesByLead.get(lead.id) ?? []);
              const call = resolveCallStatus(lead, activitiesByLead.get(lead.id) ?? []);
              const isNewProspect = lead.status === "new";

              return (
                <li
                  key={lead.id}
                  className={`rounded-xl border bg-white p-4 shadow-sm ${
                    channel === "email" ? "border-l-4 border-l-violet-500 border-slate-200" : "border-l-4 border-l-emerald-500 border-slate-200"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-48 break-words">
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                            channel === "email" ? "bg-violet-100 text-violet-900" : "bg-emerald-100 text-emerald-900"
                          }`}
                        >
                          {channel === "email" ? "Email" : "Call"}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            audit.done ? "bg-teal-50 text-teal-800" : "bg-amber-50 text-amber-900"
                          }`}
                        >
                          {audit.label}
                        </span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${emailOutreachBadgeClass(outreach.state)}`}>
                          {outreach.label}
                        </span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${callStatusBadgeClass(call.state)}`}>
                          {call.label}
                        </span>
                      </div>
                      <Link href={leadHref(lead.id, callStatus, "call")} className="text-lg font-semibold text-indigo-700">
                        {lead.name}
                      </Link>
                      {contactRoleLabel(resolveLeadProfile(lead)?.contact_role) ? (
                        <p className="text-sm font-medium text-slate-700">{contactRoleLabel(resolveLeadProfile(lead)?.contact_role)}</p>
                      ) : null}
                      {lead.company && lead.company !== lead.name ? <p className="text-sm text-slate-600">{lead.company}</p> : null}
                      <p className="text-xs text-slate-500">
                        {statusLabel(lead.status)}
                        {lead.source ? ` · ${lead.source}` : ""}
                      </p>
                      {hunterPitch ? <p className="mt-1 text-xs font-medium text-indigo-800">{hunterPitch}</p> : null}
                      {channel === "call" ? (
                        <p className="mt-2 font-mono text-sm text-slate-800">{lead.phone}</p>
                      ) : (
                        <p className="mt-2 text-sm font-medium text-violet-900">{lead.email || "(no email)"}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col gap-2">
                      {channel === "call" ? (
                        <CallButton phone={lead.phone} phoneNormalized={lead.phone_normalized} initialMobile={mobile} compact />
                      ) : null}
                      {isNewProspect || Boolean(lead.email) ? (
                        <DraftEmailButton
                          leadId={lead.id}
                          email={lead.email}
                          alreadyEmailed={outreach.state === "emailed"}
                          compact
                          queue={callStatus}
                          view="call"
                        />
                      ) : null}
                      <Link
                        href={leadHref(lead.id, callStatus, "call")}
                        className="flex min-h-[44px] items-center justify-center rounded-xl border border-slate-300 px-3 py-2 text-center text-sm font-semibold text-slate-700"
                      >
                        Open lead
                      </Link>
                    </div>
                  </div>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}
