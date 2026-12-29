/** City parsing and listing-category checks shared by Hunter and the audit. */

const COUNTRY = /^(usa|us|u\.s\.a?\.?|united states( of america)?)$/i;
const STATE_ZIP = /^([A-Z]{2}|Utah)(?:\s+\d{5}(?:-\d{4})?)?$/;

/** Cities Hunter searches, longest first so "West Valley City" wins over shorter names. */
export const KNOWN_CITIES = [
  "West Valley City",
  "Salt Lake City",
  "South Salt Lake",
  "North Salt Lake",
  "West Jordan",
  "South Jordan",
  "Cottonwood Heights",
  "American Fork",
  "Spanish Fork",
  "Pleasant Grove",
  "Eagle Mountain",
  "Saratoga Springs",
  "Taylorsville",
  "Millcreek",
  "Holladay",
  "Riverton",
  "Herriman",
  "Bluffdale",
  "Bountiful",
  "Kaysville",
  "Midvale",
  "Murray",
  "Draper",
  "Sandy",
  "Lehi",
  "Orem",
  "Provo",
  "Ogden",
  "Layton",
  "Tooele",
  "Magna",
  "Kearns",
];

export type LeadLocation = { city: string; state: string | null };

/** Parse "100 W, 100 Example Dr, West Valley City, UT 84128, USA". */
export function locationFromAddress(address: string | null | undefined): LeadLocation | null {
  const parts = (address ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length && COUNTRY.test(parts[parts.length - 1]!)) parts.pop();
  if (parts.length < 2) return null;

  const last = parts[parts.length - 1]!;
  const stateMatch = last.match(STATE_ZIP);
  if (stateMatch) {
    const city = parts[parts.length - 2]!;
    if (/\d/.test(city)) return null;
    return { city, state: stateMatch[1] === "Utah" ? "UT" : stateMatch[1]! };
  }

  // "City ST 84107" without a comma between city and state.
  const inline = last.match(/^([A-Za-z .'-]+?)\s+([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/);
  if (inline) return { city: inline[1]!.trim(), state: inline[2]! };
  return null;
}

/** Pull the city out of a Maps query such as "electrician West Valley City UT". */
export function locationFromQuery(query: string | null | undefined): LeadLocation | null {
  const q = (query ?? "").trim();
  if (!q) return null;
  const stateMatch = q.match(/[,\s](UT|Utah|CA|TX|AZ|NV|CO|ID)\b(?:\s+\d{5})?$/);
  const state = stateMatch ? (stateMatch[1] === "Utah" ? "UT" : stateMatch[1]!) : null;
  const body = (stateMatch ? q.slice(0, stateMatch.index) : q).replace(/[,\s]+$/, "");

  const lower = body.toLowerCase();
  const known = KNOWN_CITIES.find((c) => ` ${lower}`.endsWith(` ${c.toLowerCase()}`));
  if (known) return { city: known, state: state ?? "UT" };
  if (!state) return null;

  const marked = body.match(/(?:\bin\s+|,\s*)([A-Za-z .'-]+)$/i);
  if (marked) return { city: marked[1]!.trim(), state };
  const tokens = body.split(/\s+/);
  return tokens.length >= 2 ? { city: tokens[tokens.length - 1]!, state } : null;
}

export function leadLocation(
  address: string | null | undefined,
  query: string | null | undefined,
): LeadLocation | null {
  return locationFromAddress(address) ?? locationFromQuery(query);
}

const GENERIC_TYPES = new Set(["establishment", "point_of_interest", "store", "service", "food", "health"]);

/** Specific listing types, e.g. ["electrician"]. */
export function specificPlaceTypes(types: string[] | null | undefined): string[] {
  return (types ?? []).filter((t) => t && !GENERIC_TYPES.has(t.toLowerCase()));
}

/**
 * True only when Google returned types and all of them are generic.
 * The legacy Places API has no type for some trades (HVAC, landscaping, pest
 * control), so this is a prompt to check the category, not proof it is wrong.
 */
export function hasOnlyGenericTypes(types: string[] | null | undefined): boolean {
  return Boolean(types?.length) && specificPlaceTypes(types).length === 0;
}
