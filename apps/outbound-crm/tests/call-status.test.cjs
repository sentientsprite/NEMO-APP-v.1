const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./load-app.cjs");
const { resolveCallStatus } = require("../lib/call-status.ts");
const { queueHref, leadHref, tableStatusFilter, queueView } = require("../lib/lead-queue.ts");

test("new call leads start as not called", () => {
  const status = resolveCallStatus({ phone_normalized: "+18015550100", status: "new", notes: null }, []);
  assert.equal(status.state, "not_called");
  assert.equal(status.label, "Not called");
});

test("a logged call attempt marks the lead called", () => {
  const status = resolveCallStatus({ phone_normalized: "+18015550100", status: "new", notes: null }, [
    { type: "call_attempt", note: "Call attempt" },
  ]);
  assert.equal(status.state, "called");
});

test("no answer and email-only stay distinct", () => {
  assert.equal(
    resolveCallStatus({ phone_normalized: "+18015550100", status: "no_answer", notes: null }, []).state,
    "no_answer",
  );
  assert.equal(
    resolveCallStatus({ phone_normalized: "lvs:abc", status: "new", notes: null }, []).state,
    "email_only",
  );
  assert.equal(
    resolveCallStatus({ phone_normalized: "+18015550100", status: "contacted", notes: "Emailed Dec 29" }, []).state,
    "not_called",
  );
});

test("table is the default queue and call view stays a second tab", () => {
  assert.equal(queueView(undefined), "table");
  assert.equal(queueView("call"), "call");
  assert.equal(tableStatusFilter(undefined), "all");
  assert.equal(queueHref("all"), "/queue");
  assert.equal(queueHref("new", "call"), "/queue?view=call");
  assert.equal(queueHref("contacted", "call"), "/queue?view=call&status=contacted");
  assert.equal(leadHref("abc", "new", "call"), "/leads/abc?view=call");
});
