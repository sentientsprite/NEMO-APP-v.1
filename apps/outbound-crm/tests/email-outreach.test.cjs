const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./load-app.cjs");
const { resolveEmailOutreach, noteRecordsEmailSent } = require("../lib/email-outreach.ts");

test("stored Emailed notes count as emailed, call-only notes do not", () => {
  assert.equal(noteRecordsEmailSent("Emailed Dec 29, call Dec 30 (2026).\nTrade: HVAC"), true);
  assert.equal(noteRecordsEmailSent("Call Dec 30 (2026) (no email).\nTrade: HVAC"), false);
  assert.equal(noteRecordsEmailSent("Contacted by phone"), false);

  const emailed = resolveEmailOutreach(
    { notes: "Emailed Dec 29, call Dec 30 (2026)." },
    [],
  );
  assert.equal(emailed.state, "emailed");
  assert.equal(emailed.label, "Emailed");
  assert.equal(emailed.evidence, "outreach_note");

  const notEmailed = resolveEmailOutreach({ notes: "Call Dec 30 (2026) (no email)." }, [
    { type: "note", note: "Call Dec 30 (2026) (no email)." },
  ]);
  assert.equal(notEmailed.state, "not_emailed");
  assert.equal(notEmailed.label, "Not emailed");
});

test("draft opened is not treated as emailed", () => {
  const draft = resolveEmailOutreach({ notes: null, email_draft_opened_at: "2026-12-30T18:00:00Z" }, [
    { type: "email_draft_opened", note: "Draft opened for review. Email not sent." },
  ]);
  assert.equal(draft.state, "draft_opened");
  assert.equal(draft.label, "Draft opened");
});

test("emailed_at and email_sent win over a later draft", () => {
  assert.equal(resolveEmailOutreach({ notes: null, emailed_at: "2026-12-29T18:00:00Z" }).state, "emailed");
  assert.equal(
    resolveEmailOutreach({ notes: null }, [{ type: "email_sent", note: "Emailed. Marked after send." }]).state,
    "emailed",
  );
});
