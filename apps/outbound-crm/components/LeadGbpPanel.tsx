import { formatTime } from "@/lib/lead-queue";
import { hasOnlyGenericTypes } from "@/lib/lead-location";
import {
  buildPreCallGaps,
  contactRoleLabel,
  resolveLeadProfile,
  type LeadProfile,
  type PreCallGap,
} from "@/lib/lead-profile";
import type { OutboundLead } from "@/lib/types";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

function GapList({ gaps }: { gaps: PreCallGap[] }) {
  return (
    <ul className="mt-3 space-y-2">
      {gaps.map((g) => (
        <li
          key={g.id}
          className={`rounded-lg border px-3 py-2 text-sm ${
            g.severity === "critical"
              ? "border-rose-200 bg-rose-50"
              : g.severity === "warning"
                ? "border-amber-200 bg-amber-50"
                : "border-slate-200 bg-slate-50"
          }`}
        >
          <p className="font-semibold text-slate-900">
            <span className="mr-2 text-xs uppercase tracking-wide text-slate-500">{g.severity}</span>
            {g.title}
          </p>
          <p className="mt-1 text-slate-700">{g.talk_track}</p>
        </li>
      ))}
    </ul>
  );
}

function ProfileGrid({ profile }: { profile: LeadProfile }) {
  const website = (profile.website ?? "").trim();
  const stored = profile.organic;
  // Hunter judges these leads on their own website, ignoring directory pages.
  const organic =
    profile.hunter_fit && stored && !stored.skipped && stored.hostname && stored.category_own_rank !== undefined
      ? {
          ...stored,
          branded_rank: stored.branded_own_rank,
          branded_hit: stored.branded_result_count ? stored.branded_own_rank != null : null,
          category_rank: stored.category_own_rank,
          category_hit: stored.category_result_count ? stored.category_own_rank != null : null,
        }
      : stored;
  const hasRealWebsite = Boolean(website) && !website.startsWith("(listed");
  const packages = (profile.service_packages ?? []).filter(
    (id) => id !== "gbp_category_fix" || hasOnlyGenericTypes(profile.types),
  );
  const hoursLabel =
    profile.has_hours == null
      ? "—"
      : profile.has_hours
        ? "Listed"
        : "Missing";

  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      {profile.contact_name ? (
        <Field label="Contact">
          {profile.contact_name}
          {contactRoleLabel(profile.contact_role) ? ` · ${contactRoleLabel(profile.contact_role)}` : ""}
        </Field>
      ) : null}
      {profile.listing_phone ? <Field label="Google listing phone">{profile.listing_phone}</Field> : null}
      {profile.contact_source ? (
        <Field label="Contact source">
          <a href={profile.contact_source} target="_blank" rel="noreferrer" className="text-indigo-600 underline">
            {profile.contact_source}
          </a>
        </Field>
      ) : null}
      <Field label="Website">
        {hasRealWebsite ? (
          <a href={website} target="_blank" rel="noreferrer" className="text-indigo-600 underline">
            {website}
          </a>
        ) : website ? (
          <span className="text-amber-800">{website}</span>
        ) : (
          <span className="font-medium text-rose-700">None on Maps listing</span>
        )}
      </Field>
      <Field label="Google Maps">
        {profile.maps_url ? (
          <a href={profile.maps_url} target="_blank" rel="noreferrer" className="text-indigo-600 underline">
            Open listing
          </a>
        ) : (
          "—"
        )}
      </Field>
      <Field label="Address">{profile.address || "—"}</Field>
      <Field label="Rating / reviews">
        {profile.rating != null || profile.review_count != null
          ? `${profile.rating ?? "—"} ★ · ${profile.review_count ?? "—"} reviews`
          : "—"}
      </Field>
      <Field label="Hours">{hoursLabel}</Field>
      <Field label="Photos on file">{profile.photo_count != null ? String(profile.photo_count) : "—"}</Field>
      <Field label="Business status">{profile.business_status || "—"}</Field>
      <Field label="Maps query">{profile.maps_query || "—"}</Field>
      <Field label="Place ID">
        <span className="font-mono text-xs">{profile.place_id || "—"}</span>
      </Field>
      <Field label="Categories">
        {(profile.types ?? []).length ? (profile.types ?? []).join(", ") : "—"}
      </Field>
      {profile.fetched_at ? (
        <Field label="Snapshot">
          {formatTime(profile.fetched_at)}
        </Field>
      ) : null}
      {profile.lvs?.grade ? (
        <Field label="Old LVS audit">
          {profile.lvs.grade}
          {typeof profile.lvs.score === "number" ? ` / ${profile.lvs.score}` : ""}
          {profile.lvs.reportUrl ? (
            <>
              {" · "}
              <a href={profile.lvs.reportUrl} target="_blank" rel="noreferrer" className="text-indigo-600 underline">
                PDF
              </a>
            </>
          ) : null}
        </Field>
      ) : null}
      {typeof profile.weakness_score === "number" ? (
        <Field label="Why Hunter picked this">
          {profile.weakness_score}/100 weakness (higher = weaker presence)
          {profile.weakness_signals?.length
            ? `: ${profile.weakness_signals.slice(0, 3).map((s) => s.evidence).join(", ")}`
            : ""}
        </Field>
      ) : profile.hunter_fit ? (
        <Field label="Why Hunter picked this">
          {profile.hunter_fit.score}/100 fit
          {Array.isArray(profile.hunter_fit.reasons) && profile.hunter_fit.reasons.length
            ? `: ${profile.hunter_fit.reasons.join(", ")}`
            : ""}
        </Field>
      ) : null}
      {profile.estimated_grade ? (
        <Field label="Hunter estimate">{profile.estimated_grade} (rough guess from Hunter)</Field>
      ) : null}
      {profile.opportunity_score != null ? (
        <Field label="Opportunity score">{profile.opportunity_score}/100 (higher = weaker presence)</Field>
      ) : null}
      {packages.length ? (
        <Field label="Sellable packages">{packages.join(", ")}</Field>
      ) : null}
      <Field label="Organic site: index">
        {organic?.skipped
          ? `Skipped (${organic.reason || "no SERP"})`
          : organic?.site_total_results != null
            ? `≈ ${organic.site_total_results}${organic.hostname ? ` (${organic.hostname})` : ""}`
            : "—"}
      </Field>
      <Field label="Branded organic">
        {organic?.skipped
          ? "Skipped"
          : organic?.branded_hit == null
            ? "—"
            : organic.branded_hit
              ? `Hit #${organic.branded_rank ?? "?"}`
              : "Miss (weak brand SERP)"}
      </Field>
      <Field label="Category organic">
        {organic?.skipped
          ? "Skipped"
          : organic?.category_hit == null
            ? "—"
            : organic.category_hit
              ? `Hit #${organic.category_rank ?? "?"}${organic.category_query ? ` (${organic.category_query})` : ""}`
              : `Miss${organic.category_query ? ` (${organic.category_query})` : ""}`}
      </Field>
      {organic?.fetched_at ? (
        <Field label="Organic checked">
          {formatTime(organic.fetched_at)}
        </Field>
      ) : null}
    </dl>
  );
}

export function LeadGbpPanel({
  lead,
  mode = "full",
}: {
  lead: OutboundLead;
  /** reference = Maps fields only (call track comes from Run Audit). */
  mode?: "full" | "reference";
}) {
  const profile = resolveLeadProfile(lead);
  const gaps = profile ? buildPreCallGaps(profile, { email: lead.email, phone: lead.phone }) : [];

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          {mode === "reference" ? "Reference — Google / Maps + organic" : "Google / Maps + organic"}
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          {profile
              ? "Google listing details and search rankings saved for this business."
              : "No Maps snapshot yet."}
        </p>
      </div>

      {profile ? (
        <>
          <ProfileGrid profile={profile} />
          {mode === "full" ? (
            <div className="mt-5 border-t border-slate-100 pt-4">
              <h3 className="text-sm font-semibold text-slate-800">Maps-only gaps (legacy)</h3>
              <GapList gaps={gaps} />
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-slate-600">
          Notes may still have a free-text blob. Run Audit on this lead for findings and talking points.
        </p>
      )}
    </section>
  );
}
