/**
 * Hunter's selection rules: active, established, independent businesses
 * that still have a search gap worth pitching.
 */
import { hostnameFromUrl, type OrganicFootprint, type SerpHit } from "@/lib/custom-search";
import { KNOWN_CITIES, leadLocation, locationFromQuery } from "@/lib/lead-location";
import type { LeadFit, LeadProfile } from "@/lib/lead-profile";
import type { PlaceDetailsResult } from "@/lib/places";
import { listServicePackageGaps, THIN_SITE_INDEX_MAX, type ServicePackageGap } from "@/lib/weak-presence";

/** Fewer reviews usually means a new or very small operation. */
export const MIN_REVIEWS = 40;
/** More than this usually means a regional chain with its own marketing team. */
export const MAX_REVIEWS = 1000;
/** Live Hunter skips a listing at this many Google reviews. 49 stays eligible. */
export const WEAK_PRESENCE_REVIEW_SKIP = 50;
export const MIN_RATING = 4.0;
export const MIN_PHOTOS = 3;
/** No review in this long suggests the business has gone quiet. */
export const MAX_REVIEW_AGE_DAYS = 365;
/** Fewer results than this is too little to call a miss; matches the audit. */
const MIN_CATEGORY_RESULTS = 5;

const DAY_MS = 86_400_000;

export type SkipReason =
  | "closed"
  | "dormant"
  | "too_small"
  | "too_large"
  | "low_rating"
  | "no_website"
  | "dead_website"
  | "chain"
  | "lead_gen"
  | "already_ranking"
  | "healthy_site";

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’.]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** National franchises and chains whose marketing is run centrally. */
const CHAINS = [
  "mr rooter", "mister rooter", "roto rooter", "benjamin franklin plumbing", "mr electric", "mister electric",
  "mister sparky", "mr sparky", "one hour heating", "aire serv", "ars rescue rooter", "service experts",
  "lennox stores", "horizon services", "mr handyman", "handyman connection", "ace handyman", "mr appliance",
  "sears home", "precision garage door", "precision overhead garage door", "a1 garage door", "overhead door company of",
  "orkin", "terminix", "aptive", "truly nolen", "bulwark exterminating", "moxie pest", "mosquito joe",
  "mosquito squad", "trugreen", "weed man", "the grounds guys", "lawn doctor", "us lawns", "davey tree",
  "certapro", "five star painting", "that 1 painter", "wow 1 day painting", "college pro", "leaffilter",
  "leafguard", "gutter helmet", "erie home", "power home remodeling", "window nation", "renewal by andersen",
  "window world", "bath fitter", "re bath", "kitchen tune up", "floor coverings international", "empire today",
  "50floor", "ll flooring", "servpro", "servicemaster", "paul davis", "puroclean", "rainbow restoration",
  "911 restoration", "belfor", "dryer vent wizard", "glass doctor", "the glass guru", "budget blinds",
  "neighborly", "home depot", "lowes", "ferguson", "sunrun", "vivint", "groundworks", "chem dry",
  "stanley steemer", "molly maid", "merry maids", "window genie", "fish window cleaning", "men in kilts",
  "1 800 got junk", "two men and a tree", "monster tree service", "superior fence", "long fence",
];
const CHAIN_SLUGS = CHAINS.map((c) => c.replace(/ /g, "")).filter((c) => c.length >= 7);

export function isChain(name: string, website?: string | null): boolean {
  const n = ` ${words(name)} `;
  if (CHAINS.some((c) => n.includes(` ${c} `))) return true;
  const host = hostnameFromUrl(website);
  if (!host) return false;
  const label = host.split(".").slice(-2, -1)[0]?.replace(/-/g, "") ?? "";
  return CHAIN_SLUGS.some((c) => label.startsWith(c));
}

const DIRECTORY_HOSTS = [
  "facebook.com", "fb.com", "instagram.com", "linkedin.com", "yelp.com", "google.com", "business.site",
  "g.page", "linktr.ee", "angi.com", "angieslist.com", "homeadvisor.com", "thumbtack.com", "nextdoor.com",
  "bbb.org", "houzz.com", "yellowpages.com", "mapquest.com", "porch.com", "buildzoom.com", "networx.com",
  "expertise.com", "threebestrated.com", "youtube.com", "tiktok.com", "x.com",
];

