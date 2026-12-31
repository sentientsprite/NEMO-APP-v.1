/**
 * Public contact lookup for a Hunter lead that already passed the weak-lead filters.
 * Reads the business website (homepage plus linked about/contact pages) and a
 * BBB profile when search finds one. Saves only a person the page names as
 * owner or marketing manager, and a direct phone only when that page publishes
 * one for that person. No paid people-search or personal-data brokers.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { serpSearch, type SerpHit } from "@/lib/custom-search";
import { isTollFree } from "@/lib/hunter-quality";
import { normalizePhone } from "@/lib/hunter-site-audit";

export type ContactRole = "owner" | "marketing_manager";

export type PublicContact = {
  name: string;
  role: ContactRole;
  sourceUrl: string;
  /** Published direct phone for this person, when it differs from the listing phone. */
  directPhone: string | null;
};

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 400_000;
const MAX_SITE_PAGES = 4;
const OWNER_ROLE = "business owner|co-owner|owner|co-founder|founder|principal|president|ceo";
const MARKETING_ROLE = "marketing manager|marketing director|director of marketing|head of marketing";
const ROLE_WORDS = `${OWNER_ROLE}|${MARKETING_ROLE}`;
const PERSON = String.raw`(?:Mr\.|Mrs\.|Ms\.|Dr\.)?\s*([A-Z][A-Za-z'-]+(?:\s+[A-Z]\.)?\s+[A-Z][A-Za-z'-]+)`;
const PHONE = String.raw`(?:\+?1[\s.-]*)?(?:\(?\d{3}\)?[\s.-]*)\d{3}[\s.-]*\d{4}`;

function roleFromLabel(label: string): ContactRole | null {
  const value = label.toLowerCase().replace(/\s+/g, " ").trim();
  if (new RegExp(`^(?:${MARKETING_ROLE})$`).test(value)) return "marketing_manager";
  if (new RegExp(`^(?:${OWNER_ROLE})$`).test(value)) return "owner";
  return null;
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanPersonName(raw: string, businessName: string): string | null {
  const name = raw.replace(/^(?:mr|mrs|ms|dr)\.?\s+/i, "").replace(/\s+/g, " ").trim();
  if (!/^[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){1,3}$/.test(name)) return null;
  if (/\b(owner|manager|marketing|contact|phone|about|team|staff|llc|inc|company|direct|cell|mobile|email)\b/i.test(name)) return null;
  const person = name.toLowerCase();
  const business = businessName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (business && (person === business || business.includes(person))) return null;
  return name;
}

function formatPhone(digits10: string): string {
  return `(${digits10.slice(0, 3)}) ${digits10.slice(3, 6)}-${digits10.slice(6)}`;
}

function directPhoneFrom(raw: string | null | undefined, listingPhone: string): string | null {
  const digits = normalizePhone(raw);
  if (!digits || isTollFree(digits)) return null;
  if (digits === normalizePhone(listingPhone)) return null;
  return formatPhone(digits);
}

type NamedContact = { name: string; role: ContactRole; index: number };

function pushContact(out: NamedContact[], name: string | null, role: ContactRole | null, index: number) {
  if (!name || !role) return;
  if (out.some((row) => row.name.toLowerCase() === name.toLowerCase() && row.role === role)) return;
  out.push({ name, role, index });
}

function contactsFromText(text: string, businessName: string): NamedContact[] {
  const out: NamedContact[] = [];
  const roleRe = new RegExp(String.raw`\b(${ROLE_WORDS})\b`, "gi");
  const afterName = new RegExp(String.raw`^\s*[:\-–]\s*${PERSON}`);
  const beforeName = new RegExp(String.raw`${PERSON}\s*[,:\-–]\s*$`);
  for (const match of text.matchAll(roleRe)) {
    const role = roleFromLabel(match[1] ?? "");
    const index = match.index ?? 0;
    const after = text.slice(index + match[0].length, index + match[0].length + 48);
    const before = text.slice(Math.max(0, index - 48), index);
    const named = after.match(afterName)?.[1] ?? before.match(beforeName)?.[1] ?? "";
    pushContact(out, cleanPersonName(named, businessName), role, index);
  }
  return out;
}

function walkJson(node: unknown, businessName: string, out: Array<NamedContact & { phone: string | null }>) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkJson(item, businessName, out);
    return;
  }
  const rec = node as Record<string, unknown>;
  const types = Array.isArray(rec["@type"]) ? rec["@type"] : rec["@type"] ? [rec["@type"]] : [];
  const isPerson = types.some((t) => typeof t === "string" && t.replace(/\s+/g, "").toLowerCase() === "person");
  if (isPerson && typeof rec.name === "string") {
    const role = typeof rec.jobTitle === "string" ? roleFromLabel(rec.jobTitle) : null;
    const name = cleanPersonName(rec.name, businessName);
    if (name && role) {
      out.push({
        name,
        role,
        index: 0,
        phone: typeof rec.telephone === "string" ? rec.telephone : null,
      });
    }
  }
  for (const value of Object.values(rec)) walkJson(value, businessName, out);
}

