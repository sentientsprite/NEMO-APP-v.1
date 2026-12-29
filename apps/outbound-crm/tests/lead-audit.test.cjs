const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { createClient } = require("@supabase/supabase-js");
const { session } = require("./load-app.cjs");
const { finding, auditResponse } = require("./audit-fixture.cjs");

const { auditToken, requestAudit, AUDIT_ENDPOINT } = require("../lib/audit-client.ts");
const { buildAuditView, talkingPoints } = require("../lib/audit-report.ts");
const { resolveAuditStatus } = require("../lib/lead-ux.ts");
const route = require("../app/api/leads/audit/route.ts");

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let lead, activities, sent, queries, respond, placesDown;

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const method = init.method || "GET";
  if (url.href === AUDIT_ENDPOINT) {
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer 78c3bcd453082a041e5b0e3c52315423fa2a748aa60c6f42709c2f89c497edb7");
    const req = JSON.parse(init.body);
    sent.push(req);
    return respond(req);
  }
  if (url.hostname === "maps.googleapis.com") {
    if (placesDown) return json({ status: "UNKNOWN_ERROR" });
    return json({ status: "OK", result: { place_id: "p1", name: "Example Electric", formatted_phone_number: "(801) 555-0100", formatted_address: "1 Main St, West Valley City, UT 84128, USA", rating: 4.6, user_ratings_total: 50, types: ["electrician", "establishment"], business_status: "OPERATIONAL" } });
  }
  if (url.hostname === "google.serper.dev") {
    const { q } = JSON.parse(init.body);
    queries.push(q);
    return json({ organic: Array.from({ length: 8 }, (_, i) => ({ link: `https://www.yelp.com/biz/${i}`, title: i === 0 && q.startsWith('"') ? "Example Electric" : "Other" })) });
  }
  if (url.pathname === "/rest/v1/outbound_leads") {
    if (method === "PATCH") {
      Object.assign(lead, JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    return json([lead]);
  }
  if (url.pathname === "/rest/v1/outbound_activities") {
    activities.push(JSON.parse(init.body));
    return new Response(null, { status: 201 });
  }
  throw new Error(`unexpected fetch ${url}`);
};

const run = (body = {}) =>
  route.POST(new Request("https://crm.test/api/leads/audit", { method: "POST", body: JSON.stringify({ leadId: "l1", ...body }) }));

beforeEach(() => {
  Object.assign(process.env, { HUNTER_WEBHOOK_SECRET: " test-secret ", GOOGLE_PLACES_API_KEY: "k", SERPER_API_KEY: "k" });
  delete process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.SERPAPI_API_KEY;
  Object.assign(session, { user: { id: "u1" }, error: null, client: createClient("https://db.test", "anon", { auth: { persistSession: false }, global: { fetch: (...a) => globalThis.fetch(...a) } }) });
  activities = [];
  sent = [];
  queries = [];
  placesDown = false;
  respond = (req) => json(auditResponse(req));
  lead = {
    id: "l1", name: "Example Electric", company: "Example Electric", phone: "(801) 555-0100", email: null,
    source: "hunter_weak_presence", external_id: "google_place:p1", notes: "old notes",
    profile: {
      place_id: "p1", website: null, address: "1 Main St, West Valley City, UT 84128, USA", review_count: 44, rating: 4.5,
      has_hours: false, photo_count: 0, types: ["electrician", "establishment"], fetched_at: "2026-01-01T00:00:00Z",
      maps_query: "electrician West Valley City UT", service_packages: ["gbp_category_fix"],
      organic: { skipped: false, branded_query: '"Example Electric" UT 84128', category_query: "electrician West Valley City UT" },
    },
  };
});

test("token matches the contract vector", () => {
  assert.equal(auditToken("test-secret"), "78c3bcd453082a041e5b0e3c52315423fa2a748aa60c6f42709c2f89c497edb7");
});

test("requires sign-in", async () => {
  session.user = null;
  assert.equal((await run()).status, 401);
  assert.equal(sent.length, 0);
});

test("existing lead without a website gets fresh, clean results", async () => {
  const res = await run();
  assert.equal(res.status, 200);
  assert.equal(sent[0].city, "West Valley City, UT");
  assert.equal(sent[0].website, null);
  assert.equal(sent[0].maps.website, null);
  assert.equal(sent[0].maps.reviewCount, 50);
  assert.ok(queries.includes('"Example Electric" West Valley City'));
  const view = lead.profile.crm_audit;
  assert.equal(view.openerId, "website_presence");
  assert.ok(view.issues.some((i) => i.title.startsWith("Directories control")));
  assert.ok(!lead.profile.service_packages.includes("gbp_category_fix"));
  assert.equal(lead.profile.instant_audit.kind, "crm_audit");
  assert.equal(lead.notes, "old notes");
  assert.equal(activities[0].meta.gaps[0].id, "website_presence");
  assert.match(resolveAuditStatus(lead).label, /^Audited: \d issues$/);
});

test("falls back to saved listing data and keeps it out of the opener when stale", async () => {
  placesDown = true;
  assert.equal((await run()).status, 200);
  assert.equal(sent[0].maps.reviewCount, 44);
  assert.match(lead.profile.crm_audit.warnings[0], /Couldn't refresh/);
});

test("inbound leads send no snapshot and keep their original report", async () => {
  const original = { input: { city: "Ogden", website: "https://example.com/" }, gaps: [] };
  Object.assign(lead, { name: "Pat", source: "localleadlab_instant_audit", external_id: "localleadlab:a@b.c", profile: { website: "https://example.com/", maps_query: "Example Electric Ogden", instant_audit: original } });
  assert.equal((await run()).status, 200);
  assert.equal(sent[0].maps, null);
  assert.equal(sent[0].city, "Ogden");
  assert.equal(sent[0].businessName, "Example Electric");
  assert.ok(!queries.includes("Example Electric Ogden"));
  await run();
  assert.deepEqual(lead.profile.instant_audit_inbound, original);
});

test("manual website is validated and used", async () => {
  assert.equal((await run({ website: "not a site" })).status, 400);
  assert.equal((await run({ website: "example.com" })).status, 200);
  assert.equal(sent[0].website, "https://example.com/");
  assert.equal(lead.profile.website, null);
});

test("errors are readable and save nothing", async () => {
  const err = (code, status) => () => json({ ok: false, error: { code, message: "x" } }, status);
  const cases = [
    [() => new Response("The deployment could not be found on Vercel.", { status: 404 }), /isn't available/],
    [() => new Response("<html>", { status: 200 }), /couldn't read/],
    [err("unauthorized", 401), /credentials/],
    [err("not_configured", 503), /isn't configured/],
    [err("audit_failed", 500), /HTTP 500/],
    [() => { throw new DOMException("t", "TimeoutError"); }, /too long/],
    [() => { throw new TypeError("fetch failed"); }, /Couldn't reach/],
  ];
  for (const [r, re] of cases) {
    respond = r;
    const body = await (await run()).json();
    assert.match(body.error, re);
  }
  assert.equal(lead.profile.crm_audit, undefined);
  delete process.env.HUNTER_WEBHOOK_SECRET;
  assert.equal((await requestAudit({ businessName: "x" })).status, 503);
});

test("weak and unknown signals never open the call", () => {
  const gaps = [
    finding("ai_crawlers", "ai_search", "gap", "high", "AI"),
    finding("marketing_analytics", "marketing", "gap", "high", "Analytics"),
    finding("seo_title", "seo", "gap", "low", "Low"),
    finding("seo_h1", "seo", "mystery", "high", "Odd tone"),
    finding("listing_category", "listing", "gap", "high", "Category"),
    finding("seo_city", "seo", "gap", "high", "No proof", ""),
  ];
  gaps[0].sourceUrl = "javascript:alert(1)";
  const { report } = auditResponse({ businessName: "X", website: "https://x.com/", maps: {} }, { gaps, website: { presence: "audited", findings: [] }, aeo: { findings: [] } });
  report.maps.findings = [];
  const organic = { skipped: false, hostname: "x.com", site_total_results: 0, category_query: "q", category_result_count: 10, category_own_rank: null };
  const view = buildAuditView({ report, businessName: "X", organic, types: ["establishment"] });
  assert.equal(view.openerId, null);
  assert.equal(view.issues[0].sourceUrl, null);
  assert.deepEqual(view.unverified.map((i) => i.id).sort(), ["listing_category", "search_index", "seo_city", "seo_h1"]);
  assert.ok(talkingPoints(view).every((i) => view.issues.includes(i)));

  report.gaps.push(finding("listing_hours", "listing", "gap", "medium", "Hours"));
  assert.equal(buildAuditView({ report, businessName: "X" }).openerId, "listing_hours");
  report.maps.businessStatus = "CLOSED_PERMANENTLY";
  assert.equal(buildAuditView({ report, businessName: "X" }).openerId, null);
});

test("doubtful no-website findings don't open the call", () => {
  const { report } = auditResponse({ businessName: "Example Electric", website: null, maps: {} });
  const organic = { skipped: false, branded_query: '"Example Electric"', branded_result_count: 8, branded_rank: 1, branded_top_links: ["https://www.yelp.com/biz/example-electric", "https://exampleelectric.com/"] };
  const view = buildAuditView({ report, businessName: "Example Electric", organic });
  assert.equal(view.openerId, "listing_hours");
  assert.match(view.warnings[0], /exampleelectric\.com/);
  assert.equal(view.noOwnWebsite, true);
  report.maps.nameMatch = false;
  assert.equal(buildAuditView({ report, businessName: "Example Electric" }).openerId, null);
});

test("an unconfirmed or unreadable website is labeled honestly", () => {
  const { report } = auditResponse({ businessName: "X", website: null, maps: null });
  report.gaps = [];
  report.website.findings = [finding("website_presence", "website", "unknown", "low", "Website not confirmed")];
  const organic = { skipped: false, category_query: "q", category_result_count: 10, category_rank: null };
  const view = buildAuditView({ report, businessName: "X", organic });
  assert.equal(view.websiteLabel, "No website on file");
  assert.ok(view.unverified.some((i) => i.id === "search_category"));
  report.website.presence = "unreadable";
  report.input.website = "https://x.com/";
  assert.match(buildAuditView({ report, businessName: "X" }).warnings[0], /Couldn't read x\.com/);
});

test("status check returns the saved report id", async () => {
  const get = () => route.GET(new Request("https://crm.test/api/leads/audit?leadId=l1"));
  assert.equal((await (await get()).json()).reportId, null);
  await run();
  assert.equal((await (await get()).json()).reportId, "report-1");
  session.user = null;
  assert.equal((await get()).status, 401);
});

test("partly rendered websites warn and keep page checks out of the opener", () => {
  const { report } = auditResponse({ businessName: "X", website: "https://x.com/", maps: {} });
  report.gaps = report.website.findings.filter((f) => f.tone === "gap");
  report.maps.findings = [];
  report.website.renderMode = "rendered";
  assert.equal(buildAuditView({ report, businessName: "X" }).openerId, "seo_description");
  report.website.renderMode = "raw-fallback";
  const view = buildAuditView({ report, businessName: "X" });
  assert.equal(view.openerId, null);
  assert.match(view.warnings[0], /JavaScript/);
});
