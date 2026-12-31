/**
 * Hunter intake tests. Every network call is mocked, so nothing reaches
 * Supabase, Google Places, or Serper. Run from apps/outbound-crm: npm test
 */
const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");

const { session: current } = require("./load-app.cjs");
const setSession = (next) => Object.assign(current, next);

const webhook = require("../app/api/webhooks/hunter/route.ts");
const run = require("../app/api/hunter/run/route.ts");
const { runHunterSyncInline, rotateQueries, DEFAULT_QUERIES } = require("../lib/hunter-sync.ts");
const { keywordsForQuery } = require("../lib/hunter-weak-presence-score.ts");
const fixtures = require("../scripts/fixtures/test-leads.json");

const DB = "https://mockdb.supabase.test";
const CRM = "https://crm.test";
const SECRET = "test-secret";
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let leads;
let calls;
let failWrites;

function matches(row, params) {
  for (const [key, filter] of params) {
    if (["select", "limit", "on_conflict", "columns"].includes(key)) continue;
    const [op, ...rest] = filter.split(".");
    const value = rest.join(".");
    if (op === "eq" && row[key] !== value) return false;
    if (op === "is" && value === "null" && row[key] != null) return false;
    if (op === "like" && !String(row[key] ?? "").startsWith(value.replace(/[%*]$/, ""))) return false;
  }
  return true;
}

function mockDb(url, init) {
  assert.equal(url.pathname, "/rest/v1/outbound_leads");
  assert.equal(new Headers(init.headers).get("apikey"), "test-service-role");
  if ((init.method || "GET") === "GET") return json(leads.filter((r) => matches(r, url.searchParams)));
  if (failWrites) return json({ code: "XX000", message: "mock write failure" }, 500);
  const row = JSON.parse(init.body);
  const existing = row.external_id && leads.find((r) => r.external_id === row.external_id);
  const saved = existing ? Object.assign(existing, row) : { id: `lead-${leads.length + 1}`, ...row };
  if (!existing) leads.push(saved);
  return json({ id: saved.id }, 201);
}

const DAY = 86_400;
const daysAgo = (d) => Math.floor(Date.now() / 1000) - d * DAY;
const place = (n, extra = {}) => ({
  place_id: `place${n}`,
  name: `Zephyrine Heating ${n}`,
  formatted_phone_number: `(801) 555-01${String(n).padStart(2, "0")}`,
  formatted_address: "1 Main St, Murray, UT 84107",
  business_status: "OPERATIONAL",
  rating: 4.7,
  user_ratings_total: 12,
  website: `https://zephyrine${n}.example/`,
  types: ["general_contractor"],
  opening_hours: { open_now: true },
  photos: Array(10).fill({}),
  reviews: [{ time: daysAgo(10) }],
  ...extra,
});

let places;
let sites;
let serp;

function mockPlaces(url) {
  if (url.pathname.includes("textsearch")) {
    const q = (url.searchParams.get("query") || "").toLowerCase();
    const named = places.filter((p) => p.name && q.includes(String(p.name).toLowerCase()));
    const pool = named.length ? named : places;
    const results = pool.map(({ place_id, name, formatted_address, business_status, rating, user_ratings_total }) => ({
      place_id, name, formatted_address, business_status, rating, user_ratings_total,
    }));
    return json({ status: "OK", results });
  }
  if (url.searchParams.get("reviews_sort") === "newest") {
    assert.match(url.searchParams.get("fields"), /,reviews$/);
  }
  return json({ status: "OK", result: places.find((p) => p.place_id === url.searchParams.get("place_id")) });
}

const directory = Array.from({ length: 8 }, (_, i) => ({ link: `https://directory${i}.example.org/list`, title: "Directory listing" }));

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  calls.push(url);
  if (url.origin === DB) return mockDb(url, init);
  if (url.hostname === "maps.googleapis.com") return mockPlaces(url);
  if (url.hostname === "google.serper.dev") {
    const { q } = JSON.parse(init.body);
    if (url.pathname.endsWith("/maps")) return json({ places: [] });
    return json({ organic: serp(q), places: [], searchInformation: { totalResults: 50 } });
  }
  if (url.hostname.endsWith(".example")) {
    return sites[url.hostname]?.(url) ?? new Response("<h1>Family owned heating</h1><a href='tel:8015550100'>Call</a>");
  }
  // Behave like Vercel Authentication in front of the app.
  return json({ error: "protected" }, 401);
};

