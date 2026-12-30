import { issueCountLabel, readAuditView } from "@/lib/audit-report";
import { hasOnlyGenericTypes } from "@/lib/lead-location";
import { resolveLeadProfile } from "@/lib/lead-profile";
import type { OutboundLead } from "@/lib/types";
import { isEmailOnlyLead } from "@/lib/phone";
import { lvsSnapshotFromNotes } from "@/lib/run-audit";

export type LeadChannel = "call" | "email";

export function leadChannel(lead: Pick<OutboundLead, "phone_normalized">): LeadChannel {
  return isEmailOnlyLead(lead.phone_normalized) ? "email" : "call";
}

export type AuditStatus = {
  done: boolean;
  /** True for results from the retired LVS service. */
  legacy: boolean;
  reportUrl: string | null;
  label: string;
};

export function resolveAuditStatus(lead: Pick<OutboundLead, "notes" | "profile">): AuditStatus {
  const profile = resolveLeadProfile(lead);
  const view = readAuditView(profile?.crm_audit);
  if (view) {
    return { done: true, legacy: false, reportUrl: null, label: `Audited: ${issueCountLabel(view.issues.length).toLowerCase()}` };
  }
  const snap = profile?.lvs ?? lvsSnapshotFromNotes(lead.notes);
  if (snap?.grade) {
    const score = typeof snap.score === "number" ? `/${snap.score}` : "";
    return { done: true, legacy: true, reportUrl: snap.reportUrl || null, label: `Old LVS ${snap.grade}${score}` };
  }
  return { done: false, legacy: false, reportUrl: null, label: "Not audited" };
}

export const auditHintFromLead = resolveAuditStatus;

/** One-line Hunter pitch for queue cards (category / packages). */
export function hunterPitchFromLead(
  lead: Pick<OutboundLead, "notes" | "profile" | "source">,
): string | null {
  if (!lead.source?.includes("hunter")) return null;
  const profile = resolveLeadProfile(lead);
  if (!profile) return null;

  if (typeof profile.weakness_score === "number") {
    const reasons = profile.weakness_signals?.map((s) => s.evidence).filter(Boolean) ?? profile.hunter_fit?.reasons ?? [];
    return reasons.length
      ? `Weakness ${profile.weakness_score}/100 · ${reasons.slice(0, 3).join(" · ")}`
      : `Weakness ${profile.weakness_score}/100`;
  }

  const fit = profile.hunter_fit;
  if (fit && Array.isArray(fit.reasons) && fit.reasons.length) {
    return `Fit ${fit.score}/100 · ${fit.reasons.join(" · ")}`;
  }

  const parts: string[] = [];
  if (profile.estimated_grade) parts.push(`Est ${profile.estimated_grade}`);

  const organic = profile.organic;
  if (organic && !organic.skipped) {
    if (organic.category_hit === false) parts.push("category miss");
    else if (organic.category_hit) parts.push(`category #${organic.category_rank ?? "?"}`);
    if (organic.branded_hit === false) parts.push("branded miss");
  }

  // Older leads stored a false category fix; hide it when the types are specific.
  const pk = (profile.service_packages ?? []).filter(
    (id) => id !== "gbp_category_fix" || hasOnlyGenericTypes(profile.types),
  );
  if (pk.length) parts.push(pk.slice(0, 2).join(", "));

  return parts.length ? parts.join(" · ") : null;
}
