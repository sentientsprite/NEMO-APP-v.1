/**
 * Shared lead intake: validates an inbound lead and saves it to `outbound_leads`.
 * Used by `POST /api/webhooks/hunter` (outside senders) and `lib/hunter-sync.ts` (in-process).
 * Callers must authenticate before calling `ingestLead`; it writes with the service role.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseServiceConfigured } from "@/lib/supabase/env";
import { normalizePhone } from "@/lib/phone";
import { attachLvsToInboundProfile } from "@/lib/run-audit";

export const INGEST_MISCONFIGURED_DETAIL =
  "Supabase not configured: set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY on the server";

/** `status` and `body` mirror the webhook's HTTP response. */
export type IngestLeadResult =
  | {
      status: 200;
      body: {
        ok: true;
        id: string;
        duplicate?: true;
        deduped: "external_id" | "phone_name" | false;
      };
    }
  | { status: 400 | 500 | 503; body: { error: string; detail?: string } };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export async function ingestLead(body: unknown): Promise<IngestLeadResult> {
  if (!isSupabaseServiceConfigured()) {
    return { status: 503, body: { error: "server_misconfigured", detail: INGEST_MISCONFIGURED_DETAIL } };
  }

  if (!isRecord(body)) {
    return { status: 400, body: { error: "invalid_body" } };
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const phoneRaw = typeof body.phone === "string" ? body.phone.trim() : "";
  const source = typeof body.source === "string" ? body.source.trim() : "";
  const company = typeof body.company === "string" ? body.company.trim() : undefined;
  const email = typeof body.email === "string" ? body.email.trim() : undefined;
  const notes = typeof body.notes === "string" ? body.notes.trim() : undefined;
  const external_id = typeof body.external_id === "string" ? body.external_id.trim() : undefined;
  const inboundProfile =
    typeof body.profile === "object" && body.profile !== null && !Array.isArray(body.profile)
      ? (body.profile as Record<string, unknown>)
      : undefined;

  const isLvsWedge = source === "lvs_wedge";
  const isSpryteAudit = source === "spryte_audit";
  const profile = attachLvsToInboundProfile(source, notes, inboundProfile);

  if (!name || !source) {
    return { status: 400, body: { error: "invalid_input", detail: "name and source are required" } };
  }

  if (!phoneRaw && !((isLvsWedge || isSpryteAudit) && external_id && email)) {
    return {
      status: 400,
      body: {
        error: "invalid_input",
        detail: "phone is required (or email-only wedge with external_id + email)",
      },
    };
  }

  let phone = phoneRaw;
  let phone_normalized: string;
  if ((isLvsWedge || isSpryteAudit) && !phoneRaw && external_id) {
    phone = "(email lead)";
    const prefix = isLvsWedge ? "lvs:" : "spryte:";
    phone_normalized = external_id.startsWith(prefix) ? external_id : `${prefix}${external_id}`;
  } else {
    phone_normalized = normalizePhone(phoneRaw);
    if (!phone_normalized) {
      return { status: 400, body: { error: "invalid_phone" } };
    }
  }

  const admin = createAdminClient();

  if (external_id) {
    const row = {
      external_id,
      name,
      company: company ?? null,
      phone,
      phone_normalized,
      email: email ?? null,
      source,
      notes: notes ?? null,
      ...(profile ? { profile } : {}),
    };

    const { data, error } = await admin
      .from("outbound_leads")
      .upsert(row, { onConflict: "external_id" })
      .select("id")
      .single();

    if (error) {
      return { status: 500, body: { error: "db_error", detail: error.message } };
    }

    return { status: 200, body: { ok: true, id: data.id, deduped: "external_id" } };
  }

  const { data: candidates, error: selErr } = await admin
    .from("outbound_leads")
    .select("id, name")
    .eq("phone_normalized", phone_normalized)
    .is("external_id", null);

  if (selErr) {
    return { status: 500, body: { error: "db_error", detail: selErr.message } };
  }

  const nameNorm = name.toLowerCase().replace(/\s+/g, " ");
  const dup = candidates?.find((r) => r.name.toLowerCase().replace(/\s+/g, " ") === nameNorm);
  if (dup) {
    return { status: 200, body: { ok: true, duplicate: true, id: dup.id, deduped: "phone_name" } };
  }

  const { data: created, error: insErr } = await admin
    .from("outbound_leads")
    .insert({
      name,
      company: company ?? null,
      phone,
      phone_normalized,
      email: email ?? null,
      source,
      notes: notes ?? null,
      external_id: null,
      ...(profile ? { profile } : {}),
    })
    .select("id")
    .single();

  if (insErr) {
    return { status: 500, body: { error: "db_error", detail: insErr.message } };
  }

  return { status: 200, body: { ok: true, id: created.id, deduped: false } };
}
