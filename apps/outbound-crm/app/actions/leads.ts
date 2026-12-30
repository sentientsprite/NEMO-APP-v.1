"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { activityLabel, findNextLead, leadHref, queueHref, queueStatus, queueView, statusLabel } from "@/lib/lead-queue";
import { normalizePhone } from "@/lib/phone";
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
  /** Queue tab to return to after the last lead. */
  advanceView?: string;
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
    const view = queueView(input.advanceView);
    const next = await findNextLead(supabase, lead, queue);
    return {
      ok: true,
      message,
      nextHref: next ? leadHref(next.id, queue, view) : queueHref(view === "call" ? queue : "all", view),
    };
  }
  return { ok: true, message };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BULK = 200;

function parseIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim()))].slice(
    0,
    MAX_BULK,
  );
}

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) return { ok: false as const, error: "Your session expired. Sign in again in another tab, then retry here." };
  return { ok: true as const, supabase, user };
}

function refreshLeads(ids: string[]) {
  revalidatePath("/queue");
  for (const id of ids) revalidatePath(`/leads/${id}`);
}

export type LeadEditInput = {
  leadId: string;
  name?: string;
  company?: string;
  phone?: string;
  email?: string;
  source?: string;
  status?: string;
  followUpDue?: string | null;
  notes?: string | null;
};

/** Edit one lead from the table. */
export async function updateLeadDetails(input: LeadEditInput): Promise<LeadActionResult> {
  const auth = await requireUser();
  if (!auth.ok) return fail(auth.error);
  const leadId = typeof input?.leadId === "string" ? input.leadId.trim() : "";
  if (!leadId) return fail("This lead is missing. Reload the page.");

  const patch: Record<string, unknown> = {};
  if (typeof input.name === "string") {
    const name = input.name.trim();
    if (!name) return fail("Name cannot be empty.");
    patch.name = name.slice(0, 200);
  }
  if (typeof input.company === "string") patch.company = input.company.trim().slice(0, 200) || null;
  if (typeof input.email === "string") patch.email = input.email.trim().slice(0, 200) || null;
  if (typeof input.source === "string") patch.source = input.source.trim().slice(0, 120) || null;
  if (typeof input.phone === "string") {
    const phone = input.phone.trim();
    if (!phone) return fail("Phone cannot be empty.");
    patch.phone = phone.slice(0, 40);
    patch.phone_normalized = normalizePhone(phone) || phone;
  }
  if (typeof input.status === "string") {
    if (!isLeadStatus(input.status)) return fail("That status isn't recognized.");
    patch.status = input.status;
  }
  if (input.followUpDue === null || input.followUpDue === "") patch.follow_up_due = null;
  else if (typeof input.followUpDue === "string") {
    if (!DATE_RE.test(input.followUpDue)) return fail("Use a follow-up date like 2026-12-31.");
    patch.follow_up_due = input.followUpDue;
  }
  if (input.notes === null) patch.notes = null;
  else if (typeof input.notes === "string") patch.notes = input.notes.slice(0, 5000) || null;

  if (!Object.keys(patch).length) return fail("Nothing to save.");

  const { data: existing, error: fetchErr } = await auth.supabase.from("outbound_leads").select("id, status").eq("id", leadId).maybeSingle();
  if (fetchErr) return fail("Couldn't load this lead. Try again.");
  if (!existing) return fail("This lead no longer exists.");

  const { data: updated, error: upErr } = await auth.supabase.from("outbound_leads").update(patch).eq("id", leadId).select("id");
  if (upErr || !updated?.length) {
    if (upErr) console.error("[leads] detail update failed", upErr.code);
    return fail("Couldn't save those changes. Try again.");
  }

  if (typeof patch.status === "string" && patch.status !== existing.status) {
    await auth.supabase.from("outbound_activities").insert({
      lead_id: leadId,
      type: "status_change",
      note: null,
      meta: { from: existing.status, to: patch.status, via: "table_edit" },
      created_by: auth.user.id,
    });
  }

  refreshLeads([leadId]);
  return { ok: true, message: "Lead saved." };
}

export type BulkLeadEditInput = {
  ids: string[];
  status?: string;
  followUpDue?: string | null;
  notes?: string;
};