export function isDirectoryHost(host: string): boolean {
  return DIRECTORY_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
}

export function isTollFree(phone: string): boolean {
  const d = phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 && /^8(00|33|44|55|66|77|88)/.test(d);
}

const TRADE_WORDS = new Set(
  (
    "electric electrical electrician electricians plumbing plumber plumbers hvac heating cooling air conditioning " +
    "furnace ac roofing roofer roofers roof garage door doors overhead repair repairs concrete landscaping landscape " +
    "lawn pest control exterminator exterminators tree trees fence fencing painting painter painters flooring " +
    "gutter gutters window windows replacement remodeling remodeler contractor contractors contracting " +
    "restoration water damage locksmith locksmiths drain sewer handyman " +
    "dentist dentists dental orthodontist orthodontics attorney attorneys lawyer lawyers injury dermatologist " +
    "dermatology chiropractor chiropractic spa medspa"
  ).split(" "),
);
const FILLER_WORDS = new Set(
  (
    "llc inc co corp company the and of in near me ut utah slc local best top affordable cheap emergency " +
    "24 7 247 hour hours same day service services pro pros expert experts specialist specialists " +
    "residential commercial home installation install"
  ).split(" "),
);

/**
 * "Sandy Emergency Plumber LLC" is only a place and a trade, the usual
 * shape of a lead-generation listing.
 */
export function isGenericListingName(name: string, cities: Array<string | null | undefined>): boolean {
  let n = ` ${words(name)} `;
  let hasPlace = / (slc|near me) /.test(n);
  for (const city of [...cities, ...KNOWN_CITIES]) {
    const c = city ? ` ${words(city)} ` : "";
    if (c.trim() && n.includes(c)) {
      n = n.split(c).join(" ");
      hasPlace = true;
    }
  }
  if (!hasPlace) return false;
  const rest = n.split(" ").filter(Boolean);
  return rest.some((w) => TRADE_WORDS.has(w)) && rest.every((w) => TRADE_WORDS.has(w) || FILLER_WORDS.has(w));
}

const LEAD_GEN_NAME = /\b(near me|lead gen(eration)?|referral (service|network)|directory|quotes? network)\b/i;
const CLOSED_NAME = /\b(permanently closed|temporarily closed|out of business)\b/i;

/** Checks that work on a Text Search hit, before paying for details. */
export function screenSearchHit(hit: PlaceDetailsResult, query: string): SkipReason | null {
  const name = hit.name ?? "";
  if (hit.business_status && hit.business_status !== "OPERATIONAL") return "closed";
  if (CLOSED_NAME.test(name)) return "closed";
  const reviews = hit.user_ratings_total ?? 0;
  if (reviews < MIN_REVIEWS) return "too_small";
  if (reviews > MAX_REVIEWS) return "too_large";
  if ((hit.rating ?? 0) < MIN_RATING) return "low_rating";
  if (isChain(name, hit.website)) return "chain";
  const cities = [leadLocation(hit.formatted_address, query)?.city, locationFromQuery(query)?.city];
  if (LEAD_GEN_NAME.test(name) || isGenericListingName(name, cities)) return "lead_gen";
  return null;
}

/**
 * Weak-presence Hunter keeps thin listings under the review cap.
 * Closed, chain, lead-gen, and 50+ review rows are dropped before a details lookup.
 * A missing website, low rating, or thin photo count is not a skip.
 */
export function screenWeakPresenceHit(hit: PlaceDetailsResult, query: string): SkipReason | null {
  const name = hit.name ?? "";
  if (hit.business_status && hit.business_status !== "OPERATIONAL") return "closed";
  if (CLOSED_NAME.test(name)) return "closed";
  if ((hit.user_ratings_total ?? 0) >= WEAK_PRESENCE_REVIEW_SKIP) return "too_large";
  if (isChain(name, hit.website)) return "chain";
  const cities = [leadLocation(hit.formatted_address, query)?.city, locationFromQuery(query)?.city];
  if (LEAD_GEN_NAME.test(name) || isGenericListingName(name, cities)) return "lead_gen";
  return null;
}

