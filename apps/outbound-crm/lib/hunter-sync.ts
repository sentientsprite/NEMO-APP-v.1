/**
 * In-deployment Hunter sync: Places discovery ranked by weak online presence
 * (worst first), otherwise upsert fixtures. Saves leads in-process through
 * `ingestLead`, the same validation and save logic `/api/webhooks/hunter` uses.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  cityHintFromAddressOrQuery,
  hostnameFromUrl,
  isOrganicSearchConfigured,
  mapsSearch,
  organicFootprint,
  probeOrganicSearch,
  serpSearch,
  type OrganicFootprint,
  type SerpHit,
  type SerpSearchResult,
} from "@/lib/custom-search";
import {
  companyReviewSkip,
  screenWeakPresenceHit,
  screenWeakPresenceListing,
  searchName,
  searchSaysClosed,
  skipVisibleListing,
  WEAK_PRESENCE_REVIEW_SKIP,
  type SkipReason,
} from "@/lib/hunter-quality";
import {
  cityForListing,
  keywordsForQuery,
  matchesMapsItem,
  rankWeakestFirst,
  scoreWeakPresence,
  tradeFromQuery,
  type MapsPlace,
  type OrganicItem,
} from "@/lib/hunter-weak-presence-score";
import { hasTechnicalWebsiteProblem, realWebsite, type WeakSignal } from "@/lib/hunter-site-audit";
import { INGEST_MISCONFIGURED_DETAIL, ingestLead } from "@/lib/ingest-lead";
import type { LeadFit, LeadProfile } from "@/lib/lead-profile";
import { fetchPlaceDetails, placeDetailsToProfile, placesApiKey, type PlaceDetailsResult } from "@/lib/places";
import { lookupPublicContact, type PublicContact } from "@/lib/hunter-contact";
import { contactRoleLabel } from "@/lib/lead-profile";
import { checkWebsite } from "@/lib/site-check";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseServiceConfigured } from "@/lib/supabase/env";
import { formatOrganicNotes, formatPackageNotes, listServicePackageGaps, type ServicePackageGap } from "@/lib/weak-presence";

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

/**
 * Higher-margin, marketing-spend industries first, then the home-service
 * trades the owner still wants. One run keeps searching this list
 * until it has enough qualifying leads or the list is exhausted.
 * Thin-margin trades are not on this list.
 */
export const DEFAULT_QUERIES = [
  "dentist Murray UT",
  "orthodontist Sandy UT",
  "personal injury attorney West Jordan UT",
  "family law attorney South Jordan UT",
  "med spa Draper UT",
  "cosmetic dentist Lehi UT",
  "dermatologist Bountiful UT",
  "chiropractor Layton UT",
  "roofing contractor Ogden UT",
  "HVAC contractor American Fork UT",
  "plumbing services Midvale UT",
  "home remodeling contractor Provo UT",
  "window replacement Orem UT",
];

/** Stop looking for leads after this long, leaving time to save inside the route limit. */
const SEARCH_BUDGET_MS = 90_000;
const PARALLEL_CANDIDATES = 6;
/** Spending limits for one run. The query loop itself continues through DEFAULT_QUERIES. */
const QUERIES_PER_ROUND = 2;
const MAX_DETAILS = 80;
const MAX_SEARCH_CHECKS = 80;
const MAX_RANKING_SEARCHES = 60;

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

