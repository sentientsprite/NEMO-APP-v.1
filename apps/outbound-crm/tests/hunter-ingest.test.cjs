/**
 * Hunter intake tests. Every network call is mocked, so nothing reaches
 * Supabase, Google Places, or Serper. Run from apps/outbound-crm: npm test
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { beforeEach, test } = require("node:test");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");

// Load the app's TypeScript in-process with the compiler already installed.
let session = { user: null, error: null };
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "@/lib/supabase/server") return request;
  const target = request.startsWith("@/") ? path.join(root, request.slice(2)) : request;
  return resolveFilename.call(this, target, ...rest);
};
require.cache["@/lib/supabase/server"] = {
  id: "@/lib/supabase/server",
  loaded: true,
  exports: { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: session.user }, error: session.error }) } }) },
};
require.extensions[".ts"] = (mod, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  mod._compile(outputText, filename);
};

const webhook = require("../app/api/webhooks/hunter/route.ts");
const run = require("../app/api/hunter/run/route.ts");
const { runHunterSyncInline } = require("../lib/hunter-sync.ts");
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

function mockPlaces(url) {
  if (url.pathname.includes("textsearch")) {
    const results = [1, 2, 3, 4, 5].map((n) => ({ place_id: `place${n}`, name: `Zephyrine Heating ${n}` }));
    return json({ status: "OK", results });
  }
  const id = url.searchParams.get("place_id");
  const n = id.slice(-1);
  return json({
    status: "OK",
    result: {
      place_id: id,
      name: `Zephyrine Heating ${n}`,
      formatted_phone_number: `(801) 555-010${n}`,
      formatted_address: "1 Main St, Murray, UT 84107",
      business_status: "OPERATIONAL",
      rating: 3.5,
      user_ratings_total: 4,
      types: ["electrician"],
    },
  });
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  calls.push(url);
  if (url.origin === DB) return mockDb(url, init);
  if (url.hostname === "maps.googleapis.com") return mockPlaces(url);
  if (url.hostname === "google.serper.dev") {
    return json({ organic: [{ link: "https://directory.example.org/list", title: "Directory listing" }] });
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
  session = { user: null, error: null };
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
  assert.deepEqual(selfCalls(), []);

  const again = await runHunterSyncInline(5);
  assert.equal(again.ok, false);
  assert.match(again.error, /Found 0 new/);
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
    session = s;
    const res = await runRoute();
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { ok: false, error: "Sign in required." });
  }
  assert.equal(calls.length, 0);

  session = { user: { id: "u1" }, error: null };
  const res = await runRoute();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).posted, fixtures.length);
  assert.deepEqual(selfCalls(), []);
});
