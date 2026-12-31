const assert = require("node:assert/strict");
const { test } = require("node:test");
require("./load-app.cjs");
const q = require("../lib/hunter-quality.ts");
const { checkWebsite, screenHomepage } = require("../lib/site-check.ts");
const { hunterPitchFromLead } = require("../lib/lead-ux.ts");

const NOW = Date.parse("2026-06-01T00:00:00Z");
const ago = (d) => new Date(NOW - d * 86_400_000);
const QUERY = "roofing contractor Sandy UT";
const listing = (extra = {}) => ({
  name: "Quillfeather Roofing",
  formatted_phone_number: "(801) 555-0100",
  formatted_address: "1 Main St, Sandy, UT 84070, USA",
  business_status: "OPERATIONAL",
  rating: 4.8,
  user_ratings_total: 120,
  website: "https://quillfeather.example/",
  photos: Array(10).fill({}),
  reviews: [{ time: ago(20) / 1000 }, { time: ago(400) / 1000 }],
  ...extra,
});

test("listings are screened for activity, size, and independence", () => {
  const cases = [
    [{}, null],
    [{ reviews: undefined }, null],
    [{ business_status: "CLOSED_PERMANENTLY" }, "closed"],
    [{ business_status: "CLOSED_TEMPORARILY" }, "closed"],
    [{ user_ratings_total: 12 }, "too_small"],
    [{ user_ratings_total: 4000 }, "too_large"],
    [{ rating: 3.6 }, "low_rating"],
    [{ website: undefined }, "no_website"],
    [{ website: "https://www.facebook.com/quillfeather" }, "no_website"],
    [{ photos: [] }, "dormant"],
    [{ reviews: [{ time: ago(500) / 1000 }] }, "dormant"],
    [{ name: "Mr. Rooter Plumbing of Sandy" }, "chain"],
    [{ website: "https://www.mrrooter.com/sandy/" }, "chain"],
    [{ formatted_phone_number: "(877) 555-0100" }, "lead_gen"],
    [{ name: "Sandy Emergency Roofing LLC" }, "lead_gen"],
    [{ name: "Sandy Quillfeather Roofing" }, null],
    [{ name: "Utah Roofing Company" }, null],
  ];
  for (const [extra, want] of cases) assert.equal(q.screenListing(listing(extra), QUERY, NOW), want, JSON.stringify(extra));
});

test("weak-presence screening keeps thin listings and still drops chains", () => {
  assert.equal(q.screenWeakPresenceHit(listing({ user_ratings_total: 12 }), QUERY), null);
  assert.equal(q.screenWeakPresenceHit(listing({ user_ratings_total: 49 }), QUERY), null);
  assert.equal(q.screenWeakPresenceHit(listing({ user_ratings_total: 50 }), QUERY), "too_large");
  assert.equal(q.screenWeakPresenceListing(listing({ user_ratings_total: 12, website: undefined }), QUERY), null);
  assert.equal(q.screenWeakPresenceListing(listing({ user_ratings_total: 12, rating: 3.6 }), QUERY), null);
  assert.equal(q.screenWeakPresenceListing(listing({ user_ratings_total: 12, photos: [] }), QUERY), null);
  assert.equal(q.screenWeakPresenceHit(listing({ user_ratings_total: 12, business_status: "CLOSED_PERMANENTLY" }), QUERY), "closed");
  assert.equal(q.screenWeakPresenceHit(listing({ user_ratings_total: 12, name: "Mr. Rooter Plumbing of Sandy" }), QUERY), "chain");
  assert.equal(q.screenWeakPresenceListing(listing({ user_ratings_total: 12, formatted_phone_number: "(877) 555-0100" }), QUERY), "lead_gen");
  assert.equal(q.screenWeakPresenceListing(listing({ user_ratings_total: 80, website: undefined }), QUERY), "too_large");
});

