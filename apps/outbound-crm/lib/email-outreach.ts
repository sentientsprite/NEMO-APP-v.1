/**
 * Decide whether a lead has already been emailed from stored evidence only.
 * Opening a draft is not a send.
 */
import type { OutboundActivity, OutboundLead } from "@/lib/types";

export type EmailOutreachState = "emailed" | "draft_opened" | "not_emailed";

export type EmailOutreach = {
  state: EmailOutreachState;
  label: string;
  /** Where the emailed mark came from, when state is emailed. */
  evidence: "emailed_at" | "email_sent" | "outreach_note" | null;
};

const EMAILED_NOTE = /(?:^|\n)\s*Emailed\b/i;
const DRAFT_OPENED_NOTE = /(?:^|\n)\s*Draft opened\b/i;

type LeadEmailFields = Pick<OutboundLead, "notes"> & {
  emailed_at?: string | null;
  email_draft_opened_at?: string | null;
};

type ActivityEmailFields = Pick<OutboundActivity, "type" | "note">;

function text(value: string | null | undefined): string {
  return typeof value === "string" ? value : "";
}

/** True when a stored note records that the prospect was emailed. */
export function noteRecordsEmailSent(note: string | null | undefined): boolean {
  return EMAILED_NOTE.test(text(note));
}

export function resolveEmailOutreach(
  lead: LeadEmailFields,
  activities: ActivityEmailFields[] = [],
): EmailOutreach {
  if (text(lead.emailed_at).trim()) {
    return { state: "emailed", label: "Emailed", evidence: "emailed_at" };
  }
  if (activities.some((a) => a.type === "email_sent")) {
    return { state: "emailed", label: "Emailed", evidence: "email_sent" };
  }
  if (noteRecordsEmailSent(lead.notes) || activities.some((a) => noteRecordsEmailSent(a.note))) {
    return { state: "emailed", label: "Emailed", evidence: "outreach_note" };
  }
  if (
    text(lead.email_draft_opened_at).trim() ||
    activities.some((a) => a.type === "email_draft_opened" || DRAFT_OPENED_NOTE.test(text(a.note)))
  ) {
    return { state: "draft_opened", label: "Draft opened", evidence: null };
  }
  return { state: "not_emailed", label: "Not emailed", evidence: null };
}

export function emailOutreachBadgeClass(state: EmailOutreachState): string {
  if (state === "emailed") return "bg-emerald-100 text-emerald-900";
  if (state === "draft_opened") return "bg-amber-100 text-amber-950";
  return "bg-slate-100 text-slate-700";
}
