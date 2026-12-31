/**
 * Local-only Supabase stand-in for browser checks.
 * Does not talk to the live CRM database.
 */
import http from "node:http";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.CRM_FIXTURE_PORT || 54329);
const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "fixture@local.test",
  aud: "authenticated",
  role: "authenticated",
};
const PASSWORD = "fixture-pass";

const now = Date.now();
let leads = [
  {
    ...fixtureLead("Mira Chen", "Fixture Plumbing LLC", "8015550191", "pat@example.test", "fixture_local", "new", null, "Contact: Mira Chen (Owner) · Direct phone: 8015550191 · Listing phone: 8015550101", null),
    profile: {
      contact_name: "Mira Chen",
      contact_role: "owner",
      contact_source: "https://fixture-plumbing.example/about",
      listing_phone: "8015550101",
      website: "https://fixture-plumbing.example/",
    },
  },
  fixtureLead("Fixture Roofing", "Fixture Roofing", "8015550102", "lee@example.test", "fixture_local", "new", null, null, null),
  fixtureLead("Fixture HVAC", "Fixture HVAC Co", "8015550103", "sam@example.test", "fixture_local", "contacted", "2026-12-31", "Emailed Dec 29", "2026-12-29T18:00:00Z"),
  fixtureLead("Fixture Dental", "Fixture Dental", "8015550104", "dental@example.test", "fixture_local", "follow_up", "2026-12-30", "Follow up Friday", null),
  fixtureLead("Fixture Law", "Fixture Law", "lvs:email-only", "law@example.test", "fixture_local", "new", null, null, null),
  fixtureLead("Delete Me One", "Delete Fixture A", "8015550191", "delete-a@example.test", "fixture_local", "new", null, "Local delete fixture", null),
  fixtureLead("Delete Me Two", "Delete Fixture B", "8015550192", "delete-b@example.test", "fixture_local", "new", null, "Local delete fixture", null),
];
let activities = [
  { id: randomUUID(), lead_id: leads[2].id, type: "call_attempt", note: "Call attempt", meta: {}, created_at: new Date(now - 3600000).toISOString(), created_by: USER.id },
  { id: randomUUID(), lead_id: leads[2].id, type: "email_sent", note: "Emailed. Marked after send.", meta: {}, created_at: new Date(now - 1800000).toISOString(), created_by: USER.id },
];

function fixtureLead(name, company, phone, email, source, status, follow, notes, emailedAt) {
  const digits = phone.replace(/\D/g, "");
  return {
    id: randomUUID(),
    external_id: `fixture-${name.toLowerCase().replace(/\s+/g, "-")}`,
    name,
    company,
    phone,
    phone_normalized: digits.length === 10 ? `+1${digits}` : phone,
    email,
    source,
    status,
    priority: null,
    assigned_to: null,
    notes,
    profile: null,
    follow_up_due: follow,
    emailed_at: emailedAt,
    email_draft_opened_at: null,
    created_at: new Date(now - Math.floor(Math.random() * 86400000)).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
}

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function token() {
  const header = b64url({ alg: "none", typ: "JWT" });
  const payload = b64url({
    sub: USER.id,
    email: USER.email,
    role: "authenticated",
    aud: "authenticated",
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24,
  });
  return `${header}.${payload}.fixture`;
}

function sessionBody() {
  return {
    access_token: token(),
    token_type: "bearer",
    expires_in: 86400,
    expires_at: Math.floor(Date.now() / 1000) + 86400,
    refresh_token: "fixture-refresh",
    user: USER,
  };
}

function send(res, status, body, extra = {}) {
  const json = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    ...extra,
  });
  res.end(json);
}

function parseBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
  });
}

function matchFilter(row, key, raw) {
  if (raw.startsWith("eq.")) return String(row[key] ?? "") === raw.slice(3);
  if (raw.startsWith("neq.")) return String(row[key] ?? "") !== raw.slice(4);
  if (raw.startsWith("ilike.")) {
    const needle = raw.slice(6).replace(/^\*|\*$/g, "").replace(/%/g, "").toLowerCase();
    return String(row[key] ?? "")
      .toLowerCase()
      .includes(needle);
  }
  if (raw.startsWith("in.(") && raw.endsWith(")")) {
    const ids = raw
      .slice(4, -1)
      .split(",")
      .map((s) => s.replace(/^"|"$/g, ""));
    return ids.includes(String(row[key]));
  }
  return true;
}