/** Bulk edit status, follow-up date, and notes. Notes are appended so existing notes stay. */
export async function bulkUpdateLeads(input: BulkLeadEditInput): Promise<LeadActionResult> {
  const auth = await requireUser();
  if (!auth.ok) return fail(auth.error);
  const ids = parseIds(input?.ids);
  if (!ids.length) return fail("Select at least one lead.");

  const status = typeof input.status === "string" && input.status ? input.status : "";
  if (status && !isLeadStatus(status)) return fail("That status isn't recognized.");
  const followRaw = input.followUpDue;
  const hasFollow = followRaw === null || followRaw === "" || typeof followRaw === "string";
  if (typeof followRaw === "string" && followRaw && !DATE_RE.test(followRaw)) {
    return fail("Use a follow-up date like 2026-12-31.");
  }
  const note = typeof input.notes === "string" ? input.notes.trim().slice(0, 5000) : "";
  if (!status && !hasFollow && !note) return fail("Choose a status, follow-up date, or note.");

  const { data: rows, error: fetchErr } = await auth.supabase.from("outbound_leads").select("id, status, notes").in("id", ids);
  if (fetchErr) return fail("Couldn't load those leads. Try again.");
  const found = (rows ?? []) as { id: string; status: string; notes: string | null }[];
  if (!found.length) return fail("Those leads no longer exist.");

  for (const row of found) {
    const patch: Record<string, unknown> = {};
    if (status) patch.status = status;
    if (hasFollow) patch.follow_up_due = followRaw ? followRaw : null;
    if (note) {
      const prev = (row.notes ?? "").trim();
      patch.notes = prev ? `${prev}\n${note}` : note;
    }
    const { error: upErr } = await auth.supabase.from("outbound_leads").update(patch).eq("id", row.id);
    if (upErr) {
      console.error("[leads] bulk update failed", upErr.code);
      return fail("Couldn't update every selected lead. Reload and try again.");
    }
    if (status && status !== row.status) {
      await auth.supabase.from("outbound_activities").insert({
        lead_id: row.id,
        type: "status_change",
        note: null,
        meta: { from: row.status, to: status, via: "bulk_edit" },
        created_by: auth.user.id,
      });
    }
    if (note) {
      await auth.supabase.from("outbound_activities").insert({
        lead_id: row.id,
        type: "note",
        note,
        meta: { via: "bulk_edit" },
        created_by: auth.user.id,
      });
    }
  }

  refreshLeads(found.map((r) => r.id));
  return { ok: true, message: `Updated ${found.length} lead${found.length === 1 ? "" : "s"}.` };
}

/** Permanently delete leads after the owner confirms. Activity rows cascade. */
export async function deleteLeads(idsInput: string[], confirmed: boolean): Promise<LeadActionResult> {
  const auth = await requireUser();
  if (!auth.ok) return fail(auth.error);
  if (!confirmed) return fail("Confirm the delete before removing leads.");
  const ids = parseIds(idsInput);
  if (!ids.length) return fail("Select at least one lead.");

  const { data: existing, error: fetchErr } = await auth.supabase.from("outbound_leads").select("id").in("id", ids);
  if (fetchErr) return fail("Couldn't load those leads. Try again.");
  const found = ((existing ?? []) as { id: string }[]).map((r) => r.id);
  if (!found.length) return fail("Those leads no longer exist.");

  const { error: delErr } = await auth.supabase.from("outbound_leads").delete().in("id", found);
  if (delErr) {
    console.error("[leads] delete failed", delErr.code);
    return fail("Couldn't delete those leads. Try again.");
  }

  refreshLeads(found);
  return { ok: true, message: `Deleted ${found.length} lead${found.length === 1 ? "" : "s"}.` };
}

async function loadOwnedLead(leadId: string) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) return { ok: false as const, error: "Your session expired. Sign in again in another tab, then retry here." };
  if (!leadId) return { ok: false as const, error: "This lead is missing. Reload the page." };

  const { data: lead, error: fetchErr } = await supabase
    .from("outbound_leads")
    .select("id, status, emailed_at, email_draft_opened_at, notes")
    .eq("id", leadId)
    .maybeSingle();
  if (fetchErr) {
    const { data: fallback, error: fallbackErr } = await supabase
      .from("outbound_leads")
      .select("id, status, notes")
      .eq("id", leadId)
      .maybeSingle();
    if (fallbackErr) return { ok: false as const, error: "Couldn't load this lead. Try again." };
    if (!fallback) return { ok: false as const, error: "This lead no longer exists." };
    return { ok: true as const, supabase, user, lead: fallback };
  }
  if (!lead) return { ok: false as const, error: "This lead no longer exists." };
  return { ok: true as const, supabase, user, lead };
}