test("a thin location is skipped when another listing for the same company is strong", () => {
  const orem = {
    name: "Advanced Window Products",
    formatted_phone_number: "(801) 980-9835",
    formatted_address: "218 N State St, Orem, UT 84057, USA",
    business_status: "OPERATIONAL",
    place_id: "ChIJP2mDdgybTYcR-9NTfhb5UXA",
    rating: 3,
    user_ratings_total: 2,
    website: "https://www.advancedwindows.com/",
  };
  const saltLake = {
    name: "Advanced Window Products",
    place_id: "ChIJF1Or_eGKUocRA5TXAOOwxGU",
    user_ratings_total: 1241,
    website: "https://advancedwindows.com/",
  };
  const query = "window replacement Orem UT";

  assert.equal(q.screenWeakPresenceListing(orem, query), null);
  assert.equal(q.screenWeakPresenceHit(orem, query), null);
  assert.equal(q.companyReviewSkip(orem, [orem, saltLake]), "too_large");
  assert.equal(q.sameCompanyListing(orem, saltLake), true);

  assert.equal(
    q.companyReviewSkip(orem, [{ ...saltLake, user_ratings_total: 49 }]),
    null,
  );
  assert.equal(
    q.companyReviewSkip(orem, [{ ...saltLake, website: "https://other-windows.example/" }]),
    null,
  );
  assert.equal(
    q.companyReviewSkip(orem, [{ ...saltLake, name: "Advanced Glass Repair" }]),
    null,
  );
  assert.equal(q.screenWeakPresenceHit({ ...orem, user_ratings_total: 50 }, query), "too_large");
});

test("Maps pack or own site on organic page 1 skips; branded rank does not", () => {
  assert.equal(q.skipVisibleListing({ inMapsPack: true, ownSiteOrganicRank: null, organicPageChecked: true }), "already_ranking");
  assert.equal(q.skipVisibleListing({ inMapsPack: false, ownSiteOrganicRank: 4, organicPageChecked: true }), "already_ranking");
  assert.equal(q.skipVisibleListing({ inMapsPack: false, ownSiteOrganicRank: 10, organicPageChecked: true }), "already_ranking");
  assert.equal(q.skipVisibleListing({ inMapsPack: false, ownSiteOrganicRank: 11, organicPageChecked: true }), null);
  assert.equal(q.skipVisibleListing({ inMapsPack: false, ownSiteOrganicRank: null, organicPageChecked: true }), null);
  assert.equal(q.skipVisibleListing({ inMapsPack: null, ownSiteOrganicRank: null, organicPageChecked: true }), "already_ranking");
  assert.equal(q.skipVisibleListing({ inMapsPack: false, ownSiteOrganicRank: null, organicPageChecked: false }), "already_ranking");
});

test("only closure notices about this business count", () => {
  const says = (title, snippet, link = "https://www.yelp.com/biz/x") =>
    q.searchSaysClosed([{ title, snippet, link }], "Quillfeather Roofing", "quillfeather.example");
  assert.equal(says("QUILLFEATHER ROOFING - CLOSED - Updated 2026"), true);
  assert.equal(says("Quillfeather Roofing", "Permanently closed"), true);
  assert.equal(says("Contact", "We went out of business", "https://quillfeather.example/contact"), true);
  assert.equal(says("OTHER ROOFING - CLOSED - Updated 2026"), false);
  assert.equal(says("Quillfeather Roofing", "Closed · Opens 8 AM. Avoid going out of business."), false);
});

test("searches use the business's own city and a plain name", () => {
  assert.equal(q.localCategoryQuery(QUERY, "1 Main St, Draper, UT 84020, USA"), "roofing contractor Draper UT");
  assert.equal(q.localCategoryQuery(QUERY, null), QUERY);
  assert.equal(q.searchName("Quillfeather Roofing, LLC"), "Quillfeather Roofing");
  assert.equal(q.searchName("Quillfeather Roofing | Sandy Roofer"), "Quillfeather Roofing");
});

