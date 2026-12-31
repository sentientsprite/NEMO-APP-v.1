/**
 * Weak-presence scorer for Local Lead Lab Hunter.
 * Higher score = weaker online presence = better lead. Weights match
 * daniel-assistant PR 32 (`--score weak-presence`).
 */
import { hostnameFromUrl } from "@/lib/custom-search";
import { auditWebsite, normalizePhone, type WeakSignal } from "@/lib/hunter-site-audit";
import { locationFromQuery, leadLocation } from "@/lib/lead-location";

export const CATEGORY_CAPS: Record<string, number> = {
  map_visibility: 25,
  organic_visibility: 20,
  no_website: 35,
  nap: 20,
  sitemap: 10,
  website_infra: 20,
  reviews: 10,
};

export const TRADE_KEYWORDS: Record<string, readonly [string, string, string]> = {
  "cosmetic dentist": ["cosmetic dentist", "veneers", "teeth whitening"],
  orthodontist: ["orthodontist", "braces", "invisalign"],
  "personal injury": ["personal injury attorney", "car accident lawyer", "injury lawyer"],
  "family law": ["family law attorney", "divorce lawyer", "custody lawyer"],
  "med spa": ["med spa", "botox", "medical spa"],
  dermatologist: ["dermatologist", "dermatology", "skin doctor"],
  chiropractor: ["chiropractor", "chiropractic", "back pain chiropractor"],
  dentist: ["dentist", "dental implants", "emergency dentist"],
  hvac: ["furnace repair", "AC repair", "HVAC company"],
  plumbing: ["plumber", "water heater repair", "drain cleaning"],
  roofing: ["roofing contractor", "roof repair", "roof replacement"],
  electrician: ["electrician", "electrical repair", "emergency electrician"],
  concrete: ["concrete contractor", "concrete repair", "concrete driveway"],
  landscaping: ["landscaping", "lawn care", "landscape design"],
  "garage door": ["garage door repair", "garage door installation", "garage door company"],
  painting: ["painting contractor", "house painter", "interior painting"],
  fence: ["fence company", "fence installation", "fence repair"],
  pest: ["pest control", "exterminator", "pest control company"],
  tree: ["tree service", "tree removal", "arborist"],
  flooring: ["flooring contractor", "floor installation", "hardwood flooring"],
  remodeling: ["home remodeling", "kitchen remodeling", "bathroom remodeling"],
  window: ["window replacement", "window installation", "replacement windows"],
  "water damage": ["water damage restoration", "water damage repair", "flood cleanup"],
  gutter: ["gutter installation", "gutter repair", "gutter company"],
  drywall: ["drywall contractor", "drywall repair", "drywall installation"],
};

export type MapsPlace = {
  title?: string;
  address?: string;
  phoneNumber?: string;
  website?: string;
  placeId?: string;
  cid?: string;
};

export type OrganicItem = { link?: string; title?: string };

export type RankedSearch = {
  organic: OrganicItem[];
  localPack: MapsPlace[];
};

export type WeakPresenceScore = {
  weakness_score: number;
  category_scores: Record<string, number>;
  failing_signals: WeakSignal[];
  has_website: boolean;
};

export function tradeFromQuery(query: string): string {
  const q = query.toLowerCase();
  const keys = Object.keys(TRADE_KEYWORDS).sort((a, b) => b.length - a.length);
  return keys.find((k) => q.includes(k) || q.includes(k.replace(" ", ""))) ?? "hvac";
}

export function keywordsForQuery(query: string): readonly [string, string, string] {
  return TRADE_KEYWORDS[tradeFromQuery(query)] ?? TRADE_KEYWORDS.hvac!;
}

export function cityForListing(address: string | null | undefined, query: string): string {
  return leadLocation(address, query)?.city ?? locationFromQuery(query)?.city ?? "Salt Lake City";
}

