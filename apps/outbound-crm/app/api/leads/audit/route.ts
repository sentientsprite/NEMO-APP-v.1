import { NextResponse } from "next/server";

import { readAuditView } from "@/lib/audit-report";
import { auditLead, normalizeManualWebsite } from "@/lib/lead-audit";
import { createClient } from "@/lib/supabase/server";
import type { OutboundLead } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 120;

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

/** GET /api/leads/audit?leadId=… lets the page pick up a result after a dropped connection. */
export async function GET(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) return fail("Your session expired. Sign in again and rerun the audit.", 401);
  const leadId = new URL(req.url).searchParams.get("leadId")?.trim();
  if (!leadId) return fail("The audit request was incomplete. Reload the page and try again.", 400);
  const { data, error } = await supabase.from("outbound_leads").select("profile").eq("id", leadId).maybeSingle();
  if (error) return fail("Couldn't load this lead. Try again in a moment.", 500);
  if (!data) return fail("This lead no longer exists.", 404);
  const view = readAuditView((data.profile as { crm_audit?: unknown } | null)?.crm_audit);
  return NextResponse.json({ ok: true, reportId: view?.reportId ?? null });
}

/**
 * POST /api/leads/audit
 * Body: { leadId: string, website?: string }
 * Runs a fresh audit, stores it on the lead, and writes the call track.
 */
export async function POST(req: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser();
    if (authErr || !user) return fail("Your session expired. Sign in again and rerun the audit.", 401);

    const body = (await req.json().catch(() => null)) as { leadId?: unknown; website?: unknown } | null;
    const leadId = typeof body?.leadId === "string" ? body.leadId.trim() : "";
    if (!leadId) return fail("The audit request was incomplete. Reload the page and try again.", 400);

    const rawWebsite = typeof body?.website === "string" ? body.website.trim() : "";
    const manualWebsite = rawWebsite ? normalizeManualWebsite(rawWebsite) : null;
    if (rawWebsite && !manualWebsite) return fail("Enter a website like example.com, or leave the box empty.", 400);

    const { data: lead, error: fetchErr } = await supabase
      .from("outbound_leads")
      .select("id, name, company, email, notes, profile, external_id, phone, source")
      .eq("id", leadId)
      .maybeSingle();
    if (fetchErr) return fail("Couldn't load this lead. Try again in a moment.", 500);
    if (!lead) return fail("This lead no longer exists.", 404);

    const result = await auditLead(lead as OutboundLead, manualWebsite);
    if (!result.ok) return fail(result.error, result.status);

    const { error: saveErr } = await supabase.from("outbound_leads").update({ profile: result.profile }).eq("id", leadId);
    if (saveErr) {
      console.error("[audit] save failed", saveErr.code);
      return fail("The audit ran but couldn't be saved. Try again in a moment.", 500);
    }

    const { error: logErr } = await supabase.from("outbound_activities").insert({
      lead_id: leadId,
      type: "pre_call_report",
      note: result.notes,
      meta: {
        from_audit: true,
        crm_audit: true,
        report_id: result.view.reportId,
        issue_count: result.view.issues.length,
        opener_id: result.view.openerId,
        gap_ids: result.gaps.map((g) => g.id),
        gaps: result.gaps,
      },
      created_by: user.id,
    });
    if (logErr) console.error("[audit] activity log failed", logErr.code);

    return NextResponse.json({ ok: true, issueCount: result.view.issues.length });
  } catch (e) {
    console.error("[audit] unexpected error", e instanceof Error ? e.message : "error");
    return fail("Something went wrong running the audit. Try again in a moment.", 500);
  }
}
