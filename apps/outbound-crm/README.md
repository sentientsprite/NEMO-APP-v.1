# LocalLeadLab — Outbound CRM (MVP)

Internal phone-closer CRM for **one sales rep** — **not** the customer-facing product site. Customer offerings ship on the **`nemo-app-v-1`** Vercel project; this app deploys on **`outbound-crm`** only. Leads land via **Hunter** HTTP webhook; the rep works a **queue + lead detail** UI with **`tel:`** click-to-call only (no telephony APIs). **Email is paused for v1** — optional **`mailto:`** links in the UI only; no SMTP/Resend/send.

- **Stack:** Next.js 15 (App Router), TypeScript, Tailwind, Supabase (Postgres + Auth + RLS).
- **Cost target:** Vercel Hobby + Supabase free tier (single project shared by rep + webhook).

## Repo location

This app lives under the LocalLeadLab trunk:

`NEMO-APP-v.1/apps/outbound-crm/`

## Quickstart (local)

```bash
cd apps/outbound-crm
cp .env.example .env.local
# Fill NEXT_PUBLIC_SUPABASE_* , SUPABASE_SERVICE_ROLE_KEY , HUNTER_WEBHOOK_SECRET
npm install
npm run dev
# http://localhost:3010
```

## Supabase setup (from zero)

Full checklist: **`docs/SUPABASE_SETUP.md`** (new project, API keys, email Auth user with sign-ups off, Site URL for production, paste **`supabase/migrations/20260430000000_outbound_crm_init.sql`** in the SQL Editor).

Quick recap:

1. **Dashboard → Settings → API** — copy URL, **anon public**, **service_role**.
2. **Authentication → Users** — **Add user** for your roommate (email + password).
3. **Authentication → URL configuration** — Site URL `https://outbound-crm-five.vercel.app`, and allow `/auth/callback` on that host. The login page has **Forgot password**; the email link finishes at `/auth/callback` and `/update-password` saves the new password.
4. **SQL Editor** — run the migration file above (creates `outbound_leads`, `outbound_activities`, RLS).

### RLS model (justify)

- **`outbound_leads` / `outbound_activities`:** RLS allows **`authenticated`** role **full access** — single-tenant; only the rep signs in. There is no multi-org row filter.
- **Lead intake:** `POST /api/webhooks/hunter` and the signed-in `POST /api/hunter/run` share `lib/ingest-lead.ts`, which uses **`SUPABASE_SERVICE_ROLE_KEY`** server-side only — bypasses RLS to insert leads. Never expose this key to the browser.
- **Alternative (not implemented):** edge-only shared password with no Supabase Auth — weaker; Supabase Auth is preferred when already on Supabase.

## Environment variables

| Variable | Where | Purpose |
|----------|-------|---------|
| `NEXT_PUBLIC_SUPABASE_URL` | Client + server | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Client + server | Supabase anon key (RLS) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only | Webhook and inline Hunter inserts; never commit |
| `HUNTER_WEBHOOK_SECRET` | Server only | `Authorization: Bearer …` on webhook; also derives the Run Audit token |

Optional — **Run Hunter now** on `/queue` (authenticated rep only; secrets never exposed to the browser):

| Variable | Where | Purpose |
|----------|-------|---------|
| `HUNTER_DISPATCH_WEBHOOK_URL` | Server only | POST target (Make/n8n/etc.) that starts your Hunter / GitHub / OpenClaw pipeline |
| `HUNTER_DISPATCH_WEBHOOK_SECRET` | Server only | Optional Bearer sent with that POST |
| `HUNTER_GITHUB_DISPATCH_TOKEN` | Server only | GitHub PAT to call `workflow_dispatch` on the fixture workflow (if you skip Make) |
| `HUNTER_GITHUB_REPO_OWNER` | Server only | Default `sentientsprite` |
| `HUNTER_GITHUB_REPO` | Server only | Default `NEMO-APP-v.1` |
| `HUNTER_GITHUB_WORKFLOW_FILE` | Server only | Default `outbound-crm-fixture-webhook.yml` |
| `HUNTER_GITHUB_WORKFLOW_REF` | Server only | Default `main` |

