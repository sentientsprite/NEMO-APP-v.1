/**
 * Organic SERP footprint for Hunter and audits.
 * Primary: Serper (SERPER_API_KEY). Fallback: SerpAPI (SERPAPI_API_KEY).
 * Google Custom Search JSON API is abandoned (closed to new customers).
 */
import { leadLocation } from "@/lib/lead-location";

export type SerpHit = { link: string; title: string; snippet?: string; displayLink?: string };

export type SerpSearchResult = {
  totalResults: number;
  items: SerpHit[];
  provider: "serper" | "serpapi";
  /** Local 3-pack / Maps places when the provider returned them. */
  localPack?: Array<{
    title?: string;
    address?: string;
    phoneNumber?: string;
    website?: string;
    placeId?: string;
    cid?: string;
  }>;
};

export type OrganicFootprint = {
  skipped: boolean;
  reason?: string;
  provider?: "serper" | "serpapi";
  hostname?: string | null;
  site_query?: string;
  site_total_results?: number | null;
  branded_query?: string;
  branded_hit?: boolean | null;
  branded_rank?: number | null;
  branded_top_links?: string[];
  /** Trade + city (or Maps) query — do they show in organic for the service category? */
  category_query?: string;
  category_hit?: boolean | null;
  category_rank?: number | null;
  /** Rank of the business's own domain, ignoring directory and social pages. */
  branded_own_rank?: number | null;
  category_own_rank?: number | null;
  /** Number of organic results actually returned. */
  branded_result_count?: number;
  category_result_count?: number;
  fetched_at?: string;
};

function serperKey(): string {
  return process.env.SERPER_API_KEY?.trim() || "";
}

function serpApiKey(): string {
  return process.env.SERPAPI_API_KEY?.trim() || "";
}

export function isOrganicSearchConfigured(): boolean {
  return Boolean(serperKey() || serpApiKey());
}

/** @deprecated use isOrganicSearchConfigured — kept for call-site compatibility */
export function isCustomSearchConfigured(): boolean {
  return isOrganicSearchConfigured();
}

/**
 * One cheap Serper/SerpAPI call to verify the key works.
 * Call once per Hunter run — do not call per candidate.
 */
export async function probeOrganicSearch(): Promise<{
  ok: boolean;
  configured: boolean;
  provider: "serper" | "serpapi" | null;
  error?: string;
}> {
  if (!isOrganicSearchConfigured()) {
    return { ok: false, configured: false, provider: null, error: "SERPER_API_KEY (or SERPAPI_API_KEY) not set" };
  }
  const provider: "serper" | "serpapi" = serperKey() ? "serper" : "serpapi";
  try {
    const r = await serpSearch("site:example.com", 1);
    return { ok: true, configured: true, provider: r.provider };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, configured: true, provider, error: msg };
  }
}

export function hostnameFromUrl(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return null;
  }
}

/** City from "123 Main St, West Jordan, UT 84081, USA" or a Maps query. */
export function cityHintFromAddressOrQuery(
  address: string | null | undefined,
  mapsQuery: string | null | undefined,
): string {
  return leadLocation(address, mapsQuery)?.city ?? "Salt Lake City";
}

async function serperSearch(query: string, num = 5, page = 1): Promise<SerpSearchResult> {
  const key = serperKey();
  if (!key) throw new Error("SERPER_API_KEY not set");

  const res = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: {
      "X-API-KEY": key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ q: query, num: Math.min(10, Math.max(1, num)), page: Math.max(1, page) }),
    signal: AbortSignal.timeout(15_000),
  });

  const data = (await res.json()) as {
    message?: string;
    organic?: Array<{ link?: string; title?: string; snippet?: string; position?: number }>;
    places?: Array<{ title?: string; address?: string; phoneNumber?: string; website?: string; placeId?: string; cid?: string }>;
    searchInformation?: { totalResults?: string | number };
  };

  if (!res.ok) {
    throw new Error(`Serper: ${data.message || res.status}`);
  }

  const items: SerpHit[] = (data.organic ?? [])
    .filter((i) => i.link)
    .map((i) => ({
      link: i.link!,
      title: i.title || "",
      snippet: i.snippet || "",
      displayLink: hostnameFromUrl(i.link) || undefined,
    }));

  const raw = data.searchInformation?.totalResults;
  let totalResults =
    typeof raw === "number"
      ? raw
      : raw != null
        ? parseInt(String(raw).replace(/,/g, ""), 10) || 0
        : 0;
  // site: queries sometimes omit totalResults — use organic hit count as a floor.
  if (totalResults <= 0 && items.length > 0) totalResults = items.length;

  return { totalResults, items, provider: "serper", localPack: Array.isArray(data.places) ? data.places : [] };
}

