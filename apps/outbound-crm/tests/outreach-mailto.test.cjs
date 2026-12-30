const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./load-app.cjs");
const {
  firstTouchEmail,
  outreachMailto,
  outreachBusinessName,
  outreachFirstName,
  MAILTO_MAX_LENGTH,
  OUTREACH_BOOKING_URL,
  OUTREACH_FROM_EMAIL,
  OUTREACH_POSTAL_ADDRESS,
  outreachGmailCompose,
} = require("../lib/outreach-mailto.ts");

const sample = {
  name: "Kris Patel",
  company: "Pipe Dream Plumbing Co",
  email: "kris.patel@example.test",
  notes: "Address: 12 Main St, West Jordan, UT 84084, USA",
  profile: {
    address: "12 Main St, West Jordan, UT 84084, USA",
    crm_audit: {
      reportId: "r1",
      city: "West Jordan, UT",
      issues: [
        {
          id: "seo_title",
          title: "Homepage title is only the business name",
          detail: 'your homepage title is just "Pipe Dream Plumbing Co", with no services or city in it',
          openerSafe: true,
        },
      ],
      openerId: "seo_title",
    },
  },
};

function decodeMailto(href) {
  const url = new URL(href);
  assert.equal(url.protocol, "mailto:");
  return {
    to: decodeURIComponent(url.pathname),
    from: url.searchParams.get("from"),
    subject: url.searchParams.get("subject"),
    body: url.searchParams.get("body"),
  };
}

test("first-touch email uses LocalLeadLab copy and lead fields", () => {
  const rendered = firstTouchEmail(sample);
  assert.equal(rendered.to, sample.email);
  assert.equal(rendered.from, OUTREACH_FROM_EMAIL);
  assert.equal(rendered.subject, "Free audit for Pipe Dream Plumbing Co");
  assert.match(rendered.body, /^Hi Kris,/);
  assert.match(rendered.body, /Pipe Dream Plumbing Co in West Jordan/);
  assert.match(rendered.body, /your homepage title is just "Pipe Dream Plumbing Co"/);
  assert.match(rendered.body, /How are most new customers finding you right now\?/);
  assert.match(rendered.body, /Archie/);
  assert.match(rendered.body, /801-659-1117/);
  assert.doesNotMatch(rendered.body, /435-602-9478/);
  assert.doesNotMatch(rendered.body, /franchise/i);
  assert.match(rendered.body, /Personal secretary for Raymond King/);
  assert.match(rendered.body, /LocalLeadLab LLC/);
  assert.match(rendered.body, new RegExp(OUTREACH_FROM_EMAIL));
  assert.match(rendered.body, new RegExp(OUTREACH_POSTAL_ADDRESS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(rendered.body, new RegExp(OUTREACH_BOOKING_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(rendered.body, /reply "stop"/);
  assert.doesNotMatch(rendered.subject + rendered.body, /Prana/i);
});

test("mailto is encoded, stays under the length cap, and has no Prana branding", () => {
  const href = outreachMailto(sample);
  assert.ok(href.startsWith("mailto:"));
  assert.ok(href.length <= MAILTO_MAX_LENGTH);
  assert.equal(href.includes(" "), false);
  assert.equal(href.includes("\n"), false);
  const decoded = decodeMailto(href);
  assert.equal(decoded.to, sample.email);
  assert.equal(decoded.from, OUTREACH_FROM_EMAIL);
  assert.equal(decoded.subject, "Free audit for Pipe Dream Plumbing Co");
  assert.equal(decoded.body, firstTouchEmail(sample).body);
  assert.doesNotMatch(href, /Prana/i);
});

test("Hunter drafts use the top weak-presence finding when no audit exists", () => {
  const lead = {
    name: "HB HVAC Services Utah",
    company: "HB HVAC Services Utah",
    email: "office@hbhvac.example",
    notes: null,
    profile: {
      address: "100 State St, Salt Lake City, UT 84101, USA",
      weakness_score: 61,
      weakness_signals: [{ code: "NO_WEBSITE", category: "no_website", points: 35, evidence: "No website listed on Google Business Profile" }],
    },
  };
  const rendered = firstTouchEmail(lead);
  assert.match(rendered.body, /One thing stood out: No website listed on Google Business Profile/);
});

test("Hunter leads without a person name greet with Hi there", () => {
  const lead = {
    name: "HB HVAC Services Utah",
    company: "HB HVAC Services Utah",
    email: "office@hbhvac.example",
    notes: null,
    profile: { address: "100 State St, Salt Lake City, UT 84101, USA" },
  };
  assert.equal(outreachFirstName(lead), null);
  assert.equal(outreachBusinessName(lead), "HB HVAC Services Utah");
  const rendered = firstTouchEmail(lead);
  assert.equal(rendered.subject, "Free audit for HB HVAC Services Utah");
  assert.match(rendered.body, /^Hi there,/);
  assert.match(rendered.body, /HB HVAC Services Utah in Salt Lake City/);
  assert.doesNotMatch(rendered.body, /One thing stood out/);
});

test("Gmail compose opens a draft with the prospect address and template", () => {
  const href = outreachGmailCompose(sample);
  const url = new URL(href);
  assert.equal(url.origin, "https://mail.google.com");
  assert.equal(url.searchParams.get("view"), "cm");
  assert.equal(url.searchParams.get("to"), sample.email);
  assert.equal(url.searchParams.get("su"), "Free audit for Pipe Dream Plumbing Co");
  assert.match(url.searchParams.get("body"), /Hi Kris,/);
  assert.match(url.searchParams.get("body"), /Archie/);
  assert.equal(outreachGmailCompose({ name: "Solo Shop", company: null, email: null }), null);
});

test("missing company, city, and email use fallbacks", () => {
  assert.equal(outreachMailto({ name: "Solo Shop", company: null, email: null }), null);
  const rendered = firstTouchEmail({
    name: "",
    company: null,
    email: "hello@example.test",
    notes: null,
    profile: null,
  });
  assert.equal(rendered.subject, "Free audit for your business");
  assert.match(rendered.body, /^Hi there,/);
  assert.match(rendered.body, /your business's website and Google listing/);
});

test("long findings are dropped before the mailto grows past the cap", () => {
  const lead = {
    ...sample,
    company: "A".repeat(80),
    profile: {
      ...sample.profile,
      crm_audit: {
        ...sample.profile.crm_audit,
        issues: [
          {
            id: "seo_title",
            title: "Long finding",
            detail: "x".repeat(400),
            openerSafe: true,
          },
        ],
      },
    },
  };
  const href = outreachMailto(lead);
  assert.ok(href.length <= MAILTO_MAX_LENGTH);
  const decoded = decodeMailto(href);
  assert.ok(decoded.body.includes(OUTREACH_POSTAL_ADDRESS));
  assert.ok(decoded.body.includes('reply "stop"'));
});