const selfCalls = () => calls.filter((u) => u.origin === CRM || u.pathname.startsWith("/api/"));
const usePlaces = () => {
  process.env.GOOGLE_PLACES_API_KEY = "test-places";
  process.env.SERPER_API_KEY = "test-serper";
};
const post = (body, auth = `Bearer ${SECRET}`) =>
  webhook.POST(
    new Request(`${CRM}/api/webhooks/hunter`, {
      method: "POST",
      headers: auth ? { authorization: auth } : {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
const runRoute = () => run.POST(new Request(`${CRM}/api/hunter/run`, { method: "POST", body: "{}" }));
const lead = { name: "Test Lead", phone: "(801) 555-0199", source: "outside" };

beforeEach(() => {
  leads = [];
  calls = [];
  failWrites = false;
  places = [1, 2, 3, 4, 5].map((n) => place(n));
  sites = {};
  serp = () => directory;
  setSession({ user: null, error: null });
  for (const k of ["GOOGLE_PLACES_API_KEY", "GOOGLE_MAPS_API_KEY", "SERPER_API_KEY", "SERPAPI_API_KEY"]) {
    delete process.env[k];
  }
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: DB,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role",
    HUNTER_WEBHOOK_SECRET: SECRET,
    OUTBOUND_CRM_PUBLIC_URL: CRM,
  });
});

test("Places sync saves leads in-process and skips known ones on rerun", async () => {
  usePlaces();
  const result = await runHunterSyncInline(5);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.mode, "places");
  assert.equal(result.posted, 5);
  assert.equal(leads.length, 5);
  assert.equal(leads[0].source, "hunter_weak_presence");
  assert.match(leads[0].external_id, /^google_place:place/);
  assert.match(leads[0].phone_normalized, /^\+1801555010\d$/);
  assert.equal(leads[0].profile.organic.skipped, false);
  assert.ok(leads[0].profile.weakness_score > 0);
  assert.ok(leads[0].profile.hunter_fit.score > 0);
  assert.match(leads[0].notes, /^Weakness: \d+\/100/);
  assert.deepEqual(selfCalls(), []);

  const again = await runHunterSyncInline(5);
  assert.equal(again.ok, false);
  assert.match(again.error, /saved nobody/);
  assert.equal(leads.length, 5);
});

test("fixture sync saves in-process without a webhook secret", async () => {
  delete process.env.HUNTER_WEBHOOK_SECRET;
  const result = await runHunterSyncInline();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.posted, fixtures.length);
  assert.equal(leads.length, fixtures.length);
  assert.deepEqual(selfCalls(), []);
});

test("sync reports save failures and stops early without Supabase config", async () => {
  failWrites = true;
  assert.match((await runHunterSyncInline()).error, /mock write failure/);
  usePlaces();
  assert.match((await runHunterSyncInline()).error, /could not save any \(db_error: mock write failure\)/);

  calls = [];
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.match((await runHunterSyncInline()).error, /Supabase not configured/);
  assert.equal(calls.length, 0);
});

test("webhook rejects missing or wrong secrets before reading the body", async () => {
  for (const auth of [null, "Bearer wrong-secre", "Bearer nope", SECRET]) {
    const res = await post("not json", auth);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "unauthorized" });
  }
  assert.equal(calls.length, 0);
});

test("webhook keeps its configuration errors", async () => {
  delete process.env.HUNTER_WEBHOOK_SECRET;
  let res = await post(lead);
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "server_misconfigured", detail: "HUNTER_WEBHOOK_SECRET not set" });
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  res = await post(lead);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "server_misconfigured");
});

