/**
 * Turns a CRM audit report (contract v1) plus the CRM's own search checks into
 * prioritized talking points. Safe to import from client components.
 */
import { hasOnlyGenericTypes } from "@/lib/lead-location";
import type { LeadOrganicProfile, PreCallGap } from "@/lib/lead-profile";

export type AuditTone = "good" | "gap" | "unknown" | "not_applicable";
export type AuditPriority = "high" | "medium" | "low";
export type AuditGroupId = "website" | "listing" | "search" | "seo" | "marketing" | "ai_search" | "other";

export type AuditFinding = {
  id?: string;
  category?: string;
  tone?: string;
  priority?: string;
  title: string;
  detail?: string;
  evidence?: string;
  sourceUrl?: string | null;
};

export type CrmAuditReport = {
  id: string;
  createdAt: string;
  kind: "crm_audit";
  version?: number;
  input?: { businessName?: string; website?: string; city?: string };
  summary?: { gapCount?: number };
  gaps: AuditFinding[];
  website?: {
    presence?: string;
    source?: string | null;
    profile?: { platform?: string; url?: string } | null;
    pagesChecked?: string[];
    renderMode?: string;
    finalUrl?: string;
    emails?: string[];
    findings?: AuditFinding[];
  };
  maps?: {
    available?: boolean;
    source?: string;
    listingFound?: boolean | null;
    name?: string;
    address?: string;
    category?: string;
    hasHours?: boolean | null;
    hours?: string[];
    rating?: number;
    reviewCount?: number;
    photoCount?: number;
    businessStatus?: string;
    fetchedAt?: string;
    mapsUrl?: string;
    nameMatch?: boolean | null;
    reviews?: { author?: string; rating?: number; text?: string }[];
    findings?: AuditFinding[];
  };
  aeo?: { applicable?: boolean; findings?: AuditFinding[] };
};

export type AuditItem = {
  id: string;
  group: AuditGroupId;
  priority: AuditPriority;
  title: string;
  detail: string;
  evidence: string;
  sourceUrl: string | null;
  /** Whether this is solid enough to lead a call with. */
  openerSafe: boolean;
};

export type AuditFact = { label: string; value: string; url?: string | null };

/** Stored at `profile.crm_audit`. */
export type AuditView = {
  reportId: string;
  checkedAt: string;
  businessName: string;
  city: string | null;
  website: string | null;
  websiteLabel: string;
  manualWebsite: string | null;
  issues: AuditItem[];
  openerId: string | null;
  unverified: AuditItem[];
  working: AuditItem[];
  notApplicable: AuditItem[];
  warnings: string[];
  facts: AuditFact[];
  searchResults: string[];
  services: string[];
  /** True when the audit found no website of their own. */
  noOwnWebsite?: boolean;
  reviews: { author: string | null; rating: number | null; text: string }[];
};

export const AUDIT_GROUPS: Record<AuditGroupId, string> = {
  website: "Website",
  listing: "Google listing",
  search: "Showing up in Google search",
  seo: "SEO setup",
  marketing: "Getting and tracking leads",
  ai_search: "AI search",
  other: "Other",
};

const PRIORITY_ORDER: Record<AuditPriority, number> = { high: 0, medium: 1, low: 2 };

/** Real but soft signals, or ones a single automated check can get wrong. */
const NOT_FOR_OPENER = new Set([
  "listing_found",
  "listing_status",
  "listing_category",
  "listing_address",
  "seo_sitemap",
  "seo_canonical",
  "seo_schema",
  "marketing_analytics",
  "marketing_reviews",
]);

