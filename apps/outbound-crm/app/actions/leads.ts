"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { activityLabel, findNextLead, leadHref, queueHref, queueStatus, statusLabel } from "@/lib/lead-queue";
import { createClient } from "@/lib/supabase/server";
import type { LadderEventType, LeadStatus } from "@/lib/types";
import { isLadderEventType, isLeadStatus } from "@/lib/types";

export type LeadActionResult = { ok: true; message: string; nextHref?: string } | { ok: false; error: string; noteSaved?: boolean };

const LADDER_STATUS: Partial<Record<LadderEventType, LeadStatus>> = {
  call_booked: "meeting_booked",
  retainer_signed: "closed_won",
};

export type LeadActionInput = {
  leadId: string;
  note?: string;
  /** Record a call attempt. */
  call?: boolean;
  status?: string;
  ladder?: string;
  /** After saving, return the link to the next lead in this queue. */
  advanceFrom?: string;
};

const fail = (error: string): LeadActionResult => ({ ok: false, error });

/** Saves a note, call, outcome, or milestone. Returns readable errors so typed notes survive. */
export async function recordLeadAction(input: LeadActionInput): Promise<LeadActionResult> {
  const leadId = typeof input?.leadId === "string" ? input.leadId : "";
  const note = typeof input?.note === "string" ? input.note.trim().slice(0, 5000) : "";
  const ladder = input?.ladder && isLadderEventType(input.ladder) ? input.ladder : null;
  let status: LeadStatus | null = input?.status && isLeadStatus(input.status) ? input.status : null;
  if ((input?.ladder && !ladder) || (input?.status && !status)) return fail("That outcome isn't recognized. Reload the page.");
  if (!leadId || (!note && !input.call && !status && !ladder)) return fail("Type a note first.");

  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) return fail("Your session expired. Sign in again in another tab, then retry here.");

  const { data: lead, error: fetchErr } = await supabase
    .from("outbound_leads")
    .select("id, status, created_at")
    .eq("id", leadId)
    .maybeSingle();
  if (fetchErr) return fail("Couldn't load this lead. Try again.");
  if (!lead) return fail("This lead no longer exists.");

  const log = async (type: string, text: string | null, meta: Record<string, unknown> = {}) => {
    const { error } = await supabase
      .from("outbound_activities")
      .insert({ lead_id: leadId, type, note: text, meta, created_by: user.id });
    if (error) console.error("[leads] activity insert failed", error.code);
    return !error;
  };
  const refresh = () => {
    revalidatePath(`/leads/${leadId}`);
    revalidatePath("/queue");
  };

  const from = lead.status as LeadStatus;
  if (ladder) status = LADDER_STATUS[ladder] ?? null;
  // A voicemail on an untouched lead takes it out of the new queue.
  if (input.call && !status && from === "new" && note === "Left voicemail") status = "no_answer";

  const saved: string[] = [];
  if (input.call || note) {
    if (!(await log(input.call ? "call_attempt" : "note", note || "Call attempt"))) {
      return fail("Couldn't save that. Your note is still here, so try again.");
    }
    saved.push(input.call ? "Call logged" : "Note saved");
  }
  const noteSaved = Boolean(input.call || note);
  const partial = (what: string): LeadActionResult => {
    if (saved.length) refresh();
    return { ok: false, error: `${what}${saved.length ? ` ${saved.join(". ")}.` : ""} Try again.`, noteSaved };
  };

  if (ladder) {
    if (!(await log(ladder, activityLabel(ladder), { ladder: true }))) return partial("Couldn't save that milestone.");
    saved.push(`${activityLabel(ladder)} logged`);
  }

  if (status && status !== from) {
    const { data: updated, error: upErr } = await supabase
      .from("outbound_leads")
      .update({ status, assigned_to: user.id })
      .eq("id", leadId)
      .select("id");
    if (upErr || !updated?.length) {
      if (upErr) console.error("[leads] status update failed", upErr.code);
      return partial("Couldn't change the status.");
    }
    await log("status_change", null, { from, to: status, ...(ladder ? { via: ladder } : {}) });
    saved.push(`Marked ${statusLabel(status).toLowerCase()}`);
  }

  refresh();
  const message = saved.length ? `${saved.join(". ")}.` : "Already set to that status.";

  if (typeof input.advanceFrom === "string") {
    const queue = queueStatus(input.advanceFrom);
    const next = await findNextLead(supabase, lead, queue);
    return { ok: true, message, nextHref: next ? leadHref(next.id, queue) : queueHref(queue) };
  }
  return { ok: true, message };
}

export async function signOutAction() {
  const supabase = await createClient();
  // Keep the rep signed in on their other devices.
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
