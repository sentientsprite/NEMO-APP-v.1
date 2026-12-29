/**
 * In-deployment Hunter sync: SERP-first Places discovery (3–5 new keepers),
 * otherwise upsert fixtures. Saves leads in-process through `ingestLead`,
 * the same validation and save logic `/api/webhooks/hunter` uses.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  cityHintFromAddressOrQuery,
  isOrganicSearchConfigured,
  organicFootprint,
  probeOrganicSearch,
  type OrganicFootprint,
} from "@/lib/custom-search";
import { INGEST_MISCONFIGURED_DETAIL, ingestLead } from "@/lib/ingest-lead";
import type { LeadProfile } from "@/lib/lead-profile";
import { fetchPlaceDetails, placeDetailsToProfile, placesApiKey } from "@/lib/places";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseServiceConfigured } from "@/lib/supabase/env";
import {
  combineOpportunityScore,
  formatOrganicNotes,
  formatPackageNotes,
  mapsWorthSerpSpend,
  rankHunterKeepers,
  shouldHardSkipStrongPresence,
  shouldKeepWeakProspect,
  type ProspectGrade,
  type ServicePackageGap,
} from "@/lib/weak-presence";

export type HunterSyncResult =
  | { ok: true; mode: "places" | "fixtures"; posted: number; message: string }
  | { ok: false; error: string };

type LeadBody = {
  name: string;
  phone: string;
  source: string;
  company?: string;
  email?: string;
  notes?: string;
  external_id?: string;
  profile?: LeadProfile;
};

/** Diversified Wasatch Front trades — avoid re-hitting the same Map Pack every run. */
const DEFAULT_QUERIES = [
  "HVAC contractor Murray UT",
  "plumbing services Midvale UT",
  "electrician West Valley City UT",
  "roofing contractor Sandy UT",
  "concrete sealing West Jordan UT",
  "landscaping Taylorsville UT",
  "garage door repair Ogden UT",
  "painting contractor Lehi UT",
  "fence company South Jordan UT",
  "pest control Draper UT",
  "tree service Bountiful UT",
  "flooring contractor Provo UT",
  "handyman Layton UT",
  "window cleaning Orem UT",
  "appliance repair Herriman UT",
  "gutter installation Riverton UT",
  "house cleaning American Fork UT",
  "drywall contractor Kaysville UT",
  "carpet cleaning Spanish Fork UT",
  "pressure washing Tooele UT",
];

/** Stop looking for leads after this long, leaving time to save inside the 60s route limit. */
const SEARCH_BUDGET_MS = 45_000;
const PARALLEL_CANDIDATES = 4;

/** Start after the query that produced the newest lead, so each run covers fresh ground. */
export function rotateQueries(queries: string[], last: string | null | undefined): string[] {
  const i = last ? queries.indexOf(last) : -1;
  return i < 0 ? queries : [...queries.slice(i + 1), ...queries.slice(0, i + 1)];
}

/** Resolves to `fallback` once the deadline passes. */
async function beforeDeadline<T>(work: Promise<T>, deadline: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Known test / seed businesses — never queue from Places Hunter.
 * Invictus + Monkey Wrench were LVS/fixture tests that kept reappearing.
 */
const BLOCKED_PLACE_IDS = new Set([
  "ChIJ-ZdmCxvzUocRtuwXZkDIqX4", // Invictus Coatings
]);

const BLOCKED_NAME_PATTERNS: RegExp[] = [
  /\binvictus\s+coatings?\b/i,
  /\bmonkey\s+wrench\s+plumbing\b/i,
];

const TARGET_MIN = 3;
const TARGET_MAX = 5;

function placesKey(): string {
  return placesApiKey();
}

function isBlockedTestBusiness(name: string, placeId?: string | null): boolean {
  if (placeId && BLOCKED_PLACE_IDS.has(placeId)) return true;
  return BLOCKED_NAME_PATTERNS.some((re) => re.test(name));
}

/** Null when the lookup fails: guessing would overwrite leads already worked. */
async function loadKnownLeads(): Promise<{ ids: Set<string>; lastQuery: string | null } | null> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("outbound_leads")
      .select("external_id, maps_query:profile->>maps_query")
      .like("external_id", "google_place:%")
      .order("created_at", { ascending: false })
      .limit(2000);
    if (error || !data) return null;
    const ids = new Set<string>();
    let lastQuery: string | null = null;
    for (const row of data as Array<{ external_id?: unknown; maps_query?: unknown }>) {
      const ext = typeof row.external_id === "string" ? row.external_id : "";
      if (ext.startsWith("google_place:")) {
        ids.add(ext.slice("google_place:".length));
      }
      if (!lastQuery && typeof row.maps_query === "string" && DEFAULT_QUERIES.includes(row.maps_query)) {
        lastQuery = row.maps_query;
      }
    }
    return { ids, lastQuery };
  } catch {
    return null;
  }
}

/**
 * Save in-process. An HTTP call to this app's own webhook is rejected by
 * Vercel Authentication before it reaches the route.
 */