/** Queue button and default run ask for this many qualifying leads. */
export const HUNTER_RUN_TARGET = 10;
const TARGET_MAX = HUNTER_RUN_TARGET;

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
      .select("external_id, maps_query:profile->>maps_query, resume_after:profile->>hunter_resume_after")
      .like("external_id", "google_place:%")
      .order("created_at", { ascending: false })
      .limit(2000);
    if (error || !data) return null;
    const ids = new Set<string>();
    let lastQuery: string | null = null;
    for (const row of data as Array<{ external_id?: unknown; maps_query?: unknown; resume_after?: unknown }>) {
      const ext = typeof row.external_id === "string" ? row.external_id : "";
      if (ext.startsWith("google_place:")) {
        ids.add(ext.slice("google_place:".length));
      }
      const marker = [row.resume_after, row.maps_query].find(
        (q): q is string => typeof q === "string" && DEFAULT_QUERIES.includes(q),
      );
      if (!lastQuery && marker) lastQuery = marker;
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

async function textSearch(key: string, query: string): Promise<PlaceDetailsResult[]> {
  const u = new URL("https://maps.googleapis.com/maps/api/place/textsearch/json");
  u.searchParams.set("query", query);
  u.searchParams.set("key", key);
  const res = await fetch(u, { signal: AbortSignal.timeout(10_000) });
  const data = (await res.json()) as {
    status: string;
    results?: PlaceDetailsResult[];
    error_message?: string;
  };
  if (data.status === "ZERO_RESULTS") return [];
  if (data.status !== "OK") {
    throw new Error(`Places Text Search: ${data.status} ${data.error_message || ""}`);
  }
  return data.results || [];
}

/**
 * Other Google listings for this company. Text Search does not return website,
 * so a name match with 50+ reviews is confirmed with Place Details.
 */
async function loadCompanyListings(key: string, name: string, placeId: string): Promise<PlaceDetailsResult[]> {
  const hits = await textSearch(key, searchName(name));
  const listings: PlaceDetailsResult[] = [];
  for (const hit of hits) {
    if (!hit.place_id || hit.place_id === placeId) continue;
    if (searchName(hit.name || "").toLowerCase() !== searchName(name).toLowerCase()) continue;
    const reviews = hit.user_ratings_total;
    if (typeof reviews === "number" && reviews < WEAK_PRESENCE_REVIEW_SKIP) continue;
    const det = await fetchPlaceDetails(hit.place_id);
    if (det) listings.push(det);
  }
  return listings;
}

async function runPlacesSync(maxLeads: number, budgetMs: number): Promise<HunterSyncResult> {
  const deadline = Date.now() + budgetMs;
  const key = placesKey();
  if (!key) return { ok: false, error: "Missing GOOGLE_PLACES_API_KEY / GOOGLE_MAPS_API_KEY" };
  const target = Math.min(TARGET_MAX, Math.max(1, Math.floor(maxLeads) || TARGET_MAX));

  if (!isOrganicSearchConfigured()) {
    return {
      ok: false,
      error:
        "SERPER_API_KEY required — Hunter only keeps leads with a search gap it can confirm.",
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
  const seenHosts = new Set<string>();
  const skipped: Partial<Record<SkipReason, number>> = {};
  const skip = (reason: SkipReason) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };

  type Candidate = { placeId: string; query: string; reviews: number };
  type Ranked = {
    name: string;
    phone: string;
    placeId: string;
    query: string;
    profile: LeadProfile;
    fit: LeadFit;
    organic: OrganicFootprint;
    packages: ServicePackageGap[];
    weakness: number;
    reviews: number;
    signals: WeakSignal[];
  };

  const ranked: Ranked[] = [];
  /** Look at a few extra so the weakest listings can be chosen. */
  const wanted = target + 3;
  let detailsUsed = 0;
  let detailsFailed = 0;
  let detailsError = "";
  let searchChecks = 0;
  let rankingSearches = 0;
  let serpError = "";
  let lastSearched = queries[0]!;

  // Businesses in the same trade and city share one search.
  const searches = new Map<string, Promise<SerpSearchResult>>();
  const cachedSearch = (q: string, num?: number, page = 1) => {
    const k = `${page}:${num}:${q.toLowerCase()}`;
    let hit = searches.get(k);
    if (!hit) searches.set(k, (hit = serpSearch(q, num, page)));
    return hit;
  };
  const mapsCache = new Map<string, Promise<MapsPlace[]>>();
  const cachedMaps = (q: string) => {
    const k = q.toLowerCase();
    let hit = mapsCache.get(k);
    if (!hit) mapsCache.set(k, (hit = mapsSearch(q)));
    return hit;
  };
  const companyCache = new Map<string, Promise<PlaceDetailsResult[]>>();
  const cachedCompanyListings = (name: string, placeId: string) => {
    const k = `${searchName(name).toLowerCase()}|${placeId}`;
    let hit = companyCache.get(k);
    if (!hit) hit = companyCache.set(k, loadCompanyListings(key, name, placeId)).get(k)!;
    return hit;
  };

  type Ranking = {
    organicKeyword: string;
    packItems: MapsPlace[] | null;
    packChecked: boolean;
    mapsByKeyword: Array<{ keyword: string; items: MapsPlace[] | null }>;
    organicPages: OrganicItem[][];
  };
  const rankingCache = new Map<string, Promise<Ranking>>();
  const rankingFor = (city: string, query: string) => {
    const key = `${city}|${tradeFromQuery(query)}`.toLowerCase();
    let hit = rankingCache.get(key);
    if (hit) return hit;
    hit = (async () => {
      const keywords = keywordsForQuery(query);
      const organicKeyword = keywords[0];
      const mapsKeywords = [keywords[1], keywords[2]];
      const take = () => {
        if (rankingSearches >= MAX_RANKING_SEARCHES) return false;
        rankingSearches++;
        return true;
      };
      let packItems: MapsPlace[] | null = null;
      let packChecked = false;
      const mapsByKeyword: Array<{ keyword: string; items: MapsPlace[] | null }> = [];
      const organicPages: OrganicItem[][] = [];
      try {
        if (take()) {
          const page1 = await cachedSearch(`${organicKeyword} ${city} UT`, 10, 1);
          // An empty pack is a finished check. A missing pack field is not.
          if (Array.isArray(page1.localPack)) {
            packItems = page1.localPack;
            packChecked = true;
          }
          organicPages.push(page1.items);
        }
        if (take()) {
          const page2 = await cachedSearch(`${organicKeyword} ${city} UT`, 10, 2);
          organicPages.push(page2.items);
        }
        for (const keyword of mapsKeywords) {
          if (!take()) {
            mapsByKeyword.push({ keyword, items: null });
            continue;
          }
          mapsByKeyword.push({ keyword, items: await cachedMaps(`${keyword} ${city} UT`) });
        }
      } catch {
        // A failed ranking check does not save the listing. See skipVisibleListing.
      }
      return { organicKeyword, packItems, packChecked, mapsByKeyword, organicPages };
    })();
    rankingCache.set(key, hit);
    return hit;
  };

  const evaluate = async (c: Candidate): Promise<void> => {
    detailsUsed++;
    let det: PlaceDetailsResult | null;
    try {
      det = await fetchPlaceDetails(c.placeId, 10_000, true);
    } catch (e) {
      detailsFailed++;
      detailsError ||= e instanceof Error ? e.message : String(e);
      return;
    }
    if (!det) return;
    const phone = det.formatted_phone_number?.trim();
    if (!phone) return;

    const name = (det.name || "Unknown").trim();
    const placeId = det.place_id || c.placeId;
    if (isBlockedTestBusiness(name, placeId)) return;
    if (knownPlaceIds.has(placeId)) return;

    const listingSkip = screenWeakPresenceListing(det, c.query);
    if (listingSkip) return skip(listingSkip);

    try {
      const siblings = await cachedCompanyListings(name, placeId);
      const companySkip = companyReviewSkip(det, siblings);
      if (companySkip) return skip(companySkip);
    } catch {
      // A failed company lookup cannot confirm the other listings are thin.
      return;
    }

    const profile = placeDetailsToProfile(det, { maps_query: c.query });
    const website = realWebsite(profile.website);
    const listedHost = website ? hostnameFromUrl(website) : null;
    if (listedHost) {
      if (seenHosts.has(listedHost)) return;
      seenHosts.add(listedHost);
    }

    let searchedSite = website;
    let host = listedHost;
    if (website) {
      const site = await checkWebsite(website);
      if (site.skip === "chain" || site.skip === "lead_gen" || site.skip === "closed") return skip(site.skip);
      searchedSite = site.movedTo ?? website;
      host = hostnameFromUrl(searchedSite);
      if (host && listedHost && host !== listedHost) {
        if (seenHosts.has(host)) return;
        seenHosts.add(host);
      }
    }
    if (!searchedSite) return skip("no_website");
    if (searchChecks >= MAX_SEARCH_CHECKS || serpError || Date.now() >= deadline) return;

    searchChecks++;
    const shortName = searchName(name);
    const city = cityForListing(profile.address, c.query);
    let branded: SerpHit[] = [];
    const organic = await organicFootprint({
      website: searchedSite,
      businessName: shortName,
      city: cityHintFromAddressOrQuery(profile.address, c.query),
      categoryQuery: `${keywordsForQuery(c.query)[0]} ${city} UT`,
      search: (q, num) => cachedSearch(q, num, 1),
      onBrandedResults: (items) => {
        branded = items;
      },
    });

    if (organic.skipped) {
      serpError ||= organic.reason || "unknown";
      return;
    }
    if (searchSaysClosed(branded, shortName, host)) return skip("closed");

    const ranking = await rankingFor(city, c.query);
    const inMapsPack = ranking.packChecked
      ? ranking.packItems!.some((item) =>
          matchesMapsItem({ name, phone, website: searchedSite, place_id: placeId }, item),
        )
      : null;
    const visibleSkip = skipVisibleListing({
      inMapsPack,
      ownSiteOrganicRank: searchedSite ? (organic.category_own_rank ?? null) : null,
      organicPageChecked: Boolean(organic.category_query) && organic.category_result_count != null,
    });
    if (visibleSkip) return skip(visibleSkip);
    const scored = await scoreWeakPresence({
      name,
      phone,
      website: searchedSite,
      address: profile.address,
      placeId,
      reviewCount: profile.review_count,
      rating: profile.rating,
      city,
      packItems: ranking.packItems,
      mapsByKeyword: ranking.mapsByKeyword,
      organicPages: ranking.organicPages,
      organicKeyword: ranking.organicKeyword,
    });
    if (!hasTechnicalWebsiteProblem(scored.failing_signals)) return skip("healthy_site");
    if (knownPlaceIds.has(placeId)) return;

    const packages = listServicePackageGaps(profile, organic).filter((p) => p.id !== "gbp_category_fix");
    const reasons = scored.failing_signals.slice(0, 3).map((s) => s.evidence);
    const fit: LeadFit = {
      score: scored.weakness_score,
      reasons: reasons.length ? reasons : ["weak online presence"],
    };
    ranked.push({
      name,
      phone,
      placeId,
      query: c.query,
      profile: {
        ...profile,
        website: searchedSite,
        organic,
        hunter_fit: fit,
        weakness_score: scored.weakness_score,
        weakness_signals: scored.failing_signals,
        service_packages: packages.map((p) => p.id),
      },
      fit,
      organic,
      packages,
      weakness: scored.weakness_score,
      reviews: profile.review_count ?? 0,
      signals: scored.failing_signals,
    });
    knownPlaceIds.add(placeId);
  };

  const more = () =>
    ranked.length < wanted && detailsUsed < MAX_DETAILS && searchChecks < MAX_SEARCH_CHECKS && !serpError && Date.now() < deadline;

  const hunt = async () => {
    for (let i = 0; i < queries.length && more(); i += QUERIES_PER_ROUND) {
      // Extras only come from searches already paid for.
      if (ranked.length >= target) break;
      const round = queries.slice(i, i + QUERIES_PER_ROUND);
      const found = await Promise.all(round.map((q) => textSearch(key, q)));
      lastSearched = round[round.length - 1]!;

      const lists = found.map((results, r) => {
        const query = round[r]!;
        const list: Candidate[] = [];
        for (const hit of results) {
          if (!hit.place_id || seen.has(hit.place_id)) continue;
          if (knownPlaceIds.has(hit.place_id)) continue;
          if (isBlockedTestBusiness(hit.name || "", hit.place_id)) continue;
          seen.add(hit.place_id);
          const early = screenWeakPresenceHit(hit, query);
          if (early) skip(early);
          else list.push({ placeId: hit.place_id, query, reviews: hit.user_ratings_total ?? 0 });
        }
        return list.sort((x, y) => x.reviews - y.reviews);
      });
      // Alternate between trades.
      const candidates: Candidate[] = [];
      for (let n = 0; lists.some((l) => n < l.length); n++) {
        for (const l of lists) if (l[n]) candidates.push(l[n]!);
      }

      let next = 0;
      const worker = async () => {
        while (next < candidates.length && more()) await evaluate(candidates[next++]!);
      };
      await Promise.all(Array.from({ length: PARALLEL_CANDIDATES }, worker));
    }
  };

  let placesError = "";
  await beforeDeadline(
    hunt().catch((e) => {
      placesError = e instanceof Error ? e.message : String(e);
    }),
    deadline,
    undefined,
  );
  const outOfTime = Date.now() >= deadline;

  // Keep whatever was found before a failure or the deadline.
  const winners = rankWeakestFirst(ranked).slice(0, target);
  if (!winners.length && serpError) {
    return { ok: false, error: `SERP failed mid-run (${serpError}). Fix Serper, then re-run.` };
  }
  if (!winners.length && placesError) {
    return { ok: false, error: `Places search failed: ${placesError}` };
  }
  if (!winners.length && detailsFailed && detailsFailed === detailsUsed) {
    return { ok: false, error: `Places details failed: ${detailsError}` };
  }
  console.info("[hunter] skipped", JSON.stringify(skipped));

  let posted = 0;
  let saveError = "";
  const contactDeadline = Date.now() + 12_000;
  // The queue shows the newest first, so save the weakest listing last.
  for (const w of [...winners].reverse()) {
    const website = w.profile.website;
    const mapsUrl = w.profile.maps_url;
    const rating = w.profile.rating;
    const reviews = w.profile.review_count ?? 0;
    const topFinding = w.signals[0]?.evidence;
    let contact: PublicContact | null = null;
    if (Date.now() < contactDeadline) {
      try {
        contact = await beforeDeadline(
          lookupPublicContact({
            businessName: w.name,
            listingPhone: w.phone,
            website,
            city: cityForListing(w.profile.address, w.query),
            brandedLinks: w.organic.branded_top_links,
            search: (q, num) => cachedSearch(q, num, 1),
          }),
          contactDeadline,
          null,
        );
      } catch {
        contact = null;
      }
    }
    const leadPhone = contact?.directPhone || w.phone;
    const roleLabel = contact ? contactRoleLabel(contact.role) : null;

    const saved = await saveLead({
      name: contact?.name ?? w.name,
      company: w.name,
      phone: leadPhone,
      source: "hunter_weak_presence",
      external_id: `google_place:${w.placeId}`,
      notes: [
        `Weakness: ${w.weakness}/100 (${w.fit.reasons.join(", ")})`,
        topFinding ? `Finding: ${topFinding}` : null,
        formatPackageNotes(w.packages),
        `Reviews: ${reviews} · Rating: ${rating ?? "n/a"}`,
        website ? `Website: ${website}` : "Website: no",
        formatOrganicNotes(w.organic),
        mapsUrl ? `Maps: ${mapsUrl}` : null,
        `Maps query: ${w.query}`,
        w.profile.address ? `Address: ${w.profile.address}` : null,
        contact && roleLabel ? `Contact: ${contact.name} (${roleLabel})` : null,
        contact?.directPhone ? `Direct phone: ${contact.directPhone}` : null,
        contact?.directPhone ? `Listing phone: ${w.phone}` : null,
        contact?.sourceUrl ? `Contact source: ${contact.sourceUrl}` : null,
        "Pipeline: outbound-crm weak-presence Leadfinder",
      ]
        .filter(Boolean)
        .join(" · "),
      profile: {
        ...w.profile,
        hunter_resume_after: lastSearched,
        ...(contact
          ? {
              contact_name: contact.name,
              contact_role: contact.role,
              contact_source: contact.sourceUrl,
              listing_phone: w.phone,
            }
          : {}),
      },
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
        ? "Hunter ran out of time before finding a lead. Nobody was saved. Try again in a moment."
        : "Hunter saved nobody. No listing passed the weak-lead filters.",
    };
  }

  if (posted < target) {
    return {
      ok: true,
      mode: "places",
      posted,
      message: `Added ${posted} new lead${posted === 1 ? "" : "s"} to the queue. Fewer than ${target} listings had a technical website problem.`,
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

/** Prefer live Places Leadfinder; fall back to fixtures. */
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
