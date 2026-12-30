const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { createClient } = require("@supabase/supabase-js");
const { session } = require("./load-app.cjs");
const { bulkUpdateLeads, deleteLeads, updateLeadDetails } = require("../app/actions/leads.ts");

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
let leads, acts;

function matchRows(url) {
  return leads.filter((r) =>
    [...url.searchParams].every(([k, v]) => {
      if (v.startsWith("eq.")) return String(r[k]) === v.slice(3);
      if (v.startsWith("in.(") && v.endsWith(")")) {
        const ids = v.slice(4, -1).split(",").map((s) => s.replace(/^"|"$/g, ""));
        return ids.includes(String(r[k]));
      }
      return true;
    }),
  );
}

const fetchMock = async (input, init = {}) => {
  const url = new URL(String(input));
  const method = init.method || "GET";
  const table = url.pathname.split("/").pop();
  if (table === "outbound_activities") {
    if (method === "POST") acts.push(JSON.parse(init.body));
    return new Response(null, { status: 201 });
  }
  const rows = matchRows(url);
  if (method === "PATCH") rows.forEach((r) => Object.assign(r, JSON.parse(init.body)));
  if (method === "DELETE") {
    const ids = new Set(rows.map((r) => r.id));
    leads = leads.filter((r) => !ids.has(r.id));
    return json([]);
  }
  return json(rows);
};

beforeEach(() => {
  leads = [
    { id: "l1", name: "Alpha", phone: "8015550101", phone_normalized: "+18015550101", status: "new", notes: "Keep me", follow_up_due: null },
    { id: "l2", name: "Beta", phone: "8015550102", phone_normalized: "+18015550102", status: "contacted", notes: null, follow_up_due: null },
  ];
  acts = [];
  Object.assign(session, {
    user: { id: "u1" },
    error: null,
    client: createClient("https://db.test", "anon", { auth: { persistSession: false }, global: { fetch: fetchMock } }),
  });
});

test("single edit updates table fields", async () => {
  const r = await updateLeadDetails({
    leadId: "l1",
    name: "Alpha Co",
    status: "follow_up",
    followUpDue: "2026-12-31",
    notes: "Call Friday",
  });
  assert.equal(r.ok, true);
  assert.equal(leads[0].name, "Alpha Co");
  assert.equal(leads[0].status, "follow_up");
  assert.equal(leads[0].follow_up_due, "2026-12-31");
  assert.equal(leads[0].notes, "Call Friday");
});

test("bulk edit covers status, follow-up, and appended notes", async () => {
  const r = await bulkUpdateLeads({ ids: ["l1", "l2"], status: "follow_up", followUpDue: "2027-01-02", notes: "Batch note" });
  assert.equal(r.ok, true);
  assert.equal(leads[0].status, "follow_up");
  assert.equal(leads[1].follow_up_due, "2027-01-02");
  assert.equal(leads[0].notes, "Keep me\nBatch note");
  assert.equal(leads[1].notes, "Batch note");
});

test("delete requires confirmation and then removes the lead", async () => {
  const blocked = await deleteLeads(["l1"], false);
  assert.equal(blocked.ok, false);
  assert.equal(leads.length, 2);
  const gone = await deleteLeads(["l1"], true);
  assert.equal(gone.ok, true);
  assert.deepEqual(
    leads.map((r) => r.id),
    ["l2"],
  );
});