async function serpApiSearch(query: string, num = 5, page = 1): Promise<SerpSearchResult> {
  const key = serpApiKey();
  if (!key) throw new Error("SERPAPI_API_KEY not set");

  const u = new URL("https://serpapi.com/search.json");
  u.searchParams.set("engine", "google");
  u.searchParams.set("q", query);
  u.searchParams.set("num", String(Math.min(10, Math.max(1, num))));
  u.searchParams.set("start", String(Math.max(0, (Math.max(1, page) - 1) * 10)));
  u.searchParams.set("api_key", key);

  const res = await fetch(u, { signal: AbortSignal.timeout(20_000) });
  const data = (await res.json()) as {
    error?: string;
    organic_results?: Array<{ link?: string; title?: string; snippet?: string; position?: number }>;
    search_information?: { total_results?: number | string };
  };

  if (!res.ok || data.error) {
    throw new Error(`SerpAPI: ${data.error || res.status}`);
  }

  const items: SerpHit[] = (data.organic_results ?? [])
    .filter((i) => i.link)
    .map((i) => ({
      link: i.link!,
      title: i.title || "",
      snippet: i.snippet || "",
      displayLink: hostnameFromUrl(i.link) || undefined,
    }));

  const raw = data.search_information?.total_results;
  let totalResults =
    typeof raw === "number"
      ? raw
      : raw != null
        ? parseInt(String(raw).replace(/,/g, ""), 10) || 0
        : 0;
  if (totalResults <= 0 && items.length > 0) totalResults = items.length;

  return { totalResults, items, provider: "serpapi" };
}

export async function serpSearch(query: string, num = 5, page = 1): Promise<SerpSearchResult> {
  if (serperKey()) return serperSearch(query, num, page);
  if (serpApiKey()) return serpApiSearch(query, num, page);
  throw new Error("No SERP key (set SERPER_API_KEY or SERPAPI_API_KEY)");
}

