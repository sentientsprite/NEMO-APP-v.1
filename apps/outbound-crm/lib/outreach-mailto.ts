/**
 * LocalLeadLab first-touch outreach as a mailto: link.
 * Opens the user's mail app only — this module never sends email.
 */
import { publicAuditGaps, readAuditView } from "@/lib/audit-report";
import { leadLocation } from "@/lib/lead-location";
import { resolveLeadProfile } from "@/lib/lead-profile";
import type { OutboundLead } from "@/lib/types";

export const OUTREACH_FROM_EMAIL = "admin@local-lead-lab.com";
export const OUTREACH_BOOKING_URL = "https://calendar.app.google/EnibBKmk15hhc7KUA";
export const OUTREACH_POSTAL_ADDRESS = "7533 S Center View Ct, Ste R, West Jordan, UT 84084";
export const OUTREACH_PHONE = "801-659-1117";
/** Practical mailto cap so desktop and mobile mail apps still open the draft. */
export const MAILTO_MAX_LENGTH = 1800;

const FINDING_MAX = 160;
const BUSINESS_FALLBACK = "your business";

export type OutreachLead = Pick<OutboundLead, "name" | "company" | "email" | "notes" | "profile" | "external_id">;

export type FirstTouchEmail = {
  to: string;
  from: string;
  subject: string;
  body: string;
};

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function clip(value: string, max: number): string {
  const s = value.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function cityName(raw: string | null | undefined): string | null {
  const s = text(raw);
  if (!s) return null;
  return s.split(",")[0]!.trim() || null;
}

/** Business name: company, then lead name, then a generic fallback. */
export function outreachBusinessName(lead: Pick<OutreachLead, "name" | "company">): string {
  return text(lead.company) || text(lead.name) || BUSINESS_FALLBACK;
}

/**
 * Owner first name only when the CRM stored a person in `name` and a different
 * business in `company`. Hunter rows use the business as both, so those greet
 * with "Hi there".
 */
export function outreachFirstName(lead: Pick<OutreachLead, "name" | "company">): string | null {
  const name = text(lead.name);
  const company = text(lead.company);
  if (!name || !company || name.toLowerCase() === company.toLowerCase()) return null;
  if (/\d/.test(name) || name.split(/\s+/).length > 4) return null;
  if (/\b(llc|inc|co|corp|ltd|pllc|pc|company|services|group)\b/i.test(name)) return null;
  const first = name.split(/\s+/)[0]!.replace(/[^A-Za-z'-]/g, "");
  if (first.length < 2) return null;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function outreachCity(lead: OutreachLead): string | null {
  const profile = resolveLeadProfile(lead);
  const view = readAuditView(profile?.crm_audit);
  const fromView = cityName(view?.city);
  if (fromView) return fromView;

  const inbound = profile?.instant_audit_inbound ?? profile?.instant_audit;
  if (inbound && typeof inbound === "object" && !Array.isArray(inbound)) {
    const input = (inbound as { input?: { city?: unknown } }).input;
    const fromAudit = cityName(typeof input?.city === "string" ? input.city : null);
    if (fromAudit) return fromAudit;
  }

  return cityName(leadLocation(profile?.address, profile?.maps_query)?.city);
}

function findingFromLead(lead: OutreachLead): string | null {
  const profile = resolveLeadProfile(lead);
  const view = readAuditView(profile?.crm_audit);
  if (view) {
    const opener = view.issues.find((i) => i.id === view.openerId) ?? view.issues.find((i) => i.openerSafe);
    const raw = text(opener?.detail) || text(opener?.title);
    if (raw) return clip(raw.replace(/[.]+$/, ""), FINDING_MAX);
  }

  const gaps = publicAuditGaps(profile?.instant_audit) ?? publicAuditGaps(profile?.instant_audit_inbound);
  const gap = gaps?.[0];
  const raw = text(gap?.detail) || text(gap?.title);
  if (raw) return clip(raw.replace(/[.]+$/, ""), FINDING_MAX);

  const finding = profile?.weakness_signals?.find((s) => text(s.evidence));
  return finding ? clip(finding.evidence.replace(/[.]+$/, ""), FINDING_MAX) : null;
}

function ranAuditSentence(business: string, city: string | null): string {
  if (city) {
    return `We ran the website and Google listing for ${business} in ${city} through our free Instant Audit.`;
  }
  return `We ran ${business}'s website and Google listing through our free Instant Audit.`;
}

function signatureBlock(): string {
  return [
    "Archie",
    "Personal secretary for Raymond King",
    "LocalLeadLab LLC",
    OUTREACH_FROM_EMAIL,
    OUTREACH_POSTAL_ADDRESS,
    OUTREACH_PHONE,
    `Book a time with Raymond: ${OUTREACH_BOOKING_URL}`,
    "",
    'This is a solicitation. If you\'d rather not hear from us, reply "stop" and we won\'t email again.',
  ].join("\n");
}

function buildBody(opts: {
  greeting: string;
  business: string;
  city: string | null;
  finding: string | null;
}): string {
  const stoodOut = opts.finding ? ` One thing stood out: ${opts.finding}.` : "";
  return [
    `Hi ${opts.greeting},`,
    "",
    `I'm Archie, personal secretary for Raymond King at LocalLeadLab in Salt Lake. ${ranAuditSentence(opts.business, opts.city)}${stoodOut}`,
    "",
    "How are most new customers finding you right now?",
    "",
    "The audit is one page with the top fixes. Want me to send it over?",
    "",
    signatureBlock(),
  ].join("\n");
}

/** Render the LocalLeadLab first-touch subject and body for one lead. */
export function firstTouchEmail(lead: OutreachLead): FirstTouchEmail | null {
  const to = text(lead.email);
  if (!to) return null;

  const business = outreachBusinessName(lead);
  const first = outreachFirstName(lead);
  const city = outreachCity(lead);
  const finding = findingFromLead(lead);
  const greeting = first || "there";

  return {
    to,
    from: OUTREACH_FROM_EMAIL,
    subject: `Free audit for ${business}`,
    body: buildBody({ greeting, business, city, finding }),
  };
}

function encodeMailto(email: FirstTouchEmail): string {
  return (
    `mailto:${encodeURIComponent(email.to)}` +
    `?from=${encodeURIComponent(email.from)}` +
    `&subject=${encodeURIComponent(email.subject)}` +
    `&body=${encodeURIComponent(email.body)}`
  );
}

/** Gmail compose URL so the owner lands in a draft they can review and send. */
export function outreachGmailCompose(lead: OutreachLead): string | null {
  const rendered = firstTouchEmail(lead);
  if (!rendered) return null;
  const params = new URLSearchParams({
    view: "cm",
    fs: "1",
    to: rendered.to,
    su: rendered.subject,
    body: rendered.body,
  });
  return `https://mail.google.com/mail/?${params.toString()}`;
}

/**
 * mailto: href for the first-touch draft. Returns null when the lead has no email.
 * Drops the finding, then the city, if the encoded URL would be too long.
 */
export function outreachMailto(lead: OutreachLead): string | null {
  const rendered = firstTouchEmail(lead);
  if (!rendered) return null;

  let href = encodeMailto(rendered);
  if (href.length <= MAILTO_MAX_LENGTH) return href;

  const business = outreachBusinessName(lead);
  const greeting = outreachFirstName(lead) || "there";
  const city = outreachCity(lead);

  href = encodeMailto({
    ...rendered,
    body: buildBody({ greeting, business, city, finding: null }),
  });
  if (href.length <= MAILTO_MAX_LENGTH) return href;

  href = encodeMailto({
    ...rendered,
    subject: `Free audit for ${clip(business, 60)}`,
    body: buildBody({ greeting, business: clip(business, 60), city: null, finding: null }),
  });
  return href;
}