test("webhook keeps its validation and database errors", async () => {
  const cases = [
    ["{", 400, { error: "invalid_json" }],
    [[], 400, { error: "invalid_body" }],
    [{ phone: "1" }, 400, { error: "invalid_input", detail: "name and source are required" }],
    [{ ...lead, phone: "" }, 400, { error: "invalid_input", detail: "phone is required (or email-only wedge with external_id + email)" }],
    [{ ...lead, phone: "abc" }, 400, { error: "invalid_phone" }],
  ];
  for (const [body, status, expected] of cases) {
    const res = await post(body);
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), expected);
  }
  failWrites = true;
  for (const body of [lead, { ...lead, external_id: "x1" }]) {
    const res = await post(body);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: "db_error", detail: "mock write failure" });
  }
});

test("webhook saves and dedupes outside leads", async () => {
  const ok = async (body) => {
    const res = await post(body);
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.deepEqual(await ok(lead), { ok: true, id: "lead-1", deduped: false });
  assert.deepEqual(await ok({ ...lead, name: "test  lead" }), { ok: true, duplicate: true, id: "lead-1", deduped: "phone_name" });
  assert.deepEqual(await ok({ ...lead, external_id: "x1" }), { ok: true, id: "lead-2", deduped: "external_id" });
  await ok({ name: "Wedge", source: "lvs_wedge", external_id: "w1", email: "a@example.test", notes: "LVS: C/60" });
  assert.equal(leads[2].phone_normalized, "lvs:w1");
  assert.equal(leads[2].profile.lvs.grade, "C");
});

test("/api/hunter/run requires a signed-in user", async () => {
  for (const s of [{ user: null, error: null }, { user: { id: "u1" }, error: new Error("expired") }]) {
    setSession(s);
    const res = await runRoute();
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { ok: false, error: "Sign in required." });
  }
  assert.equal(calls.length, 0);

  setSession({ user: { id: "u1" }, error: null });
  const res = await runRoute();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).posted, fixtures.length);
  assert.deepEqual(selfCalls(), []);
});

test("Hunter rotates searches and keeps leads found before the deadline", async () => {
  assert.deepEqual(rotateQueries(["a", "b", "c"], "b"), ["c", "a", "b"]);
  assert.deepEqual(rotateQueries(["a", "b"], null), ["a", "b"]);
  usePlaces();
  leads.push({ id: "old", external_id: "google_place:old", maps_query: "orthodontist Sandy UT" });
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    String(input).includes("place_id=place5") ? new Promise(() => {}) : real(input, init);
  try {
    const result = await runHunterSyncInline(5, 300);
    assert.equal(result.posted, 4, result.error);
    assert.equal(calls.find((u) => u.pathname.includes("textsearch")).searchParams.get("query"), "personal injury attorney West Jordan UT");
  } finally {
    globalThis.fetch = real;
  }
});

test("Hunter drops closed, chain, and lead-gen listings and keeps weak ones", async () => {
  usePlaces();
  places = [
    place(1),
    place(2, { user_ratings_total: 15 }),
    place(3, { business_status: "CLOSED_TEMPORARILY" }),
    place(4, { name: "Roto-Rooter Plumbing" }),
    place(5, { name: "Murray Heating Repair LLC" }),
    place(6, { website: undefined, photos: [], opening_hours: undefined }),
    place(7, { reviews: [{ time: daysAgo(500) }] }),
    place(8, { formatted_phone_number: "(888) 555-0100" }),
    place(9, { website: "https://gone.example/" }),
    place(10),
    place(11, { name: "Quillfeather Air" }),
    place(12),
    place(13, { name: "Bramblewood Air", user_ratings_total: 50 }),
  ];
  sites["zephyrine10.example"] = () => new Response("<p>This site is a free service to assist homeowners in connecting with local service providers.</p>");
  serp = (q) => {
    if (q.startsWith('"Quillfeather Air"')) return [{ link: "https://www.yelp.com/biz/q", title: "QUILLFEATHER AIR - CLOSED - Updated" }, ...directory];
    if (!q.startsWith('"') && !q.startsWith("site:")) return [{ link: "https://zephyrine12.example/", title: "Heating" }, ...directory];
    if (q.startsWith('"Zephyrine Heating 12"')) return [{ link: "https://zephyrine12.example/", title: "Zephyrine" }, ...directory];
    return directory;
  };
  const result = await runHunterSyncInline(5);
  assert.equal(result.ok, true, result.error);
  assert.ok(result.posted >= 1 && result.posted <= 5, result.error);
  const saved = leads.map((l) => l.external_id);
  for (const n of [3, 4, 5, 6, 8, 10, 11, 13]) assert.ok(!saved.includes(`google_place:place${n}`), `place${n} should be dropped`);
  assert.ok(saved.includes("google_place:place2"), "a thin listing with a technical website problem should stay");
  assert.ok(!saved.includes("google_place:place6"), "a missing website is not a technical crawl problem");
  const scores = leads.map((l) => l.profile.weakness_score);
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i] >= scores[i - 1], "weakest listing should be saved last");
  const detailed = calls.filter((u) => u.pathname.includes("details")).map((u) => u.searchParams.get("place_id"));
  for (const n of [3, 4, 5]) assert.ok(!detailed.includes(`place${n}`), `place${n} should be screened early`);
  assert.ok(detailed.includes("place2"));
  assert.ok(detailed.includes("place6"));
});

