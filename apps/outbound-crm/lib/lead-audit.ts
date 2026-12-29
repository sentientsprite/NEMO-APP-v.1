/** Runs a fresh audit for one CRM lead. Server-only. */
import { AUDIT_NOT_CONFIGURED, auditConfigured, requestAudit, type MapsSnapshot } from "@/lib/audit-client";
import {
  auditNotes,
  buildAuditView,
  callTrackGaps,
  hostOf,
  isCrmAuditReport,
  type AuditView,
} from "@/lib/audit-report";
import { isOrganicSearchConfigured, organicFootprint, type OrganicFootprint } from "@/lib/custom-search";
import { searchName } from "@/lib/hunter-quality";
import { leadLocation, specificPlaceTypes } from "@/lib/lead-location";
import { resolveLeadProfile, type LeadProfile, type PreCallGap } from "@/lib/lead-profile";
import { fetchPlaceDetails, placeDetailsToProfile, placesApiKey } from "@/lib/places";
import type { OutboundLead } from "@/lib/types";
import { listServicePackageGaps } from "@/lib/weak-presence";

const SEARCH_TIMEOUT_MS = 20_000;

type AuditableLead = Pick<OutboundLead, "name" | "company" | "phone" | "notes" | "profile" | "external_id" | "source">;

export type LeadAuditResult =
  | { ok: true; profile: LeadProfile; view: AuditView; notes: string; gaps: PreCallGap[] }
  | { ok: false; status: number; error: string };

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;