function normName(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function matchesMapsItem(
  prospect: { name?: string | null; phone?: string | null; website?: string | null; place_id?: string | null },
  item: MapsPlace,
): boolean {
  if (prospect.place_id && item.placeId && prospect.place_id === item.placeId) return true;
  const name = normName(prospect.name);
  const itemName = normName(item.title);
  if (!name || !itemName || !(name === itemName || name.includes(itemName) || itemName.includes(name))) return false;
  const phone = normalizePhone(prospect.phone);
  const itemPhone = normalizePhone(item.phoneNumber);
  if (phone && itemPhone && phone === itemPhone) return true;
  const host = hostnameFromUrl(prospect.website);
  const itemHost = hostnameFromUrl(item.website);
  return Boolean(host && itemHost && host === itemHost);
}

function reviewSignals(reviews: number | null | undefined, rating: number | null | undefined): WeakSignal[] {
  const signals: WeakSignal[] = [];
  if (typeof reviews === "number" && reviews >= 0) {
    if (reviews < 20) signals.push({ code: "LOW_REVIEWS", category: "reviews", points: 6, evidence: `Only ${reviews} Google reviews` });
    else if (reviews < 40) signals.push({ code: "LOW_REVIEWS", category: "reviews", points: 3, evidence: `Thin Google review profile (${reviews} reviews)` });
  }
  if (typeof rating === "number" && rating > 0) {
    if (rating < 4.5) signals.push({ code: "LOW_RATING", category: "reviews", points: 4, evidence: `Below-average Google rating (${rating.toFixed(1)} stars)` });
    else if (rating < 4.7) signals.push({ code: "LOW_RATING", category: "reviews", points: 2, evidence: `Mid-tier Google rating (${rating.toFixed(1)} stars)` });
  }
  return signals;
}

export function sumCappedScore(signals: WeakSignal[]): { score: number; categories: Record<string, number> } {
  const byCat: Record<string, number> = {};
  for (const sig of signals) byCat[sig.category] = (byCat[sig.category] ?? 0) + sig.points;
  const categories: Record<string, number> = {};
  for (const [cat, pts] of Object.entries(byCat)) categories[cat] = Math.min(CATEGORY_CAPS[cat] ?? pts, pts);
  const score = Math.max(0, Math.min(100, Object.values(categories).reduce((a, b) => a + b, 0)));
  return { score, categories };
}

export function mapVisibilitySignals(opts: {
  city: string;
  prospect: { name?: string | null; phone?: string | null; website?: string | null; place_id?: string | null };
  packItems: MapsPlace[] | null;
  mapsByKeyword: Array<{ keyword: string; items: MapsPlace[] | null }>;
}): WeakSignal[] {
  const missingPack: string[] = [];
  const missingMaps: string[] = [];
  let checked = 0;
  if (opts.packItems) {
    checked++;
    if (!opts.packItems.some((item) => matchesMapsItem(opts.prospect, item))) missingPack.push("local pack");
  }
  for (const row of opts.mapsByKeyword) {
    if (!row.items) continue;
    checked++;
    if (!row.items.some((item) => matchesMapsItem(opts.prospect, item))) missingMaps.push(row.keyword);
  }
  const missing = missingPack.length + missingMaps.length;
  if (!missing || !checked) return [];
  const [code, points] = missing >= 3 ? ["MAP_ABSENT_ALL", 25] : missing === 2 ? ["MAP_ABSENT_MOST", 18] : ["MAP_ABSENT_SOME", 8];
  const parts: string[] = [];
  if (missingPack.length) parts.push("Google's local 3-pack");
  if (missingMaps.length) parts.push(`Google Maps top 20 for ${missingMaps.map((k) => `'${k}'`).join(", ")}`);
  return [{
    code: String(code),
    category: "map_visibility",
    points: Number(points),
    evidence: `Not in ${parts.join(" or ")} in ${opts.city} (${missing}/${checked} keywords checked)`,
  }];
}

export function organicVisibilitySignals(opts: {
  city: string;
  domain: string;
  pages: OrganicItem[][];
  keyword: string;
}): WeakSignal[] {
  if (!opts.domain || !opts.pages.length) return [];
  let foundPage: number | null = null;
  opts.pages.forEach((items, idx) => {
    if (foundPage != null) return;
    if (items.some((item) => hostnameFromUrl(item.link) === opts.domain)) foundPage = idx + 1;
  });
  if (foundPage == null) {
    return [{
      code: "ORGANIC_ABSENT_TOP2_PAGES",
      category: "organic_visibility",
      points: 20,
      evidence: `${opts.domain} not found in Google organic pages 1-${opts.pages.length} for '${opts.keyword}' in ${opts.city}`,
    }];
  }
  if (foundPage === 2) {
    return [{
      code: "ORGANIC_PAGE_2_ONLY",
      category: "organic_visibility",
      points: 6,
      evidence: `${opts.domain} only appears on Google page 2 in ${opts.city}`,
    }];
  }
  return [];
}

export async function scoreWeakPresence(input: {
  name: string;
  phone?: string | null;
  website?: string | null;
  address?: string | null;
  placeId?: string | null;
  reviewCount?: number | null;
  rating?: number | null;
  city: string;
  packItems: MapsPlace[] | null;
  mapsByKeyword: Array<{ keyword: string; items: MapsPlace[] | null }>;
  organicPages: OrganicItem[][];
  organicKeyword: string;
}): Promise<WeakPresenceScore> {
  const site = await auditWebsite({
    website: input.website,
    phone: input.phone,
    address: input.address,
    city: input.city,
  });
  const signals: WeakSignal[] = [
    ...mapVisibilitySignals({
      city: input.city,
      prospect: { name: input.name, phone: input.phone, website: input.website, place_id: input.placeId },
      packItems: input.packItems,
      mapsByKeyword: input.mapsByKeyword,
    }),
    ...site.signals,
  ];
  if (site.hasWebsite) {
    signals.push(...organicVisibilitySignals({
      city: input.city,
      domain: site.domain,
      pages: input.organicPages,
      keyword: input.organicKeyword,
    }));
  }
  signals.push(...reviewSignals(input.reviewCount, input.rating));
  signals.sort((a, b) => b.points - a.points || a.code.localeCompare(b.code));
  const { score, categories } = sumCappedScore(signals);
  return { weakness_score: score, category_scores: categories, failing_signals: signals, has_website: site.hasWebsite };
}

export function rankWeakestFirst<T extends { weakness: number; reviews: number; name: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.weakness - a.weakness || a.reviews - b.reviews || a.name.localeCompare(b.name));
}