test("Hunter skips a thin location when another listing for the same website is strong", async () => {
  usePlaces();
  places = [
    place(1, {
      place_id: "ChIJP2mDdgybTYcR-9NTfhb5UXA",
      name: "Advanced Window Products",
      formatted_phone_number: "(801) 980-9835",
      formatted_address: "218 N State St, Orem, UT 84057, USA",
      rating: 3,
      user_ratings_total: 2,
      website: "https://www.advancedwindows.com/",
    }),
    place(2, {
      place_id: "ChIJF1Or_eGKUocRA5TXAOOwxGU",
      name: "Advanced Window Products",
      formatted_phone_number: "(801) 505-9622",
      formatted_address: "3052 S 460 W, Salt Lake City, UT 84115, USA",
      rating: 4.7,
      user_ratings_total: 1241,
      website: "https://advancedwindows.com/",
    }),
    place(3),
  ];
  const result = await runHunterSyncInline(5);
  assert.equal(result.ok, true, result.error);
  const saved = leads.map((l) => l.external_id);
  assert.ok(!saved.includes("google_place:ChIJP2mDdgybTYcR-9NTfhb5UXA"), "2-review Orem listing should be skipped");
  assert.ok(!saved.includes("google_place:ChIJF1Or_eGKUocRA5TXAOOwxGU"), "1,241-review listing should stay skipped");
  assert.ok(saved.includes("google_place:place3"), "an unrelated thin listing should still save");
});

test("Hunter skips Maps-pack and page-1 listings, and saves nobody when none pass", async () => {
  usePlaces();
  places = [
    place(1, { name: "Pack Heating" }),
    place(2, { name: "Page One Heating" }),
    place(3, { name: "Brand Only Heating" }),
    place(4, { name: "No Site Heating", website: undefined }),
    place(5, { name: "Forty Nine Heating", user_ratings_total: 49 }),
  ];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "google.serper.dev" && !url.pathname.endsWith("/maps")) {
      const { q } = JSON.parse(init.body);
      calls.push(url);
      if (q === "dentist Murray UT") {
        return json({
          organic: [{ link: "https://zephyrine2.example/", title: "Page One Heating" }, ...directory],
          places: [{ title: "Pack Heating", placeId: "place1", phoneNumber: "(801) 555-0101", website: "https://zephyrine1.example/" }],
          searchInformation: { totalResults: 50 },
        });
      }
      if (q.startsWith('"Brand Only Heating"')) {
        return json({
          organic: [{ link: "https://zephyrine3.example/", title: "Brand Only Heating" }, ...directory],
          places: [],
          searchInformation: { totalResults: 8 },
        });
      }
    }
    return realFetch(input, init);
  };
  try {
    const result = await runHunterSyncInline(5);
    assert.equal(result.ok, true, result.error);
    const saved = leads.map((l) => l.external_id);
    assert.ok(!saved.includes("google_place:place1"), "Maps pack listing should be skipped");
    assert.ok(!saved.includes("google_place:place2"), "own site on organic page 1 should be skipped");
    assert.ok(saved.includes("google_place:place3"), "branded rank 1 is not itself a skip");
    assert.ok(!saved.includes("google_place:place4"), "a missing website is not a technical crawl problem");
    assert.ok(saved.includes("google_place:place5"), "49 reviews stays eligible when the site has a technical problem");
  } finally {
    globalThis.fetch = realFetch;
  }

  leads = [];
  places = [place(1, { user_ratings_total: 50 }), place(2, { user_ratings_total: 80 })];
  setSession({ user: { id: "u1" }, error: null });
  const empty = await runRoute();
  assert.equal(empty.status, 500);
  const body = await empty.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /Hunter saved nobody/);
  assert.equal(leads.length, 0);
});