/** Google Maps top results for a trade + city. Used by weak-presence ranking. */
export async function mapsSearch(query: string): Promise<NonNullable<SerpSearchResult["localPack"]>> {
  if (serperKey()) {
    const res = await fetch("https://google.serper.dev/maps", {
      method: "POST",
      headers: { "X-API-KEY": serperKey(), "Content-Type": "application/json" },
      body: JSON.stringify({ q: query }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json()) as {
      message?: string;
      places?: NonNullable<SerpSearchResult["localPack"]>;
    };
    if (!res.ok) throw new Error(`Serper Maps: ${data.message || res.status}`);
    return Array.isArray(data.places) ? data.places.slice(0, 20) : [];
  }
  if (serpApiKey()) {
    const u = new URL("https://serpapi.com/search.json");
    u.searchParams.set("engine", "google_maps");
    u.searchParams.set("q", query);
    u.searchParams.set("api_key", serpApiKey());
    const res = await fetch(u, { signal: AbortSignal.timeout(20_000) });
    const data = (await res.json()) as {
      error?: string;
      local_results?: Array<{ title?: string; address?: string; phone?: string; website?: string; place_id?: string; data_cid?: string }>;
    };
    if (!res.ok || data.error) throw new Error(`SerpAPI Maps: ${data.error || res.status}`);
    return (data.local_results ?? []).slice(0, 20).map((row) => ({
      title: row.title,
      address: row.address,
      phoneNumber: row.phone,
      website: row.website,
      placeId: row.place_id,
      cid: row.data_cid,
    }));
  }
  throw new Error("No SERP key (set SERPER_API_KEY or SERPAPI_API_KEY)");
}

function rankBusinessInResults(
  items: SerpHit[],
  opts: { hostname: string | null; businessName: string },
): number | null {
  const hostname = opts.hostname;
  if (hostname) {
    for (let i = 0; i < items.length; i++) {
      const host = hostnameFromUrl(items[i]!.link);
      if (host && (host === hostname || host.endsWith(`.${hostname}`) || hostname.endsWith(`.${host}`))) {
        return i + 1;
      }
    }
  }
  const nameTokens = opts.businessName
    .toLowerCase()
    .replace(/"/g, "")
    .split(/\s+/)
    .filter((t) => t.length > 2)
    .slice(0, 3);
  if (!nameTokens.length) return null;
  for (let i = 0; i < items.length; i++) {
    const title = (items[i]!.title || "").toLowerCase();
    const link = (items[i]!.link || "").toLowerCase();
    if (nameTokens.every((t) => title.includes(t) || link.includes(t))) {
      return i + 1;
    }
  }
  return null;
}

function ownDomainRank(items: SerpHit[], hostname: string | null): number | null {
  if (!hostname) return null;
  const i = items.findIndex((item) => {
    const host = hostnameFromUrl(item.link);
    return Boolean(host && (host === hostname || host.endsWith(`.${hostname}`)));
  });
  return i < 0 ? null : i + 1;
}

export async function organicFootprint(input: {
  website?: string | null;
  businessName: string;
  city: string;
  /** Maps / trade query used to test category organic presence. */
  categoryQuery?: string | null;
  /** Search function, so a Hunter run can reuse repeated queries. */
  search?: (query: string, num?: number) => Promise<SerpSearchResult>;
  /** Receives the raw results of the name search. */
  onBrandedResults?: (items: SerpHit[]) => void;
}): Promise<OrganicFootprint> {
  const fetched_at = new Date().toISOString();
  const search = input.search ?? serpSearch;

  if (!isOrganicSearchConfigured()) {
    return {
      skipped: true,
      reason: "SERPER_API_KEY (or SERPAPI_API_KEY) not set",
      fetched_at,
    };
  }

  const hostname = hostnameFromUrl(input.website);
  const safeName = input.businessName.replace(/"/g, "").trim();
  const out: OrganicFootprint = {
    skipped: false,
    hostname,
    fetched_at,
  };

  try {
    if (hostname) {
      out.site_query = `site:${hostname}`;
      const site = await search(out.site_query, 5);
      out.site_total_results = site.totalResults;
      out.provider = site.provider;
    } else {
      out.site_total_results = null;
      out.site_query = undefined;
    }

    out.branded_query = `"${safeName}" ${input.city}`.trim();
    const branded = await search(out.branded_query, 8);
    out.provider = branded.provider;
    input.onBrandedResults?.(branded.items);
    out.branded_top_links = branded.items.map((i) => i.link);
    out.branded_rank = rankBusinessInResults(branded.items, {
      hostname,
      businessName: safeName,
    });
    out.branded_hit = out.branded_rank != null;
    out.branded_own_rank = ownDomainRank(branded.items, hostname);
    out.branded_result_count = branded.items.length;

    const categoryQuery = (input.categoryQuery || "").trim();
    if (categoryQuery) {
      out.category_query = categoryQuery;
      const category = await search(categoryQuery, 10);
      out.provider = category.provider;
      out.category_rank = rankBusinessInResults(category.items, {
        hostname,
        businessName: safeName,
      });
      out.category_hit = out.category_rank != null;
      out.category_own_rank = ownDomainRank(category.items, hostname);
      out.category_result_count = category.items.length;
    }
  } catch (e) {
    return {
      skipped: true,
      reason: e instanceof Error ? e.message : String(e),
      hostname,
      fetched_at,
    };
  }

  return out;
}