/** Accepts a URL or bare domain typed by the rep. Returns null when unusable. */
export function normalizeManualWebsite(raw: string): string | null {
  const v = raw.trim();
  if (!v || v.length > 300 || /\s/.test(v)) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return u.hostname.includes(".") && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

function snapshotFrom(p: LeadProfile, name: string | null, phone: string | null, hours?: string[]): MapsSnapshot {
  const snap: MapsSnapshot = {
    placeId: p.place_id,
    name,
    phone,
    address: text(p.address),
    types: Array.isArray(p.types) ? p.types.filter((t) => typeof t === "string") : null,
    hasHours: typeof p.has_hours === "boolean" ? p.has_hours : null,
    hours: hours?.length ? hours : null,
    rating: typeof p.rating === "number" && p.rating > 0 && p.rating <= 5 ? p.rating : null,
    reviewCount: count(p.review_count),
    photoCount: count(p.photo_count),
    businessStatus: text(p.business_status),
    mapsUrl: text(p.maps_url),
    fetchedAt: p.fetched_at,
  };
  // null means confirmed absent; a missing key means unknown.
  if (p.website === null) snap.website = null;
  else if (hostOf(p.website)) snap.website = p.website;
  return snap;
}

function categoryQuery(profile: LeadProfile, inbound: boolean, city: string | null): string | null {
  const stored = text(profile.organic?.category_query) ?? (inbound ? null : text(profile.maps_query));
  if (stored) return stored;
  const trade = specificPlaceTypes(profile.types)[0];
  return trade && city && trade !== "general_contractor" ? `${trade.replace(/_/g, " ")} ${city}` : null;
}

async function searchCheck(args: Parameters<typeof organicFootprint>[0]): Promise<OrganicFootprint | null> {
  if (!isOrganicSearchConfigured()) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<OrganicFootprint>((resolve) => {
    timer = setTimeout(() => resolve({ skipped: true, reason: "timeout" }), SEARCH_TIMEOUT_MS);
  });
  try {
    return await Promise.race([organicFootprint(args), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function auditLead(lead: AuditableLead, manualWebsite: string | null): Promise<LeadAuditResult> {
  if (!auditConfigured()) return { ok: false, status: 503, error: AUDIT_NOT_CONFIGURED };

  const businessName = (text(lead.company) ?? text(lead.name) ?? "").slice(0, 200);
  if (!businessName) return { ok: false, status: 400, error: "This lead needs a business name before it can be audited." };

  const inbound = Boolean(lead.source?.startsWith("localleadlab") || lead.external_id?.startsWith("localleadlab:"));
  let profile: LeadProfile = { ...(resolveLeadProfile(lead) ?? {}) };
  const warnings: string[] = [];

  let listingName: string | null = null;
  let listingPhone: string | null = null;
  let hours: string[] | undefined;
  let refreshed = false;
  if (profile.place_id && placesApiKey()) {
    try {
      const placeId = profile.place_id;
      const det = await fetchPlaceDetails(placeId, 6_000);
      if (det) {
        profile = { ...profile, ...placeDetailsToProfile(det, { maps_query: profile.maps_query ?? null }) };
        profile.place_id = det.place_id || placeId;
        listingName = text(det.name);
        listingPhone = text(det.formatted_phone_number);
        hours = det.opening_hours?.weekday_text;
        refreshed = true;
      }
    } catch (e) {
      console.error("[audit] places refresh failed", e instanceof Error ? e.name : "error");
    }
  }

  const hasSnapshot = Boolean(text(profile.place_id) && text(profile.fetched_at));
  if (hasSnapshot && !refreshed) {
    warnings.push("Couldn't refresh the Google listing just now, so this audit uses the details saved earlier.");
    if (lead.source?.startsWith("hunter")) {
      listingName = text(lead.name);
      listingPhone = text(lead.phone);
    }
  }

  const prior = profile.instant_audit as { input?: { city?: unknown; website?: unknown } } | undefined;
  const inboundReport = (profile.instant_audit_inbound ?? (isCrmAuditReport(prior) ? undefined : prior)) as typeof prior;
  const loc = leadLocation(profile.address, inbound ? null : profile.maps_query);
  const city = loc ? (loc.state ? `${loc.city}, ${loc.state}` : loc.city) : (text(inboundReport?.input?.city)?.slice(0, 80) ?? null);

  const inboundWebsite = text(inboundReport?.input?.website);
  const knownWebsite = hostOf(profile.website) ? text(profile.website) : hostOf(inboundWebsite) ? inboundWebsite : null;
  const website = manualWebsite ?? knownWebsite;
  const query = categoryQuery(profile, inbound, loc ? `${loc.city}${loc.state ? ` ${loc.state}` : ""}` : city);

  const [audit, organic] = await Promise.all([
    requestAudit({
      businessName,
      ...(city ? { city } : {}),
      website,
      maps: hasSnapshot ? snapshotFrom(profile, listingName, listingPhone, hours) : null,
    }),
    searchCheck({ website, businessName: profile.hunter_fit ? searchName(businessName) : businessName, city: loc?.city ?? city ?? "", categoryQuery: query }),
  ]);
  if (!audit.ok) return audit;
  const { report } = audit;

  // Search results only apply to the site the audit actually used.
  let usable: OrganicFootprint | null = organic;
  const presence = report.website?.presence;
  const ownSite = presence === "audited" || presence === "unreadable";
  if (organic && !organic.skipped) {
    const auditedHost = hostOf(report.input?.website);
    const finalHost = hostOf(report.website?.finalUrl);
    const searched = organic.hostname ?? "";
    if (ownSite && auditedHost !== organic.hostname) {
      usable = null;
      warnings.push("The Google listing has a different website than the one searched, so search rankings were left out.");
    } else if (ownSite && searched && finalHost && finalHost !== searched && !finalHost.endsWith(`.${searched}`)) {
      usable = null;
      warnings.push(`${searched} forwards to ${finalHost}, so search rankings were left out.`);
    } else if (!ownSite && organic.hostname) {
      usable = { ...organic, hostname: null, site_total_results: null };
    }
  }

  const view = buildAuditView({
    report,
    businessName,
    organic: usable,
    types: profile.types,
    manualWebsite,
    warnings,
  });

  const next: LeadProfile = { ...profile, instant_audit: report, crm_audit: view };
  if (prior && !isCrmAuditReport(prior)) next.instant_audit_inbound = prior;
  if (organic && !organic.skipped && !manualWebsite && hasSnapshot) next.organic = organic;
  if (hasSnapshot) {
    const basis = next.organic ? ({ ...next.organic, skipped: Boolean(next.organic.skipped) } as OrganicFootprint) : null;
    next.service_packages = listServicePackageGaps(next, basis).map((p) => p.id);
  }

  return { ok: true, profile: next, view, notes: auditNotes(view), gaps: callTrackGaps(view) };
}
