/**
 * Weak-presence website audit for Hunter.
 * Port of daniel-assistant hunter/site_audit.py from PR 32: NAP, sitemap,
 * and homepage infrastructure. No website scores +35 and skips HTTP checks.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { hostnameFromUrl } from "@/lib/custom-search";
import { isDirectoryHost } from "@/lib/hunter-quality";
import { KNOWN_CITIES, locationFromAddress } from "@/lib/lead-location";

export type WeakSignal = {
  code: string;
  category: string;
  points: number;
  evidence: string;
};

export type SiteAudit = {
  hasWebsite: boolean;
  url: string;
  domain: string;
  fetchOk: boolean;
  signals: WeakSignal[];
};

type FetchResult = {
  ok: boolean;
  status: number;
  body: string;
  headers: Record<string, string>;
  finalUrl: string;
  elapsedMs: number;
  error?: string;
};

const TIMEOUT_MS = 6_000;
const MAX_BYTES = 600_000;
const SLOW_MS = 3_000;
const LOCAL_BUSINESS = new Set([
  "localbusiness",
  "hvacbusiness",
  "plumber",
  "electrician",
  "roofingcontractor",
  "homeandconstructionbusiness",
  "generalcontractor",
  "professionalservice",
]);
const GENERIC_TITLE = /^(home|homepage|welcome|index|untitled|website|new page)$/i;
const PLACEHOLDERS: Array<[string, RegExp]> = [
  ["lorem ipsum", /\blorem ipsum\b/i],
  ["your company name", /\byour (company|business) name\b/i],
  ["coming soon", /\b(coming soon|under construction|website coming soon)\b/i],
];
const JS_SHELL = /<(div|main)[^>]*(id|class)=["'][^"']*(root|app|__next)[^"']*["']/i;
const CTA_TEXT = /\b(call|contact|estimate|quote|book|schedule|get started)\b/i;
const UTAH_CITIES = new Set(KNOWN_CITIES.map((c) => c.toLowerCase()));

export function normalizePhone(phone: string | null | undefined): string {
  const digits = String(phone ?? "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return ten.length === 10 ? ten : "";
}

function formatPhone(digits10: string): string {
  return digits10.length === 10 ? `(${digits10.slice(0, 3)}) ${digits10.slice(3, 6)}-${digits10.slice(6)}` : digits10;
}

function extractPhones(text: string): Set<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(/(?:\+?1[\s.-]*)?(?:\(?\d{3}\)?[\s.-]*)\d{3}[\s.-]*\d{4}/g)) {
    const phone = normalizePhone(match[0]);
    if (phone) found.add(phone);
  }
  return found;
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function metaContent(html: string, name: string): string {
  const re = new RegExp(
    `<meta\\b[^>]*(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)["'][^>]*>|<meta\\b[^>]*content=["']([^"']*)["'][^>]*(?:name|property)=["']${name}["'][^>]*>`,
    "i",
  );
  const match = html.match(re);
  return (match?.[1] || match?.[2] || "").trim();
}

function walkJson(node: unknown, out: { phones: Array<[string, string]>; addresses: Array<{ city: string; street_number: string; raw: string; source: string }>; types: Set<string> }, source: string) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkJson(item, out, source);
    return;
  }
  const rec = node as Record<string, unknown>;
  const typeVal = rec["@type"];
  for (const t of Array.isArray(typeVal) ? typeVal : typeVal ? [typeVal] : []) {
    if (typeof t === "string") out.types.add(t.replace(/\s+/g, "").toLowerCase());
  }
  const phone = typeof rec.telephone === "string" ? normalizePhone(rec.telephone) : "";
  if (phone) out.phones.push([phone, source]);
  const addr = rec.address;
  if (typeof addr === "string") {
    const parsed = locationFromAddress(addr);
    const num = addr.match(/\b(\d{1,6})\b/)?.[1] ?? "";
    out.addresses.push({ city: parsed?.city.toLowerCase() ?? "", street_number: num, raw: addr, source });
  } else if (addr && typeof addr === "object") {
    const a = addr as Record<string, unknown>;
    const street = typeof a.streetAddress === "string" ? a.streetAddress : "";
    const city = typeof a.addressLocality === "string" ? a.addressLocality : "";
    out.addresses.push({
      city: city.toLowerCase(),
      street_number: street.match(/\b(\d{1,6})\b/)?.[1] ?? "",
      raw: [street, city].filter(Boolean).join(", "),
      source,
    });
  }
  for (const value of Object.values(rec)) walkJson(value, out, source);
}

function extractStructured(html: string) {
  const out = {
    phones: [] as Array<[string, string]>,
    addresses: [] as Array<{ city: string; street_number: string; raw: string; source: string }>,
    types: new Set<string>(),
  };
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walkJson(JSON.parse(match[1]!), out, "JSON-LD");
    } catch {
      /* ignore broken JSON-LD */
    }
  }
  const ogPhone = metaContent(html, "og:phone_number") || metaContent(html, "business:contact_data:phone_number");
  const phone = normalizePhone(ogPhone);
  if (phone) out.phones.push([phone, "OpenGraph"]);
  return out;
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