function contactsFromJsonLd(html: string, businessName: string): Array<NamedContact & { phone: string | null }> {
  const out: Array<NamedContact & { phone: string | null }> = [];
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walkJson(JSON.parse(match[1]!), businessName, out);
    } catch {
      /* ignore broken JSON-LD */
    }
  }
  return out;
}

function labeledPhones(text: string): Array<{ digits: string; index: number }> {
  const found: Array<{ digits: string; index: number }> = [];
  const re = new RegExp(
    String.raw`\b(?:direct(?:\s+(?:line|phone|number))?|cell(?:\s+phone)?|mobile|owner(?:'s)?\s+(?:cell|phone|mobile|direct))\b[^0-9A-Za-z]{0,24}(${PHONE})`,
    "gi",
  );
  for (const match of text.matchAll(re)) {
    const digits = normalizePhone(match[1]);
    if (digits) found.push({ digits, index: match.index ?? 0 });
  }
  return found;
}

function phoneNearPerson(text: string, personIndex: number, listingPhone: string): string | null {
  const labeled = labeledPhones(text);
  const near = labeled.find((row) => Math.abs(row.index - personIndex) <= 220);
  if (near) return directPhoneFrom(near.digits, listingPhone);
  return null;
}

function pickContact(
  pages: Array<{ url: string; html: string }>,
  businessName: string,
  listingPhone: string,
): PublicContact | null {
  const found: Array<PublicContact & { rank: number }> = [];
  for (const page of pages) {
    const text = stripHtml(page.html);
    const named = contactsFromText(text, businessName);
    const structured = contactsFromJsonLd(page.html, businessName);
    for (const person of structured) {
      found.push({
        name: person.name,
        role: person.role,
        sourceUrl: page.url,
        directPhone: directPhoneFrom(person.phone, listingPhone) ?? phoneNearPerson(text, person.index, listingPhone),
        rank: person.role === "owner" ? 0 : 1,
      });
    }
    for (const person of named) {
      found.push({
        name: person.name,
        role: person.role,
        sourceUrl: page.url,
        directPhone: phoneNearPerson(text, person.index, listingPhone),
        rank: person.role === "owner" ? 0 : 1,
      });
    }
    // One named person and one labeled direct phone on the same page can be joined
    // even when the label sits outside the nearby window.
    if (named.length === 1 && !found.some((row) => row.name === named[0]!.name && row.directPhone)) {
      const phones = labeledPhones(text);
      if (phones.length === 1) {
        const only = found.find((row) => row.name === named[0]!.name && row.sourceUrl === page.url);
        if (only) only.directPhone = directPhoneFrom(phones[0]!.digits, listingPhone);
      }
    }
  }
  found.sort((a, b) => a.rank - b.rank || Number(Boolean(b.directPhone)) - Number(Boolean(a.directPhone)));
  const best = found[0];
  if (!best) return null;
  return { name: best.name, role: best.role, sourceUrl: best.sourceUrl, directPhone: best.directPhone };
}

function isPrivateAddress(ip: string): boolean {
  if (ip.includes(":")) return !/^[23]/.test(ip.toLowerCase());
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function publicUrl(raw: string, base?: URL): URL | null {
  try {
    const u = new URL(raw, base);
    if (!/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return null;
    if (isIP(u.hostname.replace(/^\[|\]$/g, "")) || !u.hostname.includes(".")) return null;
    return u;
  } catch {
    return null;
  }
}

function baseDomain(host: string): string {
  return host.split(".").slice(-2).join(".");
}

function isBbbHost(host: string): boolean {
  return host === "bbb.org" || host.endsWith(".bbb.org");
}

export function isBbbProfileUrl(raw: string): boolean {
  const url = publicUrl(raw);
  if (!url) return false;
  const host = url.hostname.replace(/^www\./i, "").toLowerCase();
  return isBbbHost(host) && /\/profile\//i.test(url.pathname);
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    out += decoder.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return out;
}

async function fetchPublicPage(raw: string, allowedHost: (host: string) => boolean): Promise<{ url: string; html: string } | null> {
  let url = publicUrl(/^https?:/i.test(raw) ? raw : `https://${raw}`);
  if (!url || !allowedHost(url.hostname.replace(/^www\./i, "").toLowerCase())) return null;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const host = url.hostname.replace(/^www\./i, "").toLowerCase();
      if (!allowedHost(host)) return null;
      const addresses = await lookup(url.hostname, { all: true });
      if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return null;
      const res = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "user-agent": "Mozilla/5.0 (compatible; HunterContact/1.0)", accept: "text/html" },
      });
      const next = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && next) {
        await res.body?.cancel().catch(() => {});
        url = publicUrl(next, url);
        if (!url) return null;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      return { url: url.href, html: await readCapped(res) };
    }
    return null;
  } catch {
    return null;
  }
}