test("the next run resumes after the last search of the previous run", async () => {
  usePlaces();
  await runHunterSyncInline(5);
  const resume = leads[0].profile.hunter_resume_after;
  assert.equal(resume, "orthodontist Sandy UT");
  leads = [{ id: "old", external_id: "google_place:old", maps_query: "dentist Murray UT", resume_after: resume }];
  calls = [];
  await runHunterSyncInline(5);
  assert.equal(calls.find((u) => u.pathname.includes("textsearch")).searchParams.get("query"), "personal injury attorney West Jordan UT");
});

test("Hunter saves a published owner and keeps the listing phone when none is found", async () => {
  usePlaces();
  places = [place(1), place(2)];
  sites["zephyrine1.example"] = () =>
    new Response("<a href='/about'>About</a><p>Owner: Mira Chen</p><p>Direct phone: (801) 555-0191</p><a href='tel:8015550101'>Call</a>");
  sites["zephyrine2.example"] = () => new Response("<h1>Family owned heating</h1><a href='tel:8015550102'>Call</a>");
  const result = await runHunterSyncInline(5);
  assert.equal(result.ok, true, result.error);
  const owner = leads.find((row) => row.external_id === "google_place:place1");
  const plain = leads.find((row) => row.external_id === "google_place:place2");
  assert.equal(owner.name, "Mira Chen");
  assert.equal(owner.company, "Zephyrine Heating 1");
  assert.equal(owner.phone, "(801) 555-0191");
  assert.equal(owner.profile.contact_role, "owner");
  assert.equal(owner.profile.listing_phone, "(801) 555-0101");
  assert.match(owner.notes, /Listing phone: \(801\) 555-0101/);
  assert.equal(plain.name, "Zephyrine Heating 2");
  assert.equal(plain.company, "Zephyrine Heating 2");
  assert.equal(plain.phone, "(801) 555-0102");
  assert.equal(plain.profile.contact_name, undefined);
});

test("Hunter searches high-margin industries before HVAC and plumbing", () => {
  assert.deepEqual(DEFAULT_QUERIES.slice(0, 6), [
    "dentist Murray UT",
    "orthodontist Sandy UT",
    "personal injury attorney West Jordan UT",
    "family law attorney South Jordan UT",
    "med spa Draper UT",
    "cosmetic dentist Lehi UT",
  ]);
  assert.ok(DEFAULT_QUERIES.includes("dermatologist Bountiful UT"));
  assert.ok(DEFAULT_QUERIES.includes("chiropractor Layton UT"));
  assert.ok(DEFAULT_QUERIES.includes("roofing contractor Ogden UT"));
  assert.ok(DEFAULT_QUERIES.includes("HVAC contractor American Fork UT"));
  assert.ok(DEFAULT_QUERIES.includes("plumbing services Midvale UT"));
  assert.ok(DEFAULT_QUERIES.includes("home remodeling contractor Provo UT"));
  assert.ok(DEFAULT_QUERIES.includes("window replacement Orem UT"));
  assert.equal(DEFAULT_QUERIES.some((q) => /pest control|fence company|flooring|restaurant|cleaning/i.test(q)), false);
  assert.equal(keywordsForQuery("orthodontist Sandy UT")[0], "orthodontist");
  assert.equal(keywordsForQuery("cosmetic dentist Lehi UT")[0], "cosmetic dentist");
  assert.equal(keywordsForQuery("dentist Murray UT")[0], "dentist");
});