If **`HUNTER_DISPATCH_WEBHOOK_URL`** is set, it takes precedence over the GitHub token. Ensure GitHub **repository secret** `OUTBOUND_CRM_WEBHOOK_URL` matches wherever **`/api/webhooks/hunter`** is deployed (e.g. `https://nemo-app-v-1.vercel.app/api/webhooks/hunter` if you use that project for the CRM).

## Vercel

Use the **internal** Vercel project (**`outbound-crm`** — e.g. `outbound-crm-*.vercel.app`), **not** **`nemo-app-v-1`** (that URL is for customer-facing products). Root directory for this repo: **`apps/outbound-crm`**.

Add **Settings → Environment Variables** on that project:

| Variable | Environment |
|----------|--------------|
| `NEXT_PUBLIC_SUPABASE_URL` | Production (and Preview if you use it) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Same |
| `SUPABASE_SERVICE_ROLE_KEY` | Same — server-only, never expose to client |
| `HUNTER_WEBHOOK_SECRET` | Same |
| `HUNTER_DISPATCH_WEBHOOK_URL` | Same — optional; **Run Hunter now** button |
| `HUNTER_DISPATCH_WEBHOOK_SECRET` | Same — optional Bearer for that URL |
| `HUNTER_GITHUB_DISPATCH_TOKEN` | Same — optional; direct GitHub `workflow_dispatch` |
| `HUNTER_GITHUB_*` | Same — optional overrides for repo / workflow file / ref |

Then trigger a **new deployment**.  

**Important:** `NEXT_PUBLIC_*` values are inlined at **`next build`**. After changing them on Vercel, redeploy so the runtime matches what was compiled.

Until URL + anon are present, **`/`** renders an in-app setup notice instead of crashing with “Application error”. The Hunter webhook returns **`503`** with JSON `server_misconfigured` if the service role key is missing.

## Hunter webhook

- **Method / path:** `POST /api/webhooks/hunter`
- **Auth:** `Authorization: Bearer <HUNTER_WEBHOOK_SECRET>` (constant-time compare on the server).
- **Body (JSON):**

```json
{
  "name": "Jane Doe",
  "phone": "8015550100",
  "source": "hunter_monday",
  "company": "ACME Landscaping",
  "email": "jane@example.com",
  "notes": "Qualified by Hunter scoring",
  "external_id": "openclaw-run-2026-04-30-abc123"
}
```

- **Required:** `name`, `phone`, `source` — **except** `source=lvs_wedge` with `external_id` + `email` (email-only wedge leads from `nemo-app-v-1`; phone omitted).
- **Optional:** `company`, `email`, `notes`, `external_id`.

### Dedupe rules

1. If **`external_id`** is present: **upsert** on `external_id` (one row per Hunter/OpenClaw run id).
2. If **`external_id`** is omitted: insert only if no row exists with the same **`phone_normalized`** and **case-insensitive trimmed `name`** among rows where `external_id` is null (matches partial unique index in migration). If duplicate, response is `200` with `{ "ok": true, "duplicate": true, "id": "<uuid>" }`.

### Phone normalization

- Stored `phone` is the raw input; `phone_normalized` is used for `tel:` and dedupe.
- **US-centric:** 10 digits → `+1…`; 11 digits starting with `1` → `+1…`; otherwise digits after optional leading `+`.

## Manual verification (curl + UI)

```bash
export URL=http://localhost:3010
export SECRET=your-hunter-secret

curl -sS -X POST "$URL/api/webhooks/hunter" \
  -H "Authorization: Bearer $SECRET" \
  -H "Content-Type: application/json" \
  -d '{"name":"Test Lead","phone":"8015550100","source":"curl_test","company":"Test Co"}'
# expect: {"ok":true,"id":"...","deduped":false}

# Run again with same phone+name, no external_id → duplicate: true

# UI: sign in → Queue shows lead → open lead → Call uses tel: on phones and Google Voice on desktop
```

On **mobile Safari/Chrome**, tap **Call now** — OS dialer should open with E.164 `tel:`.

## Seed realistic test leads (Vercel + Supabase)

