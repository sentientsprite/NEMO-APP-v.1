/** Readers for legacy Local Visibility Score results saved by the retired LVS service. */

export function reportUrlFromNotes(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const m = notes.match(/Report:\s*(https?:\/\/\S+)/i);
  return m?.[1]?.replace(/[.,;)]+$/, "") ?? null;
}

export type LvsSnapshot = {
  grade: string;
  score: number | null;
  reportUrl: string;
  checked_at: string;
  zip?: string;
  topFixTitle?: string | null;
  headline?: string | null;
};

export function mergeLvsIntoProfile(
  profile: unknown,
  snap: LvsSnapshot,
): Record<string, unknown> {
  const base =
    profile && typeof profile === "object" && !Array.isArray(profile)
      ? { ...(profile as Record<string, unknown>) }
      : {};
  base.lvs = snap;
  return base;
}

/** Parse a live LVS snapshot from notes. Ignores Hunter `Grade: C (SERP-proven…)`. */
export function lvsSnapshotFromNotes(notes: string | null | undefined): LvsSnapshot | null {
  if (!notes?.trim()) return null;
  const reportUrl = reportUrlFromNotes(notes);
  const lvsLine = notes.match(/\bLVS:\s*([A-F][+-]?)\/(\d+|—|-)/i);
  const wedgeMatch = /LVS wedge/i.test(notes)
    ? notes.match(/Grade:\s*([A-F][+-]?)\s*\((\d+)\s*\/\s*100\)/i)
    : null;
  const zip = notes.match(/\bZIP:\s*(\d{5})\b/i)?.[1];
  const topFixTitle = notes.match(/Top fix:\s*(.+)/i)?.[1]?.trim() ?? null;

  const grade = lvsLine?.[1] ?? wedgeMatch?.[1] ?? null;
  const rawScore = lvsLine?.[2] ?? wedgeMatch?.[2] ?? null;
  const score = rawScore && /^\d+$/.test(rawScore) ? parseInt(rawScore, 10) : null;

  if (!lvsLine && !wedgeMatch && !reportUrl) return null;

  return {
    grade: grade ?? "?",
    score,
    reportUrl: reportUrl ?? "",
    checked_at: "",
    zip,
    topFixTitle,
    headline: null,
  };
}

export function attachLvsToInboundProfile(
  source: string,
  notes: string | null | undefined,
  profile: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const existing = profile?.lvs;
  if (existing && typeof existing === "object" && existing !== null) {
    return profile;
  }
  if (source !== "lvs_wedge" && source !== "spryte_audit") return profile;
  const snap = lvsSnapshotFromNotes(notes);
  if (!snap) return profile;
  return mergeLvsIntoProfile(profile, snap);
}