const healthyHtml = (name) =>
  `<!doctype html><html><head><title>${name}</title><meta name="description" content="${name} serves South Jordan families."><script src="https://www.googletagmanager.com/gtag/js?id=G-HEALTHY01"></script><script>gtag('config','G-HEALTHY01')</script></head><body><h1>${name}</h1><p>${name} is a family law firm in South Jordan, Utah. Call (385) 276-4717 for a consultation.</p></body></html>`;

function healthySite(url) {
  const host = url.hostname;
  if (url.protocol === "http:") {
    return new Response("", { status: 301, headers: { location: `https://${host}/` } });
  }
  if (url.pathname === "/robots.txt") {
    return new Response(`User-agent: *\nAllow: /\nSitemap: https://${host}/sitemap.xml\n`, { headers: { "content-type": "text/plain" } });
  }
  if (url.pathname === "/sitemap.xml") {
    return new Response(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://${host}/</loc></url></urlset>`, {
      headers: { "content-type": "application/xml" },
    });
  }
  return new Response(healthyHtml(host), { headers: { "content-type": "text/html" } });
}

test("Hunter rejects a healthy site with analytics and no indexing block", async () => {
  usePlaces();
  places = [
    place(1, {
      name: "Miller Family Law",
      formatted_phone_number: "(385) 276-4717",
      formatted_address: "South Jordan, UT",
      rating: 5,
      user_ratings_total: 15,
      website: "https://millerfamilylaw.example/",
    }),
    place(2),
  ];
  sites["millerfamilylaw.example"] = healthySite;
  const result = await runHunterSyncInline(10);
  assert.equal(result.ok, true, result.error);
  const saved = leads.map((l) => l.external_id);
  assert.ok(!saved.includes("google_place:place1"), "Miller Family Law should fail when the crawl finds a healthy site");
  assert.ok(saved.includes("google_place:place2"), "a listing with a technical website problem should still save");
});

test("Hunter saves a listing when the crawl finds a technical website error", async () => {
  usePlaces();
  places = [place(1, { name: "Broken Title Heating", website: "https://brokentitle.example/" })];
  sites["brokentitle.example"] = (url) => {
    if (url.pathname === "/robots.txt") {
      return new Response(`User-agent: *\nAllow: /\nSitemap: https://brokentitle.example/sitemap.xml\n`);
    }
    if (url.pathname === "/sitemap.xml") {
      return new Response(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://brokentitle.example/</loc></url></urlset>`);
    }
    return new Response(`<!doctype html><html><head><meta name="description" content="Heating repair in Murray"><script src="https://www.googletagmanager.com/gtag/js?id=G-BROKEN01"></script></head><body><h1>Broken Title Heating</h1><p>Family owned heating repair in Murray, Utah. Call (801) 555-0101.</p></body></html>`);
  };
  const result = await runHunterSyncInline(10);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.posted, 1);
  assert.equal(leads[0].external_id, "google_place:place1");
  assert.ok(leads[0].profile.weakness_signals.some((s) => s.code === "MISSING_TITLE"));
});

test("Hunter run target is 10 qualifying leads", async () => {
  usePlaces();
  places = Array.from({ length: 12 }, (_, i) => place(i + 1));
  const result = await runHunterSyncInline();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.posted, 10);
  assert.equal(leads.length, 10);
});

test("Hunter tells the signed-in user how many leads were saved when fewer than 10 qualify", async () => {
  usePlaces();
  setSession({ user: { id: "u1" }, error: null });
  places = [place(1), place(2), place(3)];
  const res = await runRoute();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true, body.error);
  assert.equal(body.posted, 3);
  assert.match(body.message, /Added 3 new leads/);
  assert.equal(leads.length, 3);
});