/** Record that a draft was opened. Does not mark the lead emailed or contacted. */
export async function recordEmailDraftOpened(leadId: string): Promise<LeadActionResult> {
  const loaded = await loadOwnedLead(typeof leadId === "string" ? leadId : "");
  if (!loaded.ok) return fail(loaded.error);

  const { data: existing } = await loaded.supabase
    .from("outbound_activities")
    .select("type, note")
    .eq("lead_id", loaded.lead.id);
  const alreadyOpened = (existing ?? []).some(
    (activity) =>
      activity.type === "email_draft_opened" ||
      (typeof activity.note === "string" && /(?:^|\n)\s*Draft opened\b/i.test(activity.note)),
  );
  if (alreadyOpened || ("email_draft_opened_at" in loaded.lead && loaded.lead.email_draft_opened_at)) {
    return { ok: true, message: "Draft opened. Email not sent." };
  }

  const now = new Date().toISOString();
  const { error: logErr } = await loaded.supabase.from("outbound_activities").insert({
    lead_id: loaded.lead.id,
    type: "email_draft_opened",
    note: "Draft opened for review. Email not sent.",
    meta: { draft_opened: true },
    created_by: loaded.user.id,
  });
  if (logErr) {
    console.error("[leads] draft-open activity failed", logErr.code);
    await loaded.supabase.from("outbound_activities").insert({
      lead_id: loaded.lead.id,
      type: "note",
      note: "Draft opened for review. Email not sent.",
      meta: { draft_opened: true },
      created_by: loaded.user.id,
    });
  }

  if ("email_draft_opened_at" in loaded.lead) {
    const { error: upErr } = await loaded.supabase
      .from("outbound_leads")
      .update({ email_draft_opened_at: now })
      .eq("id", loaded.lead.id);
    if (upErr) console.error("[leads] draft-open timestamp failed", upErr.code);
  }

  revalidatePath(`/leads/${loaded.lead.id}`);
  revalidatePath("/queue");
  return { ok: true, message: "Draft opened. Email not sent." };
}

/** Mark emailed only after the owner confirms the email was sent. */
export async function markLeadEmailed(leadId: string): Promise<LeadActionResult> {
  const loaded = await loadOwnedLead(typeof leadId === "string" ? leadId : "");
  if (!loaded.ok) return fail(loaded.error);

  const now = new Date().toISOString();
  if ("emailed_at" in loaded.lead) {
    const { error: upErr } = await loaded.supabase
      .from("outbound_leads")
      .update({ emailed_at: now })
      .eq("id", loaded.lead.id);
    if (upErr) console.error("[leads] emailed_at update failed", upErr.code);
  }

  const { error: logErr } = await loaded.supabase.from("outbound_activities").insert({
    lead_id: loaded.lead.id,
    type: "email_sent",
    note: "Emailed. Marked after the owner confirmed the email was sent.",
    meta: { emailed: true },
    created_by: loaded.user.id,
  });
  if (logErr) {
    console.error("[leads] email-sent activity failed", logErr.code);
    const { error: noteErr } = await loaded.supabase.from("outbound_activities").insert({
      lead_id: loaded.lead.id,
      type: "note",
      note: "Emailed. Marked after the owner confirmed the email was sent.",
      meta: { emailed: true },
      created_by: loaded.user.id,
    });
    if (noteErr && !("emailed_at" in loaded.lead && loaded.lead.emailed_at)) {
      return fail("Couldn't mark this lead emailed. Try again.");
    }
  }

  revalidatePath(`/leads/${loaded.lead.id}`);
  revalidatePath("/queue");
  return { ok: true, message: "Marked emailed." };
}

export async function signOutAction() {
  const supabase = await createClient();
  // Keep the rep signed in on their other devices.
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}