Use the Hunter webhook so you exercise **production** the same way OpenClaw/Hunter will later.

1. In Vercel (**outbound-crm** project), copy **Production** values: deployment URL and **`HUNTER_WEBHOOK_SECRET`** (Settings → Environment Variables — use “reveal”; never commit it).
2. From **`apps/outbound-crm`**:

```bash
export OUTBOUND_CRM_WEBHOOK_URL="https://YOUR-OUTBOUND-CRM.vercel.app/api/webhooks/hunter"
export HUNTER_WEBHOOK_SECRET="paste-production-secret-here"

npm run seed:test-leads
```

This posts **`scripts/fixtures/test-leads.json`** (10 fictional Utah-style prospects, **`external_id`** prefixed with `seed-prana-*`). Re-running **upserts** the same rows (no duplicate spam). Phones use **`555`** exchanges — safe test numbers.

Optional: `npm run seed:test-leads -- ./path/to/other.json` (path relative to current working directory).

Then sign in → **`/queue`** — default filter **new** should list them (raise **Limit** to 25 if needed).

Full webhook contract + dedupe rules: **`README.md`** (this folder). **Daily automation:** **`docs/HUNTER_SCHEDULE.md`** — **no Google billing** path uses fixture workflow + two secrets; Places optional later.

## Deploy (Vercel)

1. Create or select project **`outbound-crm`** (separate from **`nemo-app-v-1`**). Import this repo; set **Root Directory** to `apps/outbound-crm`.
2. Add env vars (same as `.env.example`).
3. Redeploy. Webhook URL: `https://<outbound-crm-project>.vercel.app/api/webhooks/hunter`.

## Features (MVP)

| Feature | Notes |
|---------|------|
| Lead fields | name, company, phone, email, source, status, priority, notes, assigned_to, timestamps |
| Status enum | `new`, `contacted`, `no_answer`, `follow_up`, `qualified`, `meeting_booked`, `closed_won`, `closed_lost` |
| Activity log | `call_attempt`, `note`, `status_change` — append-only |
| Queue | Default **Table** lists every lead with status, email status, call status, name, company, phone, email, source, and follow-up. Checkboxes, a bulk action bar, and row Edit/Delete cover one lead or a group. Bulk edit sets status, follow-up date, and notes. Delete asks for confirmation and removes the lead for good. **Calls** keeps the previous card queue. Light/dark mode is a header toggle and is remembered. |
| Lead detail | **Call** uses `tel:` on phones and opens Google Voice on desktop, with a copy-number button. **Draft email** opens a Gmail or mail-app draft for review; it does not send. Queue and detail show **Emailed** only from stored evidence (`emailed_at`, an `email_sent` activity, or a note that starts with `Emailed`). Opening a draft marks **Draft opened**, not emailed. One note box is saved with the chosen outcome, which then opens the next lead. Apply `supabase/migrations/20261230180000_outbound_email_outreach.sql` so draft-open and emailed timestamps can be stored. |
| Run Hunter | Ranks local businesses by weak online presence, worst first (`lib/hunter-weak-presence-score.ts`). Rotates through the search list, stops searching after 45s, and saves what it found. |
| Run Audit | Refreshes Places and search data, calls `POST https://local-lead-lab.com/api/internal/audit` with an HMAC token derived from `HUNTER_WEBHOOK_SECRET`, and stores the report at `profile.instant_audit` and talking points at `profile.crm_audit`. Waits up to 70s. |

## Non-goals (v1)

- No Twilio / Vonage / SMS billing.
- No power dialer / auto-dial.
- No bulk email or server-sent outbound email.

## Optional follow-ups (documented only)

- **OpenClaw / Hunter:** POST directly to this webhook from a scheduled job or after Paperclip approval; no code change required here.
- **nemo-workspace:** could embed an iframe or deep-link to `/queue` for unified UX later.

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run dev` | Dev server (port **3010**) |
| `npm run build` | Production build |
| `npm run start` | Production server |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Hunter, audit, and lead flow tests with mocked network |
| `npm run fixture:server` | Local-only mock database for browser checks. Does not touch live leads. |
