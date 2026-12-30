import type { SupabaseClient } from "@supabase/supabase-js";

import { isLeadStatus, type LeadStatus } from "@/lib/types";

type Row = { id: string; name: string; status: string; created_at: string };

export type NextLead = { id: string; name: string; remaining: number };

export function statusLabel(s: string): string {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const ACTIVITY_LABELS: Record<string, string> = {
  call_attempt: "Call",
  note: "Note",
  status_change: "Outcome",
  pre_call_report: "Audit",
  audit_purchased: "Audit purchased",
  call_booked: "Call booked",
  retainer_signed: "Retainer signed",
  email_draft_opened: "Draft opened",
  email_sent: "Emailed",
};

export function activityLabel(t: string): string {
  return ACTIVITY_LABELS[t] ?? statusLabel(t);
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleString("en-US", { timeZone: "America/Denver", dateStyle: "medium", timeStyle: "short" })} MT`;
}

export type QueueView = "table" | "call";

export function queueView(raw: string | null | undefined): QueueView {
  return raw === "call" ? "call" : "table";
}

export function queueStatus(raw: string | null | undefined): LeadStatus {
  return raw && isLeadStatus(raw) ? raw : "new";
}

/** Table shows every lead unless a status filter is set. Call view still defaults to new. */
export function tableStatusFilter(raw: string | null | undefined): LeadStatus | "all" {
  return raw && isLeadStatus(raw) ? raw : "all";
}

export function queueHref(status: string, view: QueueView = "table"): string {
  const params = new URLSearchParams();
  if (view === "call") {
    params.set("view", "call");
    if (status && status !== "new" && isLeadStatus(status)) params.set("status", status);
  } else if (status && status !== "all" && isLeadStatus(status)) {
    params.set("status", status);
  }
  const q = params.toString();
  return q ? `/queue?${q}` : "/queue";
}

export function leadHref(id: string, status: string, view: QueueView = "table"): string {
  const params = new URLSearchParams();
  if (view === "call") params.set("view", "call");
  if (status && status !== "new" && status !== "all" && isLeadStatus(status)) params.set("from", status);
  const q = params.toString();
  return q ? `/leads/${id}?${q}` : `/leads/${id}`;
}

/** Next lead after `current` in queue order (newest first), wrapping to the top. */
export function pickNextLead(rows: Row[], current: Pick<Row, "id" | "created_at">): NextLead | null {
  const others = rows.filter((r) => r.id !== current.id);
  if (!others.length) return null;
  const at = Date.parse(current.created_at);
  const next = others.find((r) => Date.parse(r.created_at) < at) ?? others[0]!;
  return { id: next.id, name: next.name, remaining: others.length };
}

export async function findNextLead(
  supabase: SupabaseClient,
  current: Pick<Row, "id" | "created_at">,
  status: string,
): Promise<NextLead | null> {
  const { data } = await supabase
    .from("outbound_leads")
    .select("id, name, status, created_at")
    .eq("status", status)
    .order("created_at", { ascending: false })
    .limit(500);
  return pickNextLead((data ?? []) as Row[], current);
}