export function latestReviewAt(det: PlaceDetailsResult): Date | null {
  const times = (det.reviews ?? []).map((r) => r.time).filter((t): t is number => typeof t === "number" && t > 0);
  return times.length ? new Date(Math.max(...times) * 1000) : null;
}

export function screenListing(det: PlaceDetailsResult, query: string, now = Date.now()): SkipReason | null {
  const early = screenSearchHit(det, query);
  if (early) return early;
  if (isTollFree(det.formatted_phone_number ?? "")) return "lead_gen";
  const host = hostnameFromUrl(det.website);
  if (!host || isDirectoryHost(host)) return "no_website";
  if ((det.photos?.length ?? 0) < MIN_PHOTOS) return "dormant";
  const latest = latestReviewAt(det);
  if (latest && now - latest.getTime() > MAX_REVIEW_AGE_DAYS * DAY_MS) return "dormant";
  return null;
}

/** Live Hunter path: keep no-website, low-rating, and under-50-review listings. */
export function screenWeakPresenceListing(det: PlaceDetailsResult, query: string): SkipReason | null {
  const early = screenWeakPresenceHit(det, query);
  if (early) return early;
  if (isTollFree(det.formatted_phone_number ?? "")) return "lead_gen";
  return null;
}

function listingNameKey(name: string | null | undefined): string {
  return words(searchName(name ?? ""));
}

/**
 * Other Google listings for the same company. Match on company name, and on
 * website host when the candidate listing has a website.
 */
export function sameCompanyListing(
  candidate: { name?: string | null; website?: string | null; place_id?: string | null },
  other: { name?: string | null; website?: string | null; place_id?: string | null },
): boolean {
  if (candidate.place_id && other.place_id && candidate.place_id === other.place_id) return false;
  const candidateName = listingNameKey(candidate.name);
  const otherName = listingNameKey(other.name);
  if (!candidateName || !otherName || candidateName !== otherName) return false;
  const candidateHost = hostnameFromUrl(candidate.website);
  if (!candidateHost) return true;
  const otherHost = hostnameFromUrl(other.website);
  return Boolean(otherHost && candidateHost === otherHost);
}

/**
 * Skip a weak listing when another Google listing for the same company
 * already has 50 or more reviews. The per-listing 50-review skip stays in
 * screenWeakPresenceHit.
 */
export function companyReviewSkip(
  candidate: PlaceDetailsResult,
  others: Array<Pick<PlaceDetailsResult, "name" | "website" | "place_id" | "user_ratings_total">>,
): SkipReason | null {
  for (const other of others) {
    if (!sameCompanyListing(candidate, other)) continue;
    if ((other.user_ratings_total ?? 0) >= WEAK_PRESENCE_REVIEW_SKIP) return "too_large";
  }
  return null;
}

/**
 * A Maps-pack hit or the business's own site on organic page 1 is enough to skip.
 * A branded name rank is not an input here. No website cannot rank as its own site.
 * Null pack or page means the check did not finish, so the listing is not saved.
 */
export function skipVisibleListing(opts: {
  inMapsPack: boolean | null;
  ownSiteOrganicRank: number | null;
  organicPageChecked: boolean;
}): SkipReason | null {
  if (opts.inMapsPack == null || !opts.organicPageChecked) return "already_ranking";
  if (opts.inMapsPack) return "already_ranking";
  if (opts.ownSiteOrganicRank != null && opts.ownSiteOrganicRank >= 1 && opts.ownSiteOrganicRank <= 10) {
    return "already_ranking";
  }
  return null;
}

const CLOSED_RESULT = /\b(permanently closed|temporarily closed|(went|gone|is|are) out of business)\b/i;
/** Directory titles such as "Acme Plumbing - CLOSED - Updated". */
const CLOSED_TITLE = /[-–—(|]\s*CLOSED\s*(?:[-–—)|]|$)/i;

