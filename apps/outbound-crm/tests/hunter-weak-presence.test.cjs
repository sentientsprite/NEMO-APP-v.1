const assert = require("node:assert/strict");
const { test } = require("node:test");
require("./load-app.cjs");

const {
  keywordsForQuery,
  mapVisibilitySignals,
  organicVisibilitySignals,
  rankWeakestFirst,
  scoreWeakPresence,
  sumCappedScore,
} = require("../lib/hunter-weak-presence-score.ts");
const { auditWebsite } = require("../lib/hunter-site-audit.ts");

test("new industries keep their own category keywords", () => {
  assert.deepEqual(keywordsForQuery("med spa Draper UT"), ["med spa", "botox", "medical spa"]);
  assert.deepEqual(keywordsForQuery("personal injury attorney West Jordan UT")[0], "personal injury attorney");
  assert.deepEqual(keywordsForQuery("family law attorney South Jordan UT")[0], "family law attorney");
  assert.equal(keywordsForQuery("dermatologist Bountiful UT")[0], "dermatologist");
  assert.equal(keywordsForQuery("chiropractor Layton UT")[0], "chiropractor");
});

test("no website scores the no-website category and skips HTTP", async () => {
  const site = await auditWebsite({ website: null, phone: "(801) 555-0100", address: "1 Main St, Murray, UT", city: "Murray" });
  assert.equal(site.hasWebsite, false);
  assert.equal(site.signals[0].code, "NO_WEBSITE");
  assert.equal(site.signals[0].points, 35);
});

test("map and organic misses add the weak-presence weights", () => {
  const prospect = { name: "Zephyrine Heating", phone: "(801) 555-0101", website: "https://zephyrine.example/", place_id: "p1" };
  const maps = mapVisibilitySignals({
    city: "Murray",
    prospect,
    packItems: [{ title: "Other HVAC", placeId: "other" }],
    mapsByKeyword: [
      { keyword: "AC repair", items: [{ title: "Other HVAC" }] },
      { keyword: "HVAC company", items: [{ title: "Other HVAC" }] },
    ],
  });
  assert.equal(maps[0].points, 25);
  const organic = organicVisibilitySignals({
    city: "Murray",
    domain: "zephyrine.example",
    pages: [[{ link: "https://directory.example.org/list" }], [{ link: "https://zephyrine.example/" }]],
    keyword: "furnace repair",
  });
  assert.equal(organic[0].code, "ORGANIC_PAGE_2_ONLY");
  assert.equal(organic[0].points, 6);
});

test("category caps keep the weakness score at or under 100", () => {
  const { score } = sumCappedScore([
    { code: "NO_WEBSITE", category: "no_website", points: 35, evidence: "none" },
    { code: "MAP_ABSENT_ALL", category: "map_visibility", points: 25, evidence: "maps" },
    { code: "ORGANIC_ABSENT_TOP2_PAGES", category: "organic_visibility", points: 20, evidence: "organic" },
    { code: "NAP_PHONE_MISMATCH", category: "nap", points: 10, evidence: "phone" },
    { code: "NAP_ADDRESS_MISMATCH", category: "nap", points: 10, evidence: "address" },
    { code: "SITEMAP_MISSING", category: "sitemap", points: 8, evidence: "sitemap" },
    { code: "SITE_FETCH_FAILED", category: "website_infra", points: 18, evidence: "fetch" },
    { code: "LOW_REVIEWS", category: "reviews", points: 6, evidence: "reviews" },
    { code: "LOW_RATING", category: "reviews", points: 4, evidence: "rating" },
  ]);
  assert.equal(score, 100);
});

test("weakest listings rank first, then fewer reviews", () => {
  const ranked = rankWeakestFirst([
    { name: "B", weakness: 40, reviews: 80 },
    { name: "A", weakness: 70, reviews: 12 },
    { name: "C", weakness: 70, reviews: 30 },
  ]);
  assert.deepEqual(ranked.map((r) => r.name), ["A", "C", "B"]);
});

test("a no-website listing outranks a site that only has review gaps", async () => {
  const weak = await scoreWeakPresence({
    name: "No Site Heating",
    phone: "(801) 555-0102",
    website: null,
    address: "1 Main St, Murray, UT",
    placeId: "none",
    reviewCount: 8,
    rating: 4.1,
    city: "Murray",
    packItems: [],
    mapsByKeyword: [],
    organicPages: [],
    organicKeyword: "furnace repair",
  });
  assert.ok(weak.weakness_score >= 35);
  assert.equal(weak.has_website, false);
});
