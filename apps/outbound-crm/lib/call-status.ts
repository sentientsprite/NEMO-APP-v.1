/**
 * Call status for the queue table. Email-only leads have no dialable phone.
 * A stored call attempt or a no-answer outcome counts as called.
 */
import { isEmailOnlyLead } from "@/lib/phone";
import type { OutboundActivity, OutboundLead } from "@/lib/types";

export type CallStatusState = "not_called" | "called" | "no_answer" | "email_only";

export type CallStatus = {
  state: CallStatusState;
  label: string;
};

type LeadCallFields = Pick<OutboundLead, "phone_normalized" | "status" | "notes">;
type ActivityCallFields = Pick<OutboundActivity, "type" | "note">;

const VOICEMAIL_NOTE = /(?:^|\n)\s*Left voicemail\b/i;

function text(value: string | null | undefined): string {
  return typeof value === "string" ? value : "";
}

export function resolveCallStatus(
  lead: LeadCallFields,
  activities: ActivityCallFields[] = [],
): CallStatus {
  if (isEmailOnlyLead(lead.phone_normalized)) {
    return { state: "email_only", label: "Email only" };
  }

  const called = activities.some((a) => a.type === "call_attempt") || lead.status === "no_answer";

  const noAnswer =
    lead.status === "no_answer" ||
    VOICEMAIL_NOTE.test(text(lead.notes)) ||
    activities.some((a) => VOICEMAIL_NOTE.test(text(a.note)));

  if (noAnswer) return { state: "no_answer", label: "No answer" };
  if (called) return { state: "called", label: "Called" };
  return { state: "not_called", label: "Not called" };
}

export function callStatusBadgeClass(state: CallStatusState): string {
  if (state === "called") return "bg-emerald-100 text-emerald-900";
  if (state === "no_answer") return "bg-amber-100 text-amber-950";
  if (state === "email_only") return "bg-violet-100 text-violet-900";
  return "bg-slate-100 text-slate-700";
}