async function safeFetch(raw: string, follow: boolean): Promise<FetchResult> {
  const start = Date.now();
  let url = publicUrl(/^https?:/i.test(raw) ? raw : `https://${raw}`);
  if (!url) return { ok: false, status: 0, body: "", headers: {}, finalUrl: raw, elapsedMs: 0, error: "invalid_url" };
  try {
    for (let hop = 0; hop <= 4; hop++) {
      const addresses = await lookup(url.hostname, { all: true });
      if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
        return { ok: false, status: 0, body: "", headers: {}, finalUrl: url.href, elapsedMs: Date.now() - start, error: "blocked_host" };
      }
      const res = await fetch(url, {
        redirect: follow ? "manual" : "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "user-agent": "Mozilla/5.0 (compatible; HunterAudit/1.0)", accept: "text/html,application/xml,text/plain" },
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      const next = headers.location;
      if (follow && res.status >= 300 && res.status < 400 && next) {
        await res.body?.cancel().catch(() => {});
        url = publicUrl(next, url);
        if (!url) return { ok: false, status: res.status, body: "", headers, finalUrl: raw, elapsedMs: Date.now() - start, error: "bad_redirect" };
        continue;
      }
      const body = await readCapped(res);
      return {
        ok: res.ok,
        status: res.status,
        body,
        headers,
        finalUrl: url.href,
        elapsedMs: Date.now() - start,
      };
    }
    return { ok: false, status: 0, body: "", headers: {}, finalUrl: raw, elapsedMs: Date.now() - start, error: "too_many_redirects" };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      body: "",
      headers: {},
      finalUrl: url?.href ?? raw,
      elapsedMs: Date.now() - start,
      error: e instanceof Error ? e.name : "fetch_failed",
    };
  }
}