async function saveLead(body: LeadBody): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const result = await ingestLead(body);
    if (result.status === 200) return { ok: true };
    const { error, detail } = result.body;
    return { ok: false, error: detail ? `${error}: ${detail}` : error };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function loadFixtures(): LeadBody[] {
  const path = join(process.cwd(), "scripts/fixtures/test-leads.json");
  const parsed = JSON.parse(readFileSync(path, "utf8")) as LeadBody[];
  if (!Array.isArray(parsed)) throw new Error("fixtures must be an array");
  return parsed;
}

async function textSearch(key: string, query: string): Promise<Array<{ place_id?: string; name?: string }>> {
  const u = new URL("https://maps.googleapis.com/maps/api/place/textsearch/json");
  u.searchParams.set("query", query);
  u.searchParams.set("key", key);
  const res = await fetch(u, { signal: AbortSignal.timeout(10_000) });
  const data = (await res.json()) as {
    status: string;
    results?: Array<{ place_id?: string; name?: string }>;
    error_message?: string;
  };
  if (data.status === "ZERO_RESULTS") return [];
  if (data.status !== "OK") {
    throw new Error(`Places Text Search: ${data.status} ${data.error_message || ""}`);
  }
  return data.results || [];
}

async function runPlacesSync(maxLeads: number, budgetMs: number): Promise<HunterSyncResult> {
  const deadline = Date.now() + budgetMs;
  const key = placesKey();
  if (!key) return { ok: false, error: "Missing GOOGLE_PLACES_API_KEY / GOOGLE_MAPS_API_KEY" };
  const target = Math.min(TARGET_MAX, Math.max(TARGET_MIN, Math.floor(maxLeads) || TARGET_MAX));

  if (!isOrganicSearchConfigured()) {
    return {
      ok: false,
      error:
        "SERPER_API_KEY required — Hunter only keeps leads with SERP-proven category/brand/site misses.",
    };
  }

  const probe = await probeOrganicSearch();
  if (!probe.ok) {
    return {
      ok: false,
      error: `Serper not working (${probe.error || "probe failed"}). Fix SERPER_API_KEY, then re-run.`,
    };
  }

  const known = await loadKnownLeads();
  if (!known) return { ok: false, error: "Couldn't check which leads are already saved. Try again in a moment." };
  const knownPlaceIds = known.ids;

  const queries = rotateQueries(DEFAULT_QUERIES, known.lastQuery);
  const seen = new Set<string>();
  const candidates: Array<{ placeId: string; query: string }> = [];
  // Wide pool — we skip known + blocked, then SERP-filter down to `target`.
  const poolCap = Math.max(target * 8, 40);

  for (const query of queries) {
    if (candidates.length >= poolCap || Date.now() >= deadline) break;
    let results: Array<{ place_id?: string; name?: string }>;
    try {
      results = await textSearch(key, query);
    } catch (e) {
      return {
        ok: false,
        error: `Places search failed: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    for (const hit of results.slice(0, 10)) {
      if (!hit.place_id || seen.has(hit.place_id)) continue;
      if (knownPlaceIds.has(hit.place_id)) continue;
      if (isBlockedTestBusiness(hit.name || "", hit.place_id)) continue;
      seen.add(hit.place_id);
      candidates.push({ placeId: hit.place_id, query });
      if (candidates.length >= poolCap) break;
    }
  }

  type Ranked = {
    name: string;
    phone: string;
    placeId: string;
    query: string;
    profile: LeadProfile;
    opportunity: number;
    reasons: string[];
    organic: OrganicFootprint;
    grade: ProspectGrade;
    packages: ServicePackageGap[];
  };

  const ranked: Ranked[] = [];
  const deferredOrganic: OrganicFootprint = {
    skipped: true,
    reason: "deferred",
  };
  /** Cap Serper spend so the run finishes inside Vercel maxDuration. */
  const maxSerpCandidates = Math.max(target * 4, 16);
  let serpAttempts = 0;
  let serpError = "";
  let next = 0;

  const evaluate = async (c: { placeId: string; query: string }): Promise<void> => {
    let det: Awaited<ReturnType<typeof fetchPlaceDetails>>;
    try {
      det = await fetchPlaceDetails(c.placeId);
    } catch {
      return;
    }
    if (!det || det.business_status === "CLOSED_PERMANENTLY") return;
    const phone = det.formatted_phone_number?.trim();
    if (!phone) return;

    const name = (det.name || "Unknown").trim();
    const placeId = det.place_id || c.placeId;
    if (isBlockedTestBusiness(name, placeId)) return;
    if (knownPlaceIds.has(placeId)) return;

    let profile = placeDetailsToProfile(det, { maps_query: c.query });

    if (shouldHardSkipStrongPresence(profile, deferredOrganic)) return;
    if (!mapsWorthSerpSpend(profile)) return;
    if (serpAttempts >= maxSerpCandidates || Date.now() >= deadline) return;

    serpAttempts++;
    const city = cityHintFromAddressOrQuery(profile.address, c.query);
    const organic = await organicFootprint({
      website: profile.website,
      businessName: name,
      city,
      categoryQuery: c.query,
    });

    if (organic.skipped) {
      serpError ||= organic.reason || "unknown";
      return;
    }

    profile = { ...profile, organic };

    if (shouldHardSkipStrongPresence(profile, organic)) return;

    const breakdown = combineOpportunityScore(profile, organic);
    if (!shouldKeepWeakProspect(breakdown, organic, profile)) return;
    if (knownPlaceIds.has(placeId)) return;

    profile = {
      ...profile,
      opportunity_score: breakdown.total,
      estimated_grade: breakdown.estimatedGrade,
      service_packages: breakdown.packages.map((p) => p.id),
    };

    ranked.push({
      name,
      phone,
      placeId,
      query: c.query,
      profile,
      opportunity: breakdown.total,
      reasons: breakdown.reasons,
      organic,
      grade: breakdown.estimatedGrade,
      packages: breakdown.packages,
    });
    // Mark so we don't post the same place twice in one run.
    knownPlaceIds.add(placeId);
  };

  const worker = async () => {
    while (next < candidates.length && ranked.length < target && serpAttempts < maxSerpCandidates && !serpError && Date.now() < deadline) {
      await evaluate(candidates[next++]!);
    }
  };
  await beforeDeadline(Promise.all(Array.from({ length: PARALLEL_CANDIDATES }, worker)), deadline, []);
  const outOfTime = Date.now() >= deadline;

  // Keep whatever was found before a failure or the deadline.
  const winners = rankHunterKeepers([...ranked]).slice(0, target);
  if (!winners.length && serpError) {
    return { ok: false, error: `SERP failed mid-run (${serpError}). Fix Serper, then re-run.` };
  }

  let posted = 0;
  let saveError = "";
  for (const w of winners) {
    const website = w.profile.website;
    const mapsUrl = w.profile.maps_url;
    const rating = w.profile.rating;
    const reviews = w.profile.review_count ?? 0;

    const saved = await saveLead({
      name: w.name,
      company: w.name,
      phone: w.phone,
      source: "hunter_weak_presence",
      external_id: `google_place:${w.placeId}`,
      notes: [
        `Grade: ${w.grade} (SERP-proven package ICP)`,
        `Opportunity: ${w.opportunity}/100 (${w.reasons.slice(0, 8).join(", ")})`,
        formatPackageNotes(w.packages),
        `Reviews: ${reviews} · Rating: ${rating ?? "n/a"}`,
        website ? `Website: ${website}` : "Website: no",
        formatOrganicNotes(w.organic),
        mapsUrl ? `Maps: ${mapsUrl}` : null,
        `Maps query: ${w.query}`,
        w.profile.address ? `Address: ${w.profile.address}` : null,
        "Pipeline: outbound-crm SERP-first package Leadfinder",
      ]
        .filter(Boolean)
        .join(" · "),
      profile: w.profile,
    });
    if (saved.ok) posted++;
    else if (!saveError) saveError = saved.error;
  }

  if (posted === 0 && saveError) {
    return {
      ok: false,
      error: `Found ${winners.length} lead(s) but could not save any (${saveError}).`,
    };
  }

  if (posted === 0) {
    return {
      ok: false,
      error: outOfTime
        ? "Hunter ran out of time before finding a lead. Try again in a moment."
        : "Found 0 new SERP-proven keepers (skipped known + test businesses). The search list may be used up and need new trades or cities.",
    };
  }

  if (posted < TARGET_MIN) {
    return {
      ok: true,
      mode: "places",
      posted,
      message: `Added ${posted} new lead${posted === 1 ? "" : "s"} to the queue. Run Hunter again for more.`,
    };
  }

  return {
    ok: true,
    mode: "places",
    posted,
    message: `Added ${posted} new leads to the queue.`,
  };
}

async function runFixtureSync(): Promise<HunterSyncResult> {
  let fixtures: LeadBody[];
  try {
    fixtures = loadFixtures();
  } catch (e) {
    return { ok: false, error: `Could not load fixtures: ${e instanceof Error ? e.message : String(e)}` };
  }

  let posted = 0;
  let saveError = "";
  for (const row of fixtures) {
    const saved = await saveLead(row);
    if (saved.ok) posted++;
    else if (!saveError) saveError = saved.error;
  }

  if (posted === 0) {
    return {
      ok: false,
      error: saveError ? `Fixture sync posted 0 leads (${saveError}).` : "Fixture sync posted 0 leads.",
    };
  }

  return {
    ok: true,
    mode: "fixtures",
    posted,
    message: `Synced ${posted} fixture lead(s) (no Places key on this deployment).`,
  };
}

/** Prefer live Places weak-presence Leadfinder; fall back to fixtures. */
export async function runHunterSyncInline(maxLeads = TARGET_MAX, budgetMs = SEARCH_BUDGET_MS): Promise<HunterSyncResult> {
  // Stop before spending Places / SERP calls if leads cannot be saved.
  if (!isSupabaseServiceConfigured()) {
    return { ok: false, error: INGEST_MISCONFIGURED_DETAIL };
  }
  if (placesKey()) {
    return runPlacesSync(maxLeads, budgetMs);
  }
  return runFixtureSync();
}
