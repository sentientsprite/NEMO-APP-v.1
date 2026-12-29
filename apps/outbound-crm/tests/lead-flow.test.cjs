const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { createClient } = require("@supabase/supabase-js");
const { session } = require("./load-app.cjs");
const { recordLeadAction } = require("../app/actions/leads.ts");
const { pickNextLead } = require("../lib/lead-queue.ts");
const { dialableNumber, googleVoiceHref, isMobileDevice, telHref } = require("../lib/phone.ts");

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
let leads, acts, failTable;

const fetchMock = async (input, init = {}) => {
  const url = new URL(String(input));
  const method = init.method || "GET";
  const table = url.pathname.split("/").pop();
  if (method !== "GET" && failTable === table) return json({ code: "XX", message: "no" }, 500);
  if (table === "outbound_activities") {
    acts.push(JSON.parse(init.body));
    return new Response(null, { status: 201 });
  }
  const rows = leads.filter((r) => [...url.searchParams].every(([k, v]) => !v.startsWith("eq.") || r[k] === v.slice(3)));
  if (method === "PATCH") rows.forEach((r) => Object.assign(r, JSON.parse(init.body)));
  return json(rows);
};

beforeEach(() => {
  leads = [3, 2, 1].map((n) => ({ id: `l${n}`, name: `L${n}`, status: "new", created_at: `2026-12-0${n}T00:00:00Z` }));
  acts = [];
  failTable = null;
  Object.assign(session, { user: { id: "u1" }, error: null, client: createClient("https://db.test", "anon", { auth: { persistSession: false }, global: { fetch: fetchMock } }) });
});

test("calling links", () => {
  assert.equal(googleVoiceHref("+18015550100"), "https://voice.google.com/u/0/calls?a=nc,%2B18015550100");
  assert.equal(telHref("+18015550100"), "tel:+18015550100");
  assert.equal(dialableNumber("spryte:abc1234567"), null);
  assert.equal(dialableNumber("lvs:1234567"), null);
  assert.equal(isMobileDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140 Safari/537.36"), false);
  assert.equal(isMobileDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148"), true);
  assert.equal(isMobileDevice("Mozilla/5.0 (Linux; Android 15) Mobile Safari/537.36"), true);
});

test("next lead follows queue order and wraps", () => {
  assert.equal(pickNextLead(leads, leads[0]).id, "l2");
  assert.equal(pickNextLead(leads, leads[2]).id, "l3");
  assert.equal(pickNextLead([leads[0]], leads[0]), null);
});

test("outcome saves the note and advances", async () => {
  const r = await recordLeadAction({ leadId: "l3", note: " Call Friday ", status: "follow_up", advanceFrom: "new" });
  assert.equal(r.nextHref, "/leads/l2");
  assert.equal(leads[0].status, "follow_up");
  assert.deepEqual(acts.map((a) => [a.type, a.note]), [["note", "Call Friday"], ["status_change", null]]);
  await recordLeadAction({ leadId: "l2", call: true, note: "Left voicemail" });
  assert.equal(leads[1].status, "no_answer");
  assert.equal((await recordLeadAction({ leadId: "l1", ladder: "call_booked", advanceFrom: "new" })).nextHref, "/queue");
  assert.equal(leads[2].status, "meeting_booked");
});

test("failures are reported", async () => {
  failTable = "outbound_activities";
  assert.equal((await recordLeadAction({ leadId: "l3", note: "x" })).ok, false);
  failTable = "outbound_leads";
  const r = await recordLeadAction({ leadId: "l3", note: "x", status: "contacted" });
  assert.equal(r.ok, false);
  assert.equal(r.noteSaved, true);
  session.user = null;
  assert.match((await recordLeadAction({ leadId: "l3", note: "x" })).error, /session expired/);
});
