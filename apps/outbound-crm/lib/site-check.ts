/**
 * A quick look at a prospect's homepage for signs the business is gone,
 * belongs to a franchise, or is a lead-generation front.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { hostnameFromUrl } from "@/lib/custom-search";
import { isChain, isDirectoryHost, isTollFree, type SkipReason } from "@/lib/hunter-quality";

const TIMEOUT_MS = 6_000;
const MAX_BYTES = 600_000;
const MAX_REDIRECTS = 4;

const PARKED_HOSTS = /(^|\.)(hugedomains\.com|dan\.com|afternic\.com|sedo\.com|sedoparking\.com|bodis\.com|parkingcrew\.net|expireddomains\.com)$/;
const PARKED = /\b(this domain (name )?(is|may be) for sale|buy this domain|this domain (name )?has expired|this domain is parked|this account has been suspended|this website (has )?expired)\b/i;
const CLOSED = /\b(we (are|have) (now )?(permanently closed|closed permanently|closed our doors|gone out of business|been acquired|merged with)|(we've|we have) (been acquired|merged with)|our (business|company) (is|has) (now )?(permanently closed|closed permanently|been acquired)|(has|have) been acquired by|we are no longer in business|this business (is|has) (permanently )?closed)\b/i;
const LEAD_GEN = /\b(free service to assist homeowners|connect(s|ing)? homeowners (with|to) (local |independent |third[- ]party )?(service )?(providers|contractors)|all contractors? (are|is) independent|this (web)?site is a free service|(this (web)?site|we) (is|are) a (free )?referral (service|network)|we are not a (contractor|service provider)|does not warrant or guarantee any work performed)\b/i;
const FRANCHISE = /\b(independently owned and operated franchise|each (franchise|location) is independently owned|own a franchise|franchise opportunit(y|ies)|franchising opportunit(y|ies))\b/i;

function isPrivateAddress(ip: string): boolean {
  if (ip.includes(":")) {
    const v = ip.toLowerCase();
    return !/^[23]/.test(v);
  }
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

const errorCode = (e: unknown): string => {
  const err = e as { code?: string; cause?: { code?: string } } | null;
  return err?.cause?.code ?? err?.code ?? "";
};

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

/** Judge homepage HTML. Pages that render with JavaScript have little text and pass. */
export function screenHomepage(html: string): SkipReason | null {
  const text = html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#8217;|&#039;|&#39;|&rsquo;|’/g, "'")
    .replace(/\s+/g, " ");
  if (PARKED.test(text)) return "dead_website";
  if (CLOSED.test(text)) return "closed";
  if (LEAD_GEN.test(text)) return "lead_gen";
  if (FRANCHISE.test(text)) return "chain";

  const phones = [...html.matchAll(/href=["']tel:([^"']+)["']/gi)]
    .map((m) => m[1]!.replace(/\D/g, ""))
    .filter((d) => d.length >= 10);
  if (phones.length && phones.every(isTollFree)) return "lead_gen";
  return null;
}

const baseDomain = (host: string) => host.split(".").slice(-2).join(".");

export type SiteCheck = {
  skip: SkipReason | null;
  /** Where the homepage ended up, when it forwards to a different domain. */
  movedTo?: string;
};

const pass: SiteCheck = { skip: null };
const reject = (skip: SkipReason): SiteCheck => ({ skip });

/**
 * Judges a prospect's homepage. Timeouts, blocks and server errors prove
 * nothing, so those sites pass.
 */
export async function checkWebsite(website: string): Promise<SiteCheck> {
  let url = publicUrl(/^https?:/i.test(website) ? website : `https://${website}`);
  if (!url) return reject("dead_website");
  const start = baseDomain(url.hostname);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const host = hostnameFromUrl(url.href)!;
      if (PARKED_HOSTS.test(host)) return reject("dead_website");
      const moved = hop > 0 && baseDomain(host) !== start;
      if (moved) {
        if (isChain("", url.href)) return reject("chain");
        if (isDirectoryHost(host)) return reject("no_website");
      }
      const addresses = await lookup(url.hostname, { all: true });
      if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return reject("dead_website");

      const res = await fetch(url, {
        redirect: "manual",
        signal,
        headers: { "user-agent": "Mozilla/5.0 (compatible; SiteCheck/1.0)", accept: "text/html" },
      });
      const next = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && next) {
        await res.body?.cancel().catch(() => {});
        url = publicUrl(next, url);
        if (!url) return pass;
        continue;
      }
      const result: SiteCheck = moved ? { skip: null, movedTo: `${url.origin}/` } : pass;
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return res.status === 404 || res.status === 410 ? reject("dead_website") : result;
      }
      const skip = screenHomepage(await readCapped(res));
      return skip ? reject(skip) : result;
    }
    return pass;
  } catch (e) {
    return errorCode(e) === "ENOTFOUND" ? reject("dead_website") : pass;
  }
}