test("fit needs a search gap and favors stronger, more active businesses", () => {
  const profile = { website: "https://quillfeather.example/", review_count: 120, rating: 4.8, has_hours: true, photo_count: 10, types: ["establishment"] };
  const organic = { skipped: false, site_total_results: 40, branded_own_rank: 1, branded_result_count: 8, category_own_rank: null, category_result_count: 10, category_hit: true };
  const fit = (p = {}, o = {}, d = 20) => q.qualifyProspect({ ...profile, ...p }, { ...organic, ...o }, ago(d), NOW);

  const base = fit();
  assert.deepEqual(base.packages.map((p) => p.id), ["local_seo_sem_geo_aeo"]);
  assert.equal(base.fit.latest_review_at, ago(20).toISOString());
  assert.ok(fit({ review_count: 300 }).fit.score > base.fit.score);
  assert.ok(fit({}, {}, 300).fit.score < base.fit.score);
  assert.equal(fit({}, { category_own_rank: 3 }), null);
  assert.equal(fit({}, { category_own_rank: 3, site_total_results: 1 }), null);
  assert.ok(fit({}, { category_own_rank: 3, branded_own_rank: null }));
  assert.equal(fit({}, { category_result_count: 2 }), null);

  const pitch = hunterPitchFromLead({ source: "hunter_weak_presence", notes: null, profile: { hunter_fit: base.fit } });
  assert.match(pitch, /^Fit \d+\/100 · 120 reviews at 4\.8★ · newest review 20 days ago/);
});

test("homepages are screened for closure, parking, franchises, and lead generation", () => {
  const cases = [
    ["<p>Family owned since 1990. Closed Sundays.</p><a href='tel:+18015550100'>Call</a>", null],
    ["<script>var s='buy this domain'</script><p>Welcome</p>", null],
    ["<a href='tel:8005550100'>a</a><a href='tel:8015550100'>b</a>", null],
    ["<h1>This domain is for sale</h1>", "dead_website"],
    ["<p>Thank you. We have closed our doors.</p>", "closed"],
    ["<p>We’ve been acquired by a larger company.</p>", "closed"],
    ["<p>All contractors are independent.</p>", "lead_gen"],
    ["<a href=\"tel:8885550100\">Call</a>", "lead_gen"],
    ["<a>Franchise Opportunities</a>", "chain"],
  ];
  for (const [html, want] of cases) assert.equal(screenHomepage(html), want, html);
});

test("website checks handle redirects, dead sites, and unclear failures", async () => {
  const real = globalThis.fetch;
  const seen = [];
  const go = (to) => new Response(null, { status: 301, headers: { location: to } });
  const routes = {
    "https://missing.example/": () => new Response("", { status: 404 }),
    "https://blocked.example/": () => new Response("", { status: 403 }),
    "https://slow.example/": () => { throw new Error("timeout"); },
    "https://moved.example/": () => go("https://www.renamed.example/home"),
    "https://bought.example/": () => go("https://www.mrrooter.com/sandy/"),
    "https://parked.example/": () => go("https://www.hugedomains.com/x"),
    "https://sneaky.example/": () => go("http://169.254.169.254/latest"),
  };
  globalThis.fetch = async (u) => {
    seen.push(String(u));
    return routes[String(u)]?.() ?? new Response("<p>Hello</p>");
  };
  try {
    assert.deepEqual(await checkWebsite("https://fine.example/"), { skip: null });
    assert.deepEqual(await checkWebsite("https://gone.example/"), { skip: "dead_website" });
    assert.deepEqual(await checkWebsite("https://missing.example/"), { skip: "dead_website" });
    assert.deepEqual(await checkWebsite("https://parked.example/"), { skip: "dead_website" });
    assert.deepEqual(await checkWebsite("https://bought.example/"), { skip: "chain" });
    assert.deepEqual(await checkWebsite("https://moved.example/"), { skip: null, movedTo: "https://www.renamed.example/" });
    for (const h of ["blocked", "slow", "sneaky"]) assert.deepEqual(await checkWebsite(`https://${h}.example/`), { skip: null });
    await checkWebsite("https://internal.example/");
    await checkWebsite("http://127.0.0.1/");
    assert.ok(!seen.some((u) => /internal|127\.0|169\.254/.test(u)));
  } finally {
    globalThis.fetch = real;
  }
});
