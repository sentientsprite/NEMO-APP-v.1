/** Server-only client for the private LocalLeadLab audit endpoint (contract v1). */
import { createHmac } from "node:crypto";

import { isCrmAuditReport, type CrmAuditReport } from "@/lib/audit-report";

export const AUDIT_ENDPOINT = "https://local-lead-lab.com/api/internal/audit";
/** Outlasts the service's 60s hard limit, which includes JavaScript rendering. */
const AUDIT_TIMEOUT_MS = 70_000;

export type MapsSnapshot = {
  placeId?: string | null;
  name?: string | null;
  phone?: string | null;
  website?: string | null;
  address?: string | null;
  category?: string | null;
  types?: string[] | null;
  hasHours?: boolean | null;
  hours?: string[] | null;
  rating?: number | null;
  reviewCount?: number | null;
  photoCount?: number | null;
  businessStatus?: string | null;
  mapsUrl?: string | null;
  fetchedAt?: string | null;
};

export type AuditRequest = {
  businessName: string;
  city?: string | null;
  website?: string | null;
  maps?: MapsSnapshot | null;
};

export type AuditClientResult =
  | { ok: true; report: CrmAuditReport }
  | { ok: false; status: number; error: string };

export function auditToken(secret: string): string {
  return createHmac("sha256", secret.trim()).update("leadlab-internal-audit-v1").digest("hex");
}

export function auditConfigured(): boolean {
  return Boolean(process.env.HUNTER_WEBHOOK_SECRET?.trim());
}

export const AUDIT_NOT_CONFIGURED =
  "Audits aren't set up on this CRM deployment. HUNTER_WEBHOOK_SECRET is missing, which is expected on preview deployments.";

const fail = (error: string, status = 502): AuditClientResult => ({ ok: false, status, error });

function errorMessage(status: number, body: unknown): string {
  const err = (body as { error?: { code?: unknown; field?: unknown } } | null)?.error;
  const code = typeof err?.code === "string" ? err.code : "";
  if (code === "unauthorized" || status === 401 || status === 403) {
    return "The audit service rejected the CRM's credentials. Check that HUNTER_WEBHOOK_SECRET on the CRM matches OUTBOUND_CRM_WEBHOOK_SECRET on LocalLeadLab.";
  }
  if (code === "not_configured" || status === 503) {
    return "The audit service isn't configured yet. OUTBOUND_CRM_WEBHOOK_SECRET may be missing on LocalLeadLab.";
  }
  if (code === "invalid_request") {
    const field = typeof err?.field === "string" && /^[\w.]{1,60}$/.test(err.field) ? ` (${err.field})` : "";
    return `The audit service couldn't accept this lead's details${field}. Check the business name and website.`;
  }
  if (status === 404 || status === 405) {
    return "The audit service isn't available on local-lead-lab.com yet. It may still be deploying.";
  }
  if (status === 429) return "Too many audits are running right now. Wait a minute and try again.";
  if (status === 504 || status === 408) return "The audit took too long to finish. Try again in a minute.";
  if (status === 413) return "This lead has too much data to send for an audit.";
  return `The audit service had a problem (HTTP ${status}). Try again in a minute.`;
}

export async function requestAudit(request: AuditRequest): Promise<AuditClientResult> {
  const secret = process.env.HUNTER_WEBHOOK_SECRET?.trim();
  if (!secret) return fail(AUDIT_NOT_CONFIGURED, 503);

  let res: Response;
  let text: string;
  try {
    res = await fetch(AUDIT_ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${auditToken(secret)}`, "Content-Type": "application/json" },
      body: JSON.stringify(request),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(AUDIT_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return fail("The audit took too long to finish. Try again in a minute.", 504);
    }
    console.error("[audit] request failed", name || "error");
    return fail("Couldn't reach the audit service on local-lead-lab.com. Try again in a minute.");
  }

  let body: unknown = null;
  if ((res.headers.get("content-type") ?? "").toLowerCase().includes("json")) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!res.ok) {
    console.error("[audit] service error", res.status);
    return fail(errorMessage(res.status, body), res.status === 504 ? 504 : 502);
  }
  const parsed = body as { ok?: unknown; version?: unknown; report?: unknown } | null;
  if (parsed?.ok !== true || parsed.version !== 1 || !isCrmAuditReport(parsed.report)) {
    console.error("[audit] unreadable response", res.status);
    return fail("The audit service sent back a response the CRM couldn't read. Try again in a minute.");
  }
  return { ok: true, report: parsed.report };
}