const CONTACT_LINK = /\b(about|contact|team|staff|leadership|our-story|who-we-are|meet)\b/i;

function linkedContactPages(html: string, pageUrl: string, siteHost: string): string[] {
  const found: string[] = [];
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = match[1]!.trim();
    const label = stripHtml(match[2] || "");
    if (!CONTACT_LINK.test(href) && !CONTACT_LINK.test(label)) continue;
    const url = publicUrl(href, new URL(pageUrl));
    if (!url) continue;
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    if (baseDomain(host) !== baseDomain(siteHost)) continue;
    const hrefCanon = `${url.origin}${url.pathname}`.replace(/\/$/, "") || url.origin;
    if (!found.includes(hrefCanon)) found.push(hrefCanon);
  }
  return found;
}

function nameTokens(businessName: string): string[] {
  return businessName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token.length > 2 && !["llc", "inc", "the", "and"].includes(token))
    .slice(0, 3);
}

function bbbHitMatches(hit: SerpHit, businessName: string): boolean {
  if (!isBbbProfileUrl(hit.link)) return false;
  const tokens = nameTokens(businessName);
  if (!tokens.length) return false;
  const hay = `${hit.title} ${hit.link}`.toLowerCase();
  return tokens.every((token) => hay.includes(token));
}

export function bbbProfileFromResults(items: SerpHit[], businessName: string): string | null {
  const hit = items.find((item) => bbbHitMatches(item, businessName));
  return hit?.link ?? null;
}

async function findBbbProfile(opts: {
  businessName: string;
  city: string;
  brandedLinks?: string[] | null;
  search?: (query: string, num?: number) => Promise<{ items: SerpHit[] }>;
}): Promise<string | null> {
  const fromBrand = (opts.brandedLinks ?? [])
    .map((link) => ({ link, title: opts.businessName }))
    .find((hit) => isBbbProfileUrl(hit.link) && nameTokens(opts.businessName).some((token) => hit.link.toLowerCase().includes(token)));
  if (fromBrand) return fromBrand.link;
  const search = opts.search ?? serpSearch;
  try {
    const result = await search(`site:bbb.org "${opts.businessName.replace(/"/g, "")}" ${opts.city}`.trim(), 5);
    return bbbProfileFromResults(result.items, opts.businessName);
  } catch {
    return null;
  }
}

async function readWebsitePages(website: string): Promise<Array<{ url: string; html: string }>> {
  const start = publicUrl(/^https?:/i.test(website) ? website : `https://${website}`);
  if (!start) return [];
  const siteHost = start.hostname.replace(/^www\./i, "").toLowerCase();
  const allowed = (host: string) => baseDomain(host) === baseDomain(siteHost);
  const home = await fetchPublicPage(start.href, allowed);
  if (!home) return [];
  const pages = [home];
  const links = linkedContactPages(home.html, home.url, siteHost).slice(0, MAX_SITE_PAGES - 1);
  const extra = await Promise.all(links.map((link) => fetchPublicPage(link, allowed)));
  for (const page of extra) if (page) pages.push(page);
  return pages;
}

/** Look up a published owner or marketing manager. Null means keep the listing name and phone. */
export async function lookupPublicContact(opts: {
  businessName: string;
  listingPhone: string;
  website?: string | null;
  city: string;
  brandedLinks?: string[] | null;
  search?: (query: string, num?: number) => Promise<{ items: SerpHit[] }>;
}): Promise<PublicContact | null> {
  const pages: Array<{ url: string; html: string }> = [];
  if (opts.website) pages.push(...(await readWebsitePages(opts.website)));

  const bbbUrl = await findBbbProfile({
    businessName: opts.businessName,
    city: opts.city,
    brandedLinks: opts.brandedLinks,
    search: opts.search,
  });
  if (bbbUrl) {
    const profile = await fetchPublicPage(bbbUrl, (host) => isBbbHost(host));
    if (profile) pages.push(profile);
  }

  if (!pages.length) return null;
  return pickContact(pages, opts.businessName, opts.listingPhone);
}