function applyQuery(rows, url) {
  let out = [...rows];
  for (const [key, raw] of url.searchParams) {
    if (["select", "order", "limit", "offset"].includes(key)) continue;
    if (key === "or") {
      const parts = raw.replace(/^\(|\)$/g, "").split(",");
      out = out.filter((row) =>
        parts.some((part) => {
          const [col, ...rest] = part.split(".");
          return matchFilter(row, col, rest.join("."));
        }),
      );
      continue;
    }
    out = out.filter((row) => matchFilter(row, key, raw));
  }
  const order = url.searchParams.get("order");
  if (order) {
    const [col, dir] = order.split(".");
    out.sort((a, b) => String(a[col] ?? "").localeCompare(String(b[col] ?? "")));
    if (dir === "desc") out.reverse();
  }
  const limit = Number(url.searchParams.get("limit") || 0);
  if (limit) out = out.slice(0, limit);
  return out;
}

function project(rows, select) {
  if (!select || select === "*") return rows;
  const cols = select.split(",").map((s) => s.trim());
  return rows.map((row) => Object.fromEntries(cols.map((c) => [c, row[c]])));
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204);
  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);

  if (url.pathname === "/auth/v1/health") return send(res, 200, { ok: true });
  if (url.pathname === "/auth/v1/token" && req.method === "POST") {
    const body = (await parseBody(req)) || {};
    if (url.searchParams.get("grant_type") === "refresh_token") return send(res, 200, sessionBody());
    if (body.email === USER.email && body.password === PASSWORD) return send(res, 200, sessionBody());
    return send(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials" });
  }
  if (url.pathname === "/auth/v1/user" && req.method === "GET") {
    const auth = req.headers.authorization || "";
    if (!auth.toLowerCase().startsWith("bearer ")) return send(res, 401, { message: "No session" });
    return send(res, 200, USER);
  }
  if (url.pathname === "/auth/v1/logout") return send(res, 204);
  if (url.pathname === "/auth/v1/recover") return send(res, 200, {});

  const table = url.pathname.replace("/rest/v1/", "");
  if (table !== "outbound_leads" && table !== "outbound_activities") {
    return send(res, 404, { message: "not found" });
  }
  const store = table === "outbound_leads" ? leads : activities;
  const prefer = String(req.headers.prefer || "");
  const wantObject = String(req.headers.accept || "").includes("vnd.pgrst.object");

  if (req.method === "GET" || req.method === "HEAD") {
    const rows = project(applyQuery(store, url), url.searchParams.get("select"));
    if (wantObject) {
      if (rows.length !== 1) return send(res, 406, { message: "JSON object requested, multiple (or no) rows returned" });
      return send(res, 200, rows[0], { "content-range": "0-0/1" });
    }
    return send(res, 200, rows, { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
  }

  const body = await parseBody(req);
  if (req.method === "POST") {
    const incoming = Array.isArray(body) ? body : [body];
    const created = incoming.map((row) => ({
      id: randomUUID(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      meta: {},
      ...row,
    }));
    if (table === "outbound_leads") leads.push(...created);
    else activities.push(...created);
    return send(res, 201, prefer.includes("return=representation") ? created : null);
  }

  if (req.method === "PATCH") {
    const matched = applyQuery(store, url);
    for (const row of matched) Object.assign(row, body, { updated_at: new Date().toISOString() });
    return send(res, 200, prefer.includes("return=representation") || true ? matched : null);
  }

  if (req.method === "DELETE") {
    const matched = applyQuery(store, url);
    const ids = new Set(matched.map((r) => r.id));
    if (table === "outbound_leads") {
      leads = leads.filter((r) => !ids.has(r.id));
      activities = activities.filter((a) => !ids.has(a.lead_id));
    } else {
      activities = activities.filter((r) => !ids.has(r.id));
    }
    return send(res, 200, matched);
  }

  return send(res, 405, { message: "method not allowed" });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`CRM fixture server on http://127.0.0.1:${PORT}`);
});
