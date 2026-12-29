/** Synthetic contract v1 response for tests. */
function finding(id, category, tone, priority, title, evidence = `Observed for ${id}.`) {
  return { id, category, tone, priority, title, detail: `Why ${id} matters.`, evidence, sourceUrl: "https://maps.google.com/?cid=1" };
}

function auditResponse(req, overrides = {}) {
  const site = req.website || null;
  const website = site
    ? [
        finding("seo_description", "seo", "gap", "medium", "No search description"),
        finding("marketing_analytics", "marketing", "gap", "medium", "No analytics found"),
        finding("seo_title", "seo", "good", "low", "Page title is set"),
      ]
    : [finding("website_presence", "website", "gap", "high", "No website", "The Google listing has no website.")];
  const maps = [
    finding("listing_hours", "listing", "gap", "high", "No hours on the Google listing"),
    finding("listing_reviews", "listing", "good", "low", "Healthy reviews"),
    finding("listing_address", "listing", "unknown", "low", "Address not confirmed"),
  ];
  const aeo = site
    ? [finding("ai_llms_txt", "ai_search", "gap", "low", "No llms.txt")]
    : [finding("ai_not_applicable", "ai_search", "not_applicable", "low", "AI search checks skipped")];
  const all = [...website, ...maps, ...aeo];
  return {
    ok: true,
    version: 1,
    report: {
      id: "report-1",
      createdAt: new Date().toISOString(),
      kind: "crm_audit",
      version: 1,
      input: { businessName: req.businessName, website: site || "", city: req.city || undefined, submittedName: req.businessName },
      gaps: all.filter((f) => f.tone === "gap"),
      website: { presence: site ? "audited" : "none", source: site ? "request" : null, profile: null, pagesChecked: site ? [site] : [], emails: [], findings: website },
      maps: { available: true, source: req.maps ? "snapshot" : "public", listingFound: true, name: req.businessName, reviewCount: 44, rating: 4.5, hasHours: false, hours: [], reviews: [], fetchedAt: new Date().toISOString(), findings: maps },
      aeo: { applicable: Boolean(site), findings: aeo },
      ...overrides,
    },
  };
}

module.exports = { finding, auditResponse };
