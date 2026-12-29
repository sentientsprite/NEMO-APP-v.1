/**
 * Normalize phone for dedupe + `tel:` links.
 * US-centric: 10 digits → +1…, 11 starting with 1 → +1…
 */
export function normalizePhone(input: string): string {
  const raw = input.trim();
  if (raw.startsWith("lvs:")) return raw;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (raw.startsWith("+") && digits.length) return `+${digits}`;
  if (digits.length) return `+${digits}`;
  return "";
}

export function isEmailOnlyLead(phoneNormalized: string | null | undefined): boolean {
  return !dialableNumber(phoneNormalized);
}

/** E.164-style number, or null for placeholders such as "lvs:…" and "spryte:…". */
export function dialableNumber(phone: string | null | undefined): string | null {
  const raw = (phone ?? "").trim();
  if (!raw || /[a-z:]/i.test(raw.replace(/\s*(ext\.?|x)\s*\d+$/i, ""))) return null;
  const digits = raw.replace(/\s*(ext\.?|x)\s*\d+$/i, "").replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return digits.length === 10 && !raw.startsWith("+") ? `+1${digits}` : `+${digits}`;
}

export function telHref(phoneNormalized: string): string {
  const n = dialableNumber(phoneNormalized);
  return n ? `tel:${n}` : "#";
}

/** Google's documented link for opening Voice with a number filled in. */
export function googleVoiceHref(phoneNormalized: string): string {
  const n = dialableNumber(phoneNormalized);
  return n ? `https://voice.google.com/u/0/calls?a=nc,${encodeURIComponent(n)}` : "https://voice.google.com/";
}

/** Phones and tablets use their own dialer. iPads report a Mac user agent, so check touch too. */
export function isMobileDevice(userAgent: string | null | undefined, maxTouchPoints = 0): boolean {
  const ua = userAgent ?? "";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  return /Macintosh/i.test(ua) && maxTouchPoints > 1;
}