function napSignals(
  record: { phone?: string | null; address?: string | null; city?: string | null },
  visible: string,
  structured: ReturnType<typeof extractStructured>,
): WeakSignal[] {
  const signals: WeakSignal[] = [];
  const googlePhone = normalizePhone(record.phone);
  const parsed = locationFromAddress(record.address);
  const googleCity = (record.city || parsed?.city || "").toLowerCase().replace(/\b(?:utah|ut)\b/g, "").trim();
  const streetNumber = (record.address ?? "").match(/\b(\d{1,6})\b/)?.[1] ?? "";
  const visiblePhones = extractPhones(visible);

  let phoneEvidence = "";
  if (googlePhone) {
    for (const [hidden, src] of structured.phones) {
      if (hidden !== googlePhone) {
        phoneEvidence = `Website hidden metadata (${src}) lists phone ${formatPhone(hidden)}, while Google lists ${formatPhone(googlePhone)}`;
        break;
      }
    }
    if (!phoneEvidence && visiblePhones.size && !visiblePhones.has(googlePhone)) {
      phoneEvidence = `Website shows phone ${formatPhone([...visiblePhones][0]!)}, while Google lists ${formatPhone(googlePhone)}`;
    }
  }
  if (phoneEvidence) signals.push({ code: "NAP_PHONE_MISMATCH", category: "nap", points: 10, evidence: phoneEvidence });

  let addrEvidence = "";
  if (googleCity || streetNumber) {
    for (const hidden of structured.addresses) {
      if (googleCity && hidden.city && hidden.city !== googleCity) {
        addrEvidence = `Website hidden metadata (${hidden.source}) lists ${hidden.city}, while Google shows ${googleCity}`;
        break;
      }
      if (streetNumber && hidden.street_number && hidden.street_number !== streetNumber) {
        addrEvidence = `Website hidden metadata (${hidden.source}) lists street ${hidden.raw}, while Google shows ${record.address}`;
        break;
      }
    }
    if (!addrEvidence && googleCity) {
      const hasCity = new RegExp(`\\b${googleCity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(visible);
      if (!hasCity) {
        const match = visible.match(/\b([A-Za-z][A-Za-z\s]{2,25}),\s*(?:UT|Utah)\b(?:\s+\d{5})?/);
        const visCity = match?.[1]?.replace(/\s+/g, " ").trim().toLowerCase() ?? "";
        if (visCity && UTAH_CITIES.has(visCity) && visCity !== googleCity) {
          addrEvidence = `Website shows ${visCity}, UT, while Google lists ${googleCity}, UT`;
        }
      }
    }
  }
  if (addrEvidence) signals.push({ code: "NAP_ADDRESS_MISMATCH", category: "nap", points: 10, evidence: addrEvidence });

  if (!signals.length && (googlePhone || streetNumber)) {
    const phoneFound = Boolean(googlePhone && (visiblePhones.has(googlePhone) || structured.phones.some(([p]) => p === googlePhone)));
    const addrFound = Boolean(
      (streetNumber && visible.includes(streetNumber)) ||
        (googleCity && new RegExp(`\\b${googleCity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(visible)),
    );
    if (!phoneFound && !addrFound && visiblePhones.size === 0) {
      signals.push({
        code: "NAP_MISSING_ON_SITE",
        category: "nap",
        points: 5,
        evidence: "Homepage shows neither the business phone nor address from Google",
      });
    }
  }
  return signals;
}

const TECHNICAL_SAVE_CODES = new Set([
  "SITE_FETCH_FAILED",
  "BROKEN_PAGE",
  "MISSING_TITLE",
  "MISSING_META_DESCRIPTION",
  "ROBOTS_NOINDEX",
  "ROBOTS_BLOCKED",
  "SITEMAP_MISSING",
  "SITEMAP_INVALID_XML",
  "SITEMAP_EMPTY",
  "NO_HTTPS",
  "NO_TAG_MANAGER_OR_ANALYTICS",
]);

const TAG_MANAGER_OR_ANALYTICS =
  /googletagmanager\.com\/(?:gtm\.js|gtag\/js|ns\.html)|google-analytics\.com\/(?:analytics|ga|g\/collect|collect)|google-analytics\.com\/analytics\.js|\bGTM-[A-Z0-9]+\b|\bUA-\d+-\d+\b|\bG-[A-Z0-9]{6,}\b|gtag\s*\(|GoogleAnalyticsObject|google_analytics/i;

/** True when the save crawl found a technical website problem worth pitching. */
export function hasTechnicalWebsiteProblem(signals: Array<{ code: string }>): boolean {
  return signals.some((signal) => TECHNICAL_SAVE_CODES.has(signal.code));
}

function hasTagManagerOrAnalytics(html: string): boolean {
  return TAG_MANAGER_OR_ANALYTICS.test(html);
}

type RobotsRule = { allow: boolean; path: string };
type RobotsGroup = { agents: string[]; rules: RobotsRule[] };

function parseRobotsGroups(body: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (key === "user-agent") {
      if (!current || current.rules.length) {
        current = { agents: [value.toLowerCase()], rules: [] };
        groups.push(current);
      } else {
        current.agents.push(value.toLowerCase());
      }
    } else if ((key === "allow" || key === "disallow") && current) {
      current.rules.push({ allow: key === "allow", path: value });
    }
  }
  return groups;
}

function robotsRuleMatches(rulePath: string, path: string): boolean {
  if (!rulePath) return false;
  const anchored = rulePath.endsWith("$");
  const pattern = (anchored ? rulePath.slice(0, -1) : rulePath).replace(/\*/g, "");
  if (!pattern) return false;
  if (anchored) return path === pattern || (pattern.endsWith("/") && path === pattern.slice(0, -1));
  return path === pattern || path.startsWith(pattern) || (pattern !== "/" && `${path}/` === pattern);
}

/** True when robots.txt blocks Googlebot from the homepage. A missing robots file is not a block. */
export function robotsBlocksGooglebot(body: string, path = "/"): boolean {
  const groups = parseRobotsGroups(body);
  const googlebot = groups.filter((group) => group.agents.some((agent) => agent === "googlebot" || agent.startsWith("googlebot")));
  const star = groups.filter((group) => group.agents.includes("*"));
  const use = googlebot.length ? googlebot : star;
  let winner: RobotsRule | null = null;
  for (const group of use) {
    for (const rule of group.rules) {
      if (!robotsRuleMatches(rule.path, path)) continue;
      if (!winner || rule.path.length > winner.path.length || (rule.path.length === winner.path.length && rule.allow)) {
        winner = rule;
      }
    }
  }
  return Boolean(winner && !winner.allow);
}

function sitemapSignals(origin: string, robots: FetchResult, sitemap: FetchResult, sitemapUrl: string, declared: boolean): WeakSignal[] {
  if (!sitemap.ok || sitemap.status >= 400 || !sitemap.body.trim()) {
    const detail = sitemap.error || (sitemap.status ? `HTTP ${sitemap.status}` : "unreachable");
    return [{ code: "SITEMAP_MISSING", category: "sitemap", points: 8, evidence: `Sitemap missing or unreachable at ${sitemapUrl} (${detail})` }];
  }
  const body = sitemap.body.trim();
  if (!/^<\?xml|^<urlset|^<sitemapindex/i.test(body)) {
    return [{ code: "SITEMAP_INVALID_XML", category: "sitemap", points: 8, evidence: `Sitemap at ${sitemapUrl} is not valid XML` }];
  }
  const root = body.match(/<(urlset|sitemapindex)\b/i)?.[1]?.toLowerCase();
  if (!root) {
    return [{ code: "SITEMAP_INVALID_XML", category: "sitemap", points: 8, evidence: `Sitemap at ${sitemapUrl} has an unexpected root tag` }];
  }
  const entries = root === "urlset" ? [...body.matchAll(/<url\b/gi)].length : [...body.matchAll(/<sitemap\b/gi)].length;
  if (!entries) {
    return [{ code: "SITEMAP_EMPTY", category: "sitemap", points: 6, evidence: `Sitemap at ${sitemapUrl} is valid XML but contains 0 entries` }];
  }
  if (!declared) {
    return [{ code: "ROBOTS_NO_SITEMAP", category: "sitemap", points: 2, evidence: `robots.txt does not list a Sitemap directive (found ${sitemapUrl})` }];
  }
  void origin;
  void robots;
  return [];
}

export function realWebsite(website: string | null | undefined): string | null {
  const raw = (website ?? "").trim();
  if (!raw || raw.startsWith("(listed")) return null;
  const host = hostnameFromUrl(raw);
  if (!host || isDirectoryHost(host)) return null;
  return raw;
}

/** Audit a listing website, or score no-website without HTTP. */
export async function auditWebsite(record: {
  website?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
}): Promise<SiteAudit> {
  const website = realWebsite(record.website);
  if (!website) {
    return {
      hasWebsite: false,
      url: "",
      domain: "",
      fetchOk: false,
      signals: [{ code: "NO_WEBSITE", category: "no_website", points: 35, evidence: "No website listed on Google Business Profile" }],
    };
  }

  const url = /^https?:/i.test(website) ? website : `https://${website}`;
  const domain = hostnameFromUrl(url) ?? "";
  const home = await safeFetch(url, true);
  if (!home.ok) {
    const code = home.status >= 400 ? "BROKEN_PAGE" : "SITE_FETCH_FAILED";
    return {
      hasWebsite: true,
      url,
      domain,
      fetchOk: false,
      signals: [{
        code,
        category: "website_infra",
        points: 18,
        evidence: `Website ${domain} failed to load (${home.error || `HTTP ${home.status}`})`,
      }],
    };
  }

  const signals: WeakSignal[] = [];
  const finalUrl = home.finalUrl || url;
  const parsed = new URL(finalUrl);
  if (parsed.protocol !== "https:") {
    signals.push({ code: "NO_HTTPS", category: "website_infra", points: 8, evidence: `Website ${domain} serves over insecure HTTP instead of HTTPS` });
  } else {
    const probe = await safeFetch(`http://${parsed.host}/`, false);
    const loc = (probe.headers.location || "").toLowerCase();
    if (probe.status === 200 && !loc.startsWith("https://")) {
      signals.push({
        code: "NO_HTTP_TO_HTTPS_REDIRECT",
        category: "website_infra",
        points: 4,
        evidence: `http://${parsed.host} does not redirect to HTTPS`,
      });
    }
  }
  if (home.elapsedMs > SLOW_MS) {
    signals.push({
      code: "SITE_SLOW",
      category: "website_infra",
      points: 4,
      evidence: `Homepage took ${(home.elapsedMs / 1000).toFixed(1)}s to respond`,
    });
  }

  const html = home.body || "";
  const visible = stripHtml(html);
  const structured = extractStructured(html);
  const robotsMeta = `${home.headers["x-robots-tag"] || ""} ${metaContent(html, "robots")}`.toLowerCase();
  if (robotsMeta.includes("noindex")) {
    signals.push({ code: "ROBOTS_NOINDEX", category: "website_infra", points: 10, evidence: "Homepage has a robots noindex directive blocking Google indexing" });
  }
  if (visible.length < 100 && JS_SHELL.test(html)) {
    signals.push({ code: "SITE_JS_EMPTY", category: "website_infra", points: 8, evidence: "Homepage appears blank to crawlers until JavaScript runs" });
  }
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
  if (!title) signals.push({ code: "MISSING_TITLE", category: "website_infra", points: 4, evidence: "Homepage is missing a <title> tag" });
  else if (GENERIC_TITLE.test(title)) {
    signals.push({ code: "GENERIC_TITLE", category: "website_infra", points: 3, evidence: `Homepage uses a generic page title ('${title.slice(0, 50)}')` });
  }
  if (!metaContent(html, "description")) {
    signals.push({ code: "MISSING_META_DESCRIPTION", category: "website_infra", points: 3, evidence: "Homepage is missing a meta description for Google search results" });
  }
  if (!hasTagManagerOrAnalytics(html)) {
    signals.push({
      code: "NO_TAG_MANAGER_OR_ANALYTICS",
      category: "website_infra",
      points: 8,
      evidence: "Homepage has no Google Tag Manager and no analytics tag",
    });
  }
  if (!/<h1\b[^>]*>[\s\S]*?\S[\s\S]*?<\/h1>/i.test(html)) {
    signals.push({ code: "MISSING_H1", category: "website_infra", points: 3, evidence: "Homepage has no main H1 headline" });
  }
  if (!metaContent(html, "viewport")) {
    signals.push({ code: "MISSING_VIEWPORT", category: "website_infra", points: 3, evidence: "Homepage is missing a mobile viewport meta tag" });
  }
  for (const [label, pat] of PLACEHOLDERS) {
    if (pat.test(visible)) {
      signals.push({ code: "TEMPLATE_PLACEHOLDER_TEXT", category: "website_infra", points: 6, evidence: `Homepage still contains template placeholder text (${label})` });
      break;
    }
  }
  if (![...structured.types].some((t) => LOCAL_BUSINESS.has(t))) {
    signals.push({ code: "NO_LOCAL_BUSINESS_SCHEMA", category: "website_infra", points: 3, evidence: "Homepage has no LocalBusiness JSON-LD schema markup" });
  }
  let brokenCta = false;
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = match[1]!.trim();
    const text = stripHtml(match[2] || "");
    if (href.toLowerCase().startsWith("tel:") && !normalizePhone(href.slice(4))) brokenCta = true;
    else if (["", "#", "javascript:void(0)", "javascript:;"].includes(href) && CTA_TEXT.test(text)) brokenCta = true;
    if (brokenCta) break;
  }
  if (brokenCta) {
    signals.push({ code: "BROKEN_CTA_LINKS", category: "website_infra", points: 4, evidence: "Homepage has broken or empty estimate/contact CTA links" });
  }

  signals.push(...napSignals(record, visible, structured));

  const origin = `${parsed.protocol}//${parsed.host}`;
  const robots = await safeFetch(`${origin}/robots.txt`, true);
  if (robots.ok && robotsBlocksGooglebot(robots.body || "")) {
    signals.push({
      code: "ROBOTS_BLOCKED",
      category: "website_infra",
      points: 10,
      evidence: `robots.txt blocks Googlebot from the homepage of ${domain}`,
    });
  }
  const declared = [...(robots.body || "").matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]!);
  const sitemapUrl = declared[0] || `${origin}/sitemap.xml`;
  const sitemap = await safeFetch(sitemapUrl, true);
  signals.push(...sitemapSignals(origin, robots, sitemap, sitemapUrl, declared.length > 0));

  return { hasWebsite: true, url: finalUrl, domain, fetchOk: true, signals };
}