const SERVICES: [RegExp, string][] = [
  [/^website_presence$/, "New website"],
  [/^website_/, "Website fixes"],
  [/^listing_(reviews|rating)$/, "Review generation and replies"],
  [/^listing_photos$/, "Listing photos"],
  [/^listing_(hours|phone|website|phone_match|category)$/, "Google Business Profile cleanup"],
  [/^(seo_|search_)/, "Local SEO"],
  [/^marketing_/, "Lead capture and tracking"],
  [/^ai_/, "AI search setup"],
];

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const arr = <T>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function safeUrl(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function hostOf(v: unknown): string | null {
  const u = safeUrl(v);
  return u ? new URL(u).hostname.replace(/^www\./i, "").toLowerCase() : null;
}

export function isCrmAuditReport(v: unknown): v is CrmAuditReport {
  return (
    isObj(v) &&
    v.kind === "crm_audit" &&
    typeof v.id === "string" &&
    typeof v.createdAt === "string" &&
    Array.isArray(v.gaps)
  );
}

export function readAuditView(v: unknown): AuditView | null {
  return isObj(v) && typeof v.reportId === "string" && Array.isArray(v.issues) ? (v as unknown as AuditView) : null;
}

/** Gaps from a report saved by the public Instant Audit form. */
export function publicAuditGaps(v: unknown): { title: string; detail: string }[] | null {
  if (!isObj(v) || v.kind === "crm_audit" || !Array.isArray(v.gaps)) return null;
  return v.gaps
    .filter((g): g is AuditFinding => isObj(g) && g.tone === "gap" && Boolean(str(g.title)))
    .map((g) => ({ title: str(g.title), detail: str(g.detail) }));
}

export function issueCountLabel(n: number): string {
  return n === 0 ? "No clear issues" : `${n} issue${n === 1 ? "" : "s"}`;
}

function toneOf(f: AuditFinding): AuditTone {
  return f.tone === "good" || f.tone === "gap" || f.tone === "not_applicable" ? f.tone : "unknown";
}

function day(iso: string | null | undefined): string {
  return str(iso).slice(0, 10) || "an unknown date";
}

function googleSearchUrl(q: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

const THIRD_PARTY =
  /(^|\.)(yelp|facebook|instagram|mapquest|yahoo|nextdoor|bbb|angi|angieslist|homeadvisor|thumbtack|yellowpages|linkedin|manta|chamberofcommerce|buildzoom|houzz|porch|google|tiktok|youtube|x|twitter|wanderboat|birdeye|superpages|dexknows|bizapedia|opencorporates|qualitybusinessawards|expertise|threebestrated|bestprosintown|cylex|hotfrog|merchantcircle|alignable|zoominfo|dnb|buzzfile|fixr|networx|bark|groupon|local|foursquare|apple|bing|wikipedia|reddit|pinterest|indeed|glassdoor|ksl|buildzoom|trustpilot|nicelocal|showmelocal|brownbook|storeboard|find-us-here|allbiz|citysquares|ezlocal|n49|iglobal|yellowbook|chamber|cybo|yably|wheree)\.(com|org|ai)$/;

/** A domain in the search results that looks like it belongs to this business. */
function likelyOwnDomain(links: string[], businessName: string): string | null {
  const token = businessName
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .find((t) => t.length >= 4 && t !== "the");
  if (!token) return null;
  for (const link of links) {
    const host = hostOf(link);
    if (!host || THIRD_PARTY.test(host)) continue;
    if (host.split(".").slice(0, -1).join("").replace(/-/g, "").includes(token)) return host;
  }
  return null;
}

type SearchCheck = { tone: AuditTone; item: AuditItem };

function searchChecks(organic: LeadOrganicProfile | null | undefined, hasOwnSite: boolean): SearchCheck[] {
  if (!organic) return [];
  const make = (
    tone: AuditTone,
    id: string,
    priority: AuditPriority,
    title: string,
    detail: string,
    evidence: string,
    query?: string,
  ): SearchCheck => ({
    tone,
    item: {
      id,
      group: "search",
      priority,
      title,
      detail,
      evidence,
      sourceUrl: query ? googleSearchUrl(query) : null,
      // One automated search snapshot, without the map results, is too soft to open with.
      openerSafe: false,
    },
  });

  if (organic.skipped) {
    return [make("unknown", "search_unavailable", "low", "Google search rankings", "", "The search check didn't finish on this run.")];
  }

  const out: SearchCheck[] = [];
  const when = day(organic.fetched_at);
  const caveat = " Rankings vary by location, and this check covers regular results only, not the map listings.";

  const cq = str(organic.category_query);
  if (cq) {
    const n = organic.category_result_count ?? 0;
    const rank = hasOwnSite ? organic.category_own_rank : organic.category_rank;
    if (n < 5) {
      out.push(make("unknown", "search_category", "low", "Ranking for their service", "", `The search for "${cq}" returned too few results to judge.`, cq));
    } else if (rank) {
      out.push(make("good", "search_category", "low", "Shows up when people search for their service", "", `${hasOwnSite ? "Their website" : "A page about them"} ranked #${rank} for "${cq}" on ${when}.`, cq));
    } else if (hasOwnSite) {
      out.push(make("gap", "search_category", "medium", "Website doesn't show on page one for their service", "People searching for this service nearby are finding competitors first. Service and city pages usually help.", `Their website wasn't in the top ${n} results for "${cq}" on ${when}.${caveat}`, cq));
    } else {
      out.push(make("gap", "search_category", "low", "Not found on page one for their service", "Without a website, they depend on the map listings and directories to be found.", `No page naming them appeared in the top ${n} results for "${cq}" on ${when}.${caveat}`, cq));
    }
  }

  const bq = str(organic.branded_query);
  if (bq) {
    const n = organic.branded_result_count ?? 0;
    const links = arr(organic.branded_top_links);
    const anyRank = organic.branded_rank ?? null;
    const anyHost = anyRank ? hostOf(links[anyRank - 1]) : null;
    if (n === 0) {
      out.push(make("unknown", "search_brand", "low", "Search for their business name", "", `The search for ${bq} returned no results.`, bq));
    } else if (hasOwnSite) {
      const own = organic.branded_own_rank ?? null;
      if (own === 1) {
        out.push(make("good", "search_brand", "low", "Their website comes up first for their name", "", `Ranked #1 for ${bq} on ${when}.`, bq));
      } else if (own) {
        out.push(make("gap", "search_brand", "low", "Other sites outrank them for their own name", "Customers looking them up by name see someone else's page first.", `Their website ranked #${own} for ${bq} on ${when}.`, bq));
      } else {
        out.push(make("gap", "search_brand", "medium", "Their website doesn't come up for their own name", "Even people who already know the business may not reach its website.", `Their website wasn't in the top ${n} results for ${bq} on ${when}.${anyHost ? ` ${anyHost} ranked #${anyRank} instead.` : ""}`, bq));
      }
    } else if (anyRank && anyHost) {
      out.push(
        THIRD_PARTY.test(anyHost)
          ? make("gap", "search_brand", "low", "Directories control what people see for their name", "Searches for the business land on third-party pages, which often list competitors too.", `The first result about them for ${bq} on ${when} was ${anyHost} (#${anyRank}).`, bq)
          : make("unknown", "search_brand", "low", "Possible website found in search", "Check whether this site is theirs. If it is, enter it above and rerun the audit.", `${anyHost} ranked #${anyRank} for ${bq} on ${when}.`, bq),
      );
    } else {
      out.push(make("gap", "search_brand", "low", "Hard to find by business name", "People who hear about them and search the name may not find them.", `No clear match in the top ${n} results for ${bq} on ${when}.`, bq));
    }
  }

  const siteN = organic.site_total_results;
  if (hasOwnSite && organic.hostname && typeof siteN === "number" && siteN <= 3) {
    out.push(make("unknown", "search_index", "low", "Possibly few pages in Google", "Check this in Google before bringing it up. Automated page counts are often too low.", `An automated site:${organic.hostname} search estimated ${siteN} page${siteN === 1 ? "" : "s"} on ${when}.`, `site:${organic.hostname}`));
  }
  return out;
}

export type BuildAuditViewInput = {
  report: CrmAuditReport;
  businessName: string;
  organic?: LeadOrganicProfile | null;
  types?: string[] | null;
  manualWebsite?: string | null;
  warnings?: string[];
  now?: Date;
};

const STALE_MS = 30 * 24 * 60 * 60 * 1000;

export function buildAuditView(input: BuildAuditViewInput): AuditView {
  const { report } = input;
  const now = input.now ?? new Date();
  const site = report.website ?? {};
  const maps = report.maps ?? {};
  const presence = str(site.presence);
  const hasOwnSite = presence === "audited" || presence === "unreadable";
  const warnings = [...(input.warnings ?? [])];

  const closed = maps.businessStatus === "CLOSED_PERMANENTLY" || maps.businessStatus === "CLOSED_TEMPORARILY";
  if (closed) {
    warnings.push(`Google marks this business as ${maps.businessStatus === "CLOSED_PERMANENTLY" ? "permanently" : "temporarily"} closed. Confirm it's operating before you pitch.`);
  }
  const mismatch = maps.nameMatch === false;
  if (mismatch) {
    warnings.push(`The Google listing found ("${str(maps.name) || "unnamed"}") may be a different business. Check it before using listing details.`);
  }
  const fetched = Date.parse(str(maps.fetchedAt));
  const stale = Number.isFinite(fetched) && now.getTime() - fetched > STALE_MS;
  if (stale) warnings.push(`The Google listing details are from ${day(maps.fetchedAt)}. Confirm them before relying on them.`);

  const noOwnWebsite = presence === "none" || presence === "profile_only";
  // "none" also covers leads where nobody confirmed that a website is missing.
  const confirmedNoSite =
    presence === "profile_only" ||
    (presence === "none" && [...arr(report.gaps), ...arr(site.findings)].some((f) => isObj(f) && f.id === "website_presence" && f.tone === "gap"));
  if (presence === "unreadable") {
    warnings.push(`Couldn't read ${hostOf(report.input?.website) ?? "their website"}, so website and SEO checks were skipped. Open it in a browser before the call.`);
  }
  const o = input.organic;
  const candidate =
    noOwnWebsite && o && !o.skipped
      ? likelyOwnDomain(arr(o.branded_top_links), str(report.input?.businessName) || input.businessName)
      : null;
  if (candidate) {
    warnings.push(`They may have a website at ${candidate}. Check it before saying they don't have one. If it's theirs, enter it above and rerun the audit.`);
  }
  const partialRender = presence === "audited" && site.renderMode === "raw-fallback";
  if (partialRender) {
    warnings.push("Their website loads its content with JavaScript and couldn't be fully read, so some website checks were skipped. Rerun the audit to try again.");
  }
  // Anything concluded from a doubtful listing is doubtful too.
  const siteFromListing = noOwnWebsite || site.source === "listing";

  const issues: AuditItem[] = [];
  const unverified: AuditItem[] = [];
  const working: AuditItem[] = [];
  const notApplicable: AuditItem[] = [];
  const seen = new Set<string>();

  const add = (tone: AuditTone, item: AuditItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    (tone === "gap" ? issues : tone === "good" ? working : tone === "not_applicable" ? notApplicable : unverified).push(item);
  };

  const sections: [AuditFinding[], AuditGroupId][] = [
    [arr(report.gaps), "other"],
    [arr(site.findings), "website"],
    [arr(maps.findings), "listing"],
    [arr(report.aeo?.findings), "ai_search"],
  ];
  for (const [list, fallback] of sections) {
    for (const f of list) {
      if (!isObj(f) || !str(f.title)) continue;
      const id = str(f.id) || `${fallback}_${str(f.title).toLowerCase()}`;
      const group = (Object.prototype.hasOwnProperty.call(AUDIT_GROUPS, str(f.category)) ? f.category : fallback) as AuditGroupId;
      const priority: AuditPriority = f.priority === "high" || f.priority === "medium" ? f.priority : "low";
      const evidence = str(f.evidence);
      let tone = toneOf(f);
      // Legacy Places types can't prove a wrong category for many trades.
      if (tone === "gap" && id === "listing_category" && maps.source === "snapshot" && hasOnlyGenericTypes(input.types)) {
        tone = "unknown";
      }
      if (tone === "gap" && !evidence) tone = "unknown";
      const fromListing = group === "listing" || id === "website_presence" || siteFromListing;
      const shakyListing = (fromListing && (mismatch || stale)) || (Boolean(candidate) && id === "website_presence");
      add(tone, {
        id,
        group,
        priority,
        title: str(f.title),
        detail: str(f.detail),
        evidence: evidence || "No supporting detail was returned.",
        sourceUrl: safeUrl(f.sourceUrl),
        openerSafe:
          tone === "gap" &&
          priority !== "low" &&
          group !== "ai_search" &&
          group !== "other" &&
          !NOT_FOR_OPENER.has(id) &&
          !shakyListing &&
          !(partialRender && (group === "seo" || group === "marketing" || id === "listing_phone_match")) &&
          !closed,
      });
    }
  }
  for (const c of searchChecks(input.organic, hasOwnSite)) {
    // Without a confirmed answer on the website, a missing result proves little.
    if (!hasOwnSite && !confirmedNoSite && c.tone === "gap") {
      add("unknown", { ...c.item, detail: "Find out whether they have a website before judging this." });
    } else add(c.tone, c.item);
  }

  // Stable sort keeps the service's order within each priority.
  issues.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
  const opener = issues.find((i) => i.openerSafe) ?? null;

  const website = safeUrl(site.finalUrl) ?? safeUrl(report.input?.website);
  const platform = str(site.profile?.platform);
  const websiteLabel =
    presence === "audited"
      ? (hostOf(website) ?? "Website checked")
      : presence === "unreadable"
        ? `${hostOf(website) ?? "Website"} (couldn't be checked)`
        : presence === "profile_only"
          ? `No website of their own, only ${platform ? `a ${platform} page` : "a profile page"}`
          : presence === "none"
            ? (confirmedNoSite ? "No website" : "No website on file")
            : "Website status unknown";

  const facts: AuditFact[] = [];
  const fact = (label: string, value: string, url?: string | null) => {
    if (value) facts.push({ label, value, url: url ?? null });
  };
  if (maps.listingFound) {
    fact("Google listing", str(maps.name) || "Found", safeUrl(maps.mapsUrl));
    fact("Category", str(maps.category));
    fact("Address", str(maps.address));
    if (typeof maps.reviewCount === "number") {
      fact("Reviews", `${maps.reviewCount}${maps.rating ? ` (${maps.rating} stars)` : ""}`);
    }
    if (typeof maps.photoCount === "number") fact("Photos", maps.photoCount >= 10 ? "10 or more" : String(maps.photoCount));
    const hours = arr(maps.hours).map(str).filter(Boolean);
    fact("Hours", hours.length ? hours.join("; ") : maps.hasHours === true ? "Listed" : maps.hasHours === false ? "None listed" : "");
    fact("Listing data", `${maps.source === "snapshot" ? "Google Places, exact listing" : "Matched by search"}${maps.fetchedAt ? `, ${day(maps.fetchedAt)}` : ""}`);
  } else {
    fact("Google listing", maps.listingFound === false ? "No matching listing found" : "Couldn't be checked");
  }
  const pages = arr(site.pagesChecked).map(safeUrl).filter((p): p is string => Boolean(p));
  fact("Pages checked", pages.join(", "));
  if (site.renderMode === "rendered") fact("How the site was read", "In a browser, after its JavaScript loaded");
  if (partialRender) fact("How the site was read", "Partly. Its JavaScript content didn't load");
  fact("Email on website", arr(site.emails).map(str).filter(Boolean).slice(0, 3).join(", "));
  if (o && !o.skipped) {
    const rankText = (own: number | null | undefined, any: number | null | undefined, n: number | undefined) => {
      if (!n) return "no results";
      if (hasOwnSite) return own ? `website #${own}` : `website not in top ${n}`;
      return any ? `mentioned at #${any}` : `not in top ${n}`;
    };
    if (o.category_query) fact("Service search", `"${o.category_query}": ${rankText(o.category_own_rank, o.category_rank, o.category_result_count)}`, googleSearchUrl(o.category_query));
    if (o.branded_query) fact("Name search", `${o.branded_query}: ${rankText(o.branded_own_rank, o.branded_rank, o.branded_result_count)}`, googleSearchUrl(o.branded_query));
  }

  const services: string[] = [];
  for (const i of issues) {
    const s = SERVICES.find(([re]) => re.test(i.id))?.[1];
    if (s && !services.includes(s)) services.push(s);
  }

  return {
    reportId: report.id,
    checkedAt: report.createdAt,
    businessName: str(report.input?.businessName) || input.businessName,
    city: str(report.input?.city) || null,
    website,
    websiteLabel,
    manualWebsite: input.manualWebsite ?? null,
    issues,
    openerId: opener?.id ?? null,
    unverified,
    working,
    notApplicable,
    warnings,
    facts,
    searchResults: o && !o.skipped ? arr(o.branded_top_links).map(safeUrl).filter((u): u is string => Boolean(u)).slice(0, 8) : [],
    services,
    noOwnWebsite,
    reviews: arr(maps.reviews)
      .filter((r) => isObj(r) && str(r.text))
      .slice(0, 3)
      .map((r) => ({ author: str(r.author) || null, rating: typeof r.rating === "number" ? r.rating : null, text: str(r.text) })),
  };
}

/** Groups ordered by their most important issue. */
export function groupIssues(issues: AuditItem[]): { id: AuditGroupId; label: string; items: AuditItem[] }[] {
  const groups = new Map<AuditGroupId, AuditItem[]>();
  for (const i of issues) groups.set(i.group, [...(groups.get(i.group) ?? []), i]);
  return Array.from(groups, ([id, items]) => ({ id, label: AUDIT_GROUPS[id] ?? AUDIT_GROUPS.other, items }));
}

/** Up to four talking points. The first is the opener only when `view.openerId` is set. */
export function talkingPoints(view: AuditView): AuditItem[] {
  const opener = view.issues.find((i) => i.id === view.openerId);
  const rest = view.issues.filter((i) => i !== opener && i.id !== "listing_status");
  const solid = rest.filter((i) => i.priority !== "low");
  const picked = [...(opener ? [opener] : []), ...solid];
  return (picked.length ? picked : rest).slice(0, 4);
}

/** First thing to ask on a call, worded as in the Sales Demo Script. */
export const CALL_OPENER = "Is now a good time to talk about your website?";

export const NEUTRAL_OPENER =
  "No issue is solid enough to lead with. Open by asking how new customers usually find them.";

export function callTrackGaps(view: AuditView): PreCallGap[] {
  return talkingPoints(view).map((i) => ({
    id: i.id,
    severity: i.priority === "high" ? "critical" : i.priority === "medium" ? "warning" : "info",
    title: i.title,
    talk_track: [i.detail, `Evidence: ${i.evidence}`].filter(Boolean).join(" "),
  }));
}

export function auditNotes(view: AuditView): string {
  const lines = [`Audit for ${view.businessName} (${day(view.checkedAt)}): ${issueCountLabel(view.issues.length)}`, `Website: ${view.websiteLabel}`];
  for (const w of view.warnings) lines.push(`Heads up: ${w}`);
  const opener = view.issues.find((i) => i.id === view.openerId);
  lines.push("", opener ? `Open with: ${opener.title}` : NEUTRAL_OPENER);
  for (const g of groupIssues(view.issues)) {
    lines.push("", `${g.label}:`);
    for (const i of g.items) lines.push(`- [${i.priority}] ${i.title}. ${i.evidence}`);
  }
  if (view.services.length) lines.push("", `Services to offer: ${view.services.join(", ")}`);
  return lines.join("\n");
}