/** A result about this business that says it has closed. */
export function searchSaysClosed(items: SerpHit[], name: string, host: string | null): boolean {
  const tokens = words(name).split(" ").filter((w) => w.length > 1 && !["llc", "inc", "the", "and", "co"].includes(w));
  return items.some((item) => {
    const h = hostnameFromUrl(item.link);
    const title = ` ${words(item.title)} `;
    const about = (host && h === host) || (tokens.length > 0 && tokens.every((t) => title.includes(` ${t} `)));
    return Boolean(about) && (CLOSED_TITLE.test(item.title) || CLOSED_RESULT.test(item.title) || CLOSED_RESULT.test(item.snippet ?? ""));
  });
}

/** Search for the trade in the business's own city, so a neighbor's city doesn't fake a miss. */
export function localCategoryQuery(query: string, address: string | null | undefined): string {
  const searched = locationFromQuery(query);
  const own = leadLocation(address, null);
  if (!searched || !own) return query;
  const at = query.toLowerCase().lastIndexOf(searched.city.toLowerCase());
  if (at <= 0) return query;
  return `${query.slice(0, at).trim()} ${own.city} ${own.state ?? searched.state ?? ""}`.trim();
}

/** Drop "LLC" and keyword tails so the quoted name search can match. */
export function searchName(name: string): string {
  const base = name.split(/\s[|–—-]\s/)[0]!.replace(/[,\s]+(l\.?l\.?c|inc|corp|co)\.?$/i, "").trim();
  return base || name;
}

export type Qualified = { fit: LeadFit; packages: ServicePackageGap[] };

export function qualifyProspect(
  profile: LeadProfile,
  organic: OrganicFootprint,
  latestReview: Date | null,
  now = Date.now(),
): Qualified | null {
  if (organic.skipped || (organic.category_result_count ?? 0) < MIN_CATEGORY_RESULTS) return null;
  const categoryRank = organic.category_own_rank ?? null;
  const brandMiss = Boolean(organic.branded_result_count) && organic.branded_own_rank == null;
  const thinSite = typeof organic.site_total_results === "number" && organic.site_total_results <= THIN_SITE_INDEX_MAX;
  // A low page count alone is too unreliable to justify a call.
  if (categoryRank != null && !brandMiss) return null;

  const reviews = profile.review_count ?? 0;
  const rating = profile.rating ?? 0;
  const reasons = [`${reviews} reviews at ${rating}★`];

  // Up to 60 points for a healthy business, 40 for room to improve.
  let score = 15 + Math.min(20, Math.round((Math.log10(Math.max(reviews, MIN_REVIEWS) / MIN_REVIEWS) / Math.log10(300 / MIN_REVIEWS)) * 20));
  score += Math.round(Math.min(1, Math.max(0, rating - MIN_RATING) / 0.8) * 8);
  if (latestReview) {
    const days = Math.max(0, Math.floor((now - latestReview.getTime()) / DAY_MS));
    score += days <= 60 ? 12 : days <= 180 ? 7 : 2;
    reasons.push(days < 1 ? "newest review today" : `newest review ${days} day${days === 1 ? "" : "s"} ago`);
  }
  if (profile.has_hours) score += 3;
  if ((profile.photo_count ?? 0) >= 8) score += 2;

  if (categoryRank == null) {
    score += 25;
    reasons.push("site not on page one for its service");
  }
  if (brandMiss) {
    score += 10;
    reasons.push("site missing for its own name");
  }
  if (thinSite) {
    score += 5;
    reasons.push("few pages in Google");
  }

  const adjusted: OrganicFootprint = {
    ...organic,
    category_hit: categoryRank != null,
    branded_hit: !brandMiss,
  };
  const packages = listServicePackageGaps(profile, adjusted).filter((p) => p.id !== "gbp_category_fix");

  return {
    fit: {
      score: Math.max(0, Math.min(100, score)),
      reasons,
      latest_review_at: latestReview ? latestReview.toISOString() : null,
    },
    packages,
  };
}
