/**
 * Sellable service packages inferred from Maps and search gaps.
 * Hunter's selection rules live in `lib/hunter-quality.ts`.
 */
import type { OrganicFootprint } from "@/lib/custom-search";
import { hasOnlyGenericTypes } from "@/lib/lead-location";
import type { LeadProfile } from "@/lib/lead-profile";

/** Below this review count, suggest a review funnel. */
export const WEAK_REVIEW_SOFT_MAX = 25;
/** Critical review gap (SMS review-funnel package). */
export const WEAK_REVIEW_CRITICAL = 12;
/** site: results at or below this = broken index (website package via SERP). */
export const THIN_SITE_INDEX_MAX = 3;

/** Sellable Nemo packages inferred from Maps / organic gaps. */
export type ServicePackageId =
  | "gbp_management"
  | "gbp_category_fix"
  | "photo_management"
  | "review_sms_funnel"
  | "review_reply_sprint"
  | "website_build_or_fix"
  | "local_seo_sem_geo_aeo"
  | "social_presence"
  | "paid_ads_after_foundation";

export type ServicePackageGap = {
  id: ServicePackageId;
  label: string;
  severity: "critical" | "warning";
};

function hasRealWebsite(website: string | null | undefined): boolean {
  const w = (website ?? "").trim();
  return Boolean(w) && !w.startsWith("(listed");
}

/**
 * Infer sellable 1:1 Nemo packages from GBP + SERP gaps.
 * SERP category / branded / site misses drive SEO·SEM·GEO·AEO and website pitches.
 */
export function listServicePackageGaps(
  profile: Pick<
    LeadProfile,
    "website" | "review_count" | "has_hours" | "photo_count" | "rating" | "types"
  >,
  organic: OrganicFootprint | null | undefined,
): ServicePackageGap[] {
  const packages: ServicePackageGap[] = [];
  const reviews = profile.review_count ?? 0;
  const website = hasRealWebsite(profile.website);
  const photos = profile.photo_count ?? 0;
  const rating = profile.rating ?? 0;

  if (hasOnlyGenericTypes(profile.types)) {
    packages.push({
      id: "gbp_category_fix",
      label: "GBP primary category correction",
      severity: "warning",
    });
  }

  if (profile.has_hours === false) {
    packages.push({
      id: "gbp_management",
      label: "GBP management (hours / listing completeness)",
      severity: "critical",
    });
  }

  if (photos < 3) {
    packages.push({
      id: "photo_management",
      label: "Photo & listing media management",
      severity: photos === 0 ? "critical" : "warning",
    });
  }

  if (reviews < WEAK_REVIEW_CRITICAL) {
    packages.push({
      id: "review_sms_funnel",
      label: "SMS review funnel / review velocity",
      severity: "critical",
    });
  } else if (reviews < WEAK_REVIEW_SOFT_MAX) {
    packages.push({
      id: "review_sms_funnel",
      label: "SMS review funnel / review velocity",
      severity: "warning",
    });
  }

  if (rating > 0 && rating < 4.2 && reviews >= 10) {
    packages.push({
      id: "review_reply_sprint",
      label: "Review recovery + reply sprint",
      severity: rating < 4.0 ? "critical" : "warning",
    });
  }

  if (!website) {
    packages.push({
      id: "website_build_or_fix",
      label: "Website build / plugin & UX fixes",
      severity: "critical",
    });
  }

  if (organic && !organic.skipped) {
    const siteN = organic.site_total_results;
    const siteBroken =
      website && typeof siteN === "number" && siteN <= THIN_SITE_INDEX_MAX;
    const brandedMiss = organic.branded_hit === false;
    const categoryMiss = organic.category_hit === false;

    if (siteBroken) {
      packages.push({
        id: "website_build_or_fix",
        label: "Website index / plugin & SEO foundations",
        severity: siteN === 0 ? "critical" : "warning",
      });
    }

    if (categoryMiss || brandedMiss || siteBroken) {
      packages.push({
        id: "local_seo_sem_geo_aeo",
        label: "SEO / SEM / GEO / AEO (category & organic presence)",
        severity: categoryMiss || brandedMiss ? "critical" : "warning",
      });
    }

    if (brandedMiss && reviews < WEAK_REVIEW_SOFT_MAX) {
      packages.push({
        id: "social_presence",
        label: "Social / citation presence",
        severity: "warning",
      });
    }
  }

  // Ads only after foundation gaps are clear.
  if (
    website &&
    reviews < WEAK_REVIEW_CRITICAL &&
    (profile.has_hours === false || photos < 3)
  ) {
    packages.push({
      id: "paid_ads_after_foundation",
      label: "Paid ads (after GBP + reviews foundation)",
      severity: "warning",
    });
  }

  const byId = new Map<ServicePackageId, ServicePackageGap>();
  for (const p of packages) {
    const prev = byId.get(p.id);
    if (!prev || (prev.severity === "warning" && p.severity === "critical")) {
      byId.set(p.id, p);
    }
  }
  return [...byId.values()];
}

export function formatPackageNotes(packages: ServicePackageGap[]): string {
  if (!packages.length) return "Packages: none";
  return `Packages: ${packages.map((p) => p.id).join(", ")}`;
}

export function formatOrganicNotes(organic: OrganicFootprint | null | undefined): string {
  if (!organic) return "Organic: n/a";
  if (organic.skipped) return `Organic: skipped (${organic.reason || "no SERP"})`;
  const site =
    organic.site_total_results == null
      ? "site: n/a"
      : `site≈${organic.site_total_results}`;
  const branded =
    organic.branded_hit == null
      ? "branded: n/a"
      : organic.branded_hit
        ? `branded: hit#${organic.branded_rank ?? "?"}`
        : "branded: miss";
  const category =
    organic.category_hit == null
      ? "category: n/a"
      : organic.category_hit
        ? `category: hit#${organic.category_rank ?? "?"}`
        : "category: miss";
  return `Organic: ${site} · ${branded} · ${category}`;
}
