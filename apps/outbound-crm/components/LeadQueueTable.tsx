"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

import { bulkUpdateLeads, deleteLeads, updateLeadDetails } from "@/app/actions/leads";
import { callStatusBadgeClass, type CallStatus } from "@/lib/call-status";
import { emailOutreachBadgeClass, type EmailOutreach } from "@/lib/email-outreach";
import { contactRoleLabel, resolveLeadProfile } from "@/lib/lead-profile";
import { leadHref, statusLabel } from "@/lib/lead-queue";
import { LEAD_STATUSES, type OutboundLead } from "@/lib/types";

export type LeadTableRow = {
  lead: OutboundLead;
  email: EmailOutreach;
  call: CallStatus;
};

type Props = {
  rows: LeadTableRow[];
  fromStatus: string;
};

const field =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900";
const btn = "min-h-[44px] rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50";

function followLabel(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(`${value}T12:00:00`);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-US", { timeZone: "America/Denver", month: "short", day: "numeric", year: "numeric" });
}

export function LeadQueueTable({ rows, fromStatus }: Props) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const allIds = rows.map((r) => r.lead.id);
  const allSelected = allIds.length > 0 && allIds.every((id) => selectedSet.has(id));
  const editing = rows.find((r) => r.lead.id === editId)?.lead ?? null;

  function toggle(id: string) {
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  function toggleAll() {
    setSelected(allSelected ? [] : allIds);
  }

  function run(action: () => Promise<{ ok: true; message: string } | { ok: false; error: string }>, after?: () => void) {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setMessage(result.message);
      after?.();
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      {selected.length ? (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-3">
          <p className="text-sm font-semibold text-indigo-950">{selected.length} selected</p>
          <button type="button" className={`${btn} bg-indigo-600 text-white`} onClick={() => setBulkOpen(true)} disabled={pending}>
            Edit selected
          </button>
          <button
            type="button"
            className={`${btn} bg-rose-700 text-white`}
            onClick={() => setDeleteIds(selected)}
            disabled={pending}
          >
            Delete selected
          </button>
          <button type="button" className={`${btn} bg-white text-slate-800 ring-1 ring-slate-300`} onClick={() => setSelected([])}>
            Clear
          </button>
        </div>
      ) : (
        <p className="text-sm text-slate-600">Select leads with the checkboxes to edit or delete a group. Each row also has Edit and Delete.</p>
      )}

      {message ? (
        <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="min-w-[72rem] w-full border-collapse text-left text-sm">
          <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <tr>
              <th className="px-3 py-3">
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  checked={allSelected}
                  onChange={toggleAll}
                  aria-label="Select all leads"
                />
              </th>
              <th className="px-3 py-3">Name</th>
              <th className="px-3 py-3">Company</th>
              <th className="px-3 py-3">Phone</th>
              <th className="px-3 py-3">Email</th>
              <th className="px-3 py-3">Source</th>
              <th className="px-3 py-3">Status</th>
              <th className="px-3 py-3">Email status</th>
              <th className="px-3 py-3">Call status</th>
              <th className="px-3 py-3">Follow-up</th>
              <th className="px-3 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={11} className="px-4 py-10 text-center text-slate-600">
                  No leads match these filters.
                </td>
              </tr>
            ) : (
              rows.map(({ lead, email, call }) => (
                <tr key={lead.id} className={`border-t border-slate-200 ${selectedSet.has(lead.id) ? "bg-indigo-50/70" : "bg-white"}`}>
                  <td className="px-3 py-3">
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      checked={selectedSet.has(lead.id)}
                      onChange={() => toggle(lead.id)}
                      aria-label={`Select ${lead.name}`}
                    />
                  </td>
                  <td className="px-3 py-3 font-semibold">
                    <Link href={leadHref(lead.id, fromStatus === "all" ? lead.status : fromStatus)} className="text-indigo-700">
                      {lead.name}
                    </Link>
                    {contactRoleLabel(resolveLeadProfile(lead)?.contact_role) ? (
                      <p className="text-xs font-medium text-slate-500">{contactRoleLabel(resolveLeadProfile(lead)?.contact_role)}</p>
                    ) : null}
                  </td>
                  <td className="px-3 py-3 text-slate-700">{lead.company || "—"}</td>
                  <td className="px-3 py-3 font-mono text-slate-800">{lead.phone}</td>
                  <td className="px-3 py-3 text-slate-700">{lead.email || "—"}</td>
                  <td className="px-3 py-3 text-slate-600">{lead.source || "—"}</td>
                  <td className="px-3 py-3">
                    <span className="whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-800">{statusLabel(lead.status)}</span>
                  </td>
                  <td className="px-3 py-3">
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${emailOutreachBadgeClass(email.state)}`}>{email.label}</span>
                  </td>
                  <td className="px-3 py-3">
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${callStatusBadgeClass(call.state)}`}>{call.label}</span>
                  </td>
                  <td className="px-3 py-3 text-slate-700">{followLabel(lead.follow_up_due)}</td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={`${btn} bg-white text-slate-800 ring-1 ring-slate-300`} onClick={() => setEditId(lead.id)}>
                        Edit
                      </button>
                      <button type="button" className={`${btn} bg-white text-rose-800 ring-1 ring-rose-200`} onClick={() => setDeleteIds([lead.id])}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {editing ? (
        <EditLeadDialog
          lead={editing}
          pending={pending}
          onClose={() => setEditId(null)}
          onSave={(payload) =>
            run(() => updateLeadDetails(payload), () => setEditId(null))
          }
        />
      ) : null}

      {bulkOpen ? (
        <BulkEditDialog
          count={selected.length}
          pending={pending}
          onClose={() => setBulkOpen(false)}
          onSave={(payload) =>
            run(() => bulkUpdateLeads({ ids: selected, ...payload }), () => {
              setBulkOpen(false);
              setSelected([]);
            })
          }
        />
      ) : null}

      {deleteIds ? (
        <ConfirmDeleteDialog
          count={deleteIds.length}
          pending={pending}
          onClose={() => setDeleteIds(null)}
          onConfirm={() =>
            run(() => deleteLeads(deleteIds, true), () => {
              setDeleteIds(null);
              setSelected((cur) => cur.filter((id) => !deleteIds.includes(id)));
            })
          }
        />
      ) : null}
    </div>
  );
}

function DialogShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-20 flex items-end justify-center bg-slate-900/40 p-4 sm:items-center">
      <div role="dialog" aria-modal="true" aria-labelledby="crm-dialog-title" className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-lg">
        <h2 id="crm-dialog-title" className="text-lg font-bold text-slate-900">
          {title}
        </h2>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

function EditLeadDialog({
  lead,
  pending,
  onClose,
  onSave,
}: {
  lead: OutboundLead;
  pending: boolean;
  onClose: () => void;
  onSave: (payload: {
    leadId: string;
    name: string;
    company: string;
    phone: string;
    email: string;
    source: string;
    status: string;
    followUpDue: string;
    notes: string;
  }) => void;
}) {
  const [name, setName] = useState(lead.name);
  const [company, setCompany] = useState(lead.company ?? "");
  const [phone, setPhone] = useState(lead.phone);
  const [email, setEmail] = useState(lead.email ?? "");
  const [source, setSource] = useState(lead.source ?? "");
  const [status, setStatus] = useState(lead.status);
  const [followUpDue, setFollowUpDue] = useState(lead.follow_up_due ?? "");
  const [notes, setNotes] = useState(lead.notes ?? "");

  return (
    <DialogShell title={`Edit ${lead.name}`}>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ leadId: lead.id, name, company, phone, email, source, status, followUpDue, notes });
        }}
      >
        <label className="text-sm font-medium text-slate-700">
          Name
          <input className={`${field} mt-1`} value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Company
          <input className={`${field} mt-1`} value={company} onChange={(e) => setCompany(e.target.value)} />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Phone
          <input className={`${field} mt-1`} value={phone} onChange={(e) => setPhone(e.target.value)} required />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Email
          <input className={`${field} mt-1`} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Source
          <input className={`${field} mt-1`} value={source} onChange={(e) => setSource(e.target.value)} />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Status
          <select className={`${field} mt-1`} value={status} onChange={(e) => setStatus(e.target.value)}>
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          Follow-up date
          <input className={`${field} mt-1`} type="date" value={followUpDue} onChange={(e) => setFollowUpDue(e.target.value)} />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Notes
          <textarea className={`${field} mt-1`} rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2 pt-2">
          <button type="submit" disabled={pending} className={`${btn} bg-indigo-600 text-white`}>
            Save lead
          </button>
          <button type="button" className={`${btn} bg-white text-slate-800 ring-1 ring-slate-300`} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

function BulkEditDialog({
  count,
  pending,
  onClose,
  onSave,
}: {
  count: number;
  pending: boolean;
  onClose: () => void;
  onSave: (payload: { status?: string; followUpDue?: string | null; notes?: string }) => void;
}) {
  const [status, setStatus] = useState("");
  const [followUpDue, setFollowUpDue] = useState("");
  const [clearFollow, setClearFollow] = useState(false);
  const [notes, setNotes] = useState("");

  return (
    <DialogShell title={`Edit ${count} lead${count === 1 ? "" : "s"}`}>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            status: status || undefined,
            followUpDue: clearFollow ? null : followUpDue || undefined,
            notes: notes.trim() || undefined,
          });
        }}
      >
        <label className="text-sm font-medium text-slate-700">
          Status
          <select className={`${field} mt-1`} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Leave unchanged</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          Follow-up date
          <input
            className={`${field} mt-1`}
            type="date"
            value={followUpDue}
            disabled={clearFollow}
            onChange={(e) => setFollowUpDue(e.target.value)}
          />
        </label>
        <label className="flex min-h-[44px] items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="h-5 w-5" checked={clearFollow} onChange={(e) => setClearFollow(e.target.checked)} />
          Clear follow-up date
        </label>
        <label className="text-sm font-medium text-slate-700">
          Add note
          <textarea
            className={`${field} mt-1`}
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="This note is added to each selected lead."
          />
        </label>
        <div className="flex flex-wrap gap-2 pt-2">
          <button type="submit" disabled={pending} className={`${btn} bg-indigo-600 text-white`}>
            Save changes
          </button>
          <button type="button" className={`${btn} bg-white text-slate-800 ring-1 ring-slate-300`} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

function ConfirmDeleteDialog({
  count,
  pending,
  onClose,
  onConfirm,
}: {
  count: number;
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <DialogShell title={count === 1 ? "Delete this lead?" : `Delete ${count} leads?`}>
      <p className="text-sm text-slate-700">
        Deleted leads are gone for good. This cannot be undone. Use this only for leads you do not want to keep working.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" disabled={pending} className={`${btn} bg-rose-700 text-white`} onClick={onConfirm}>
          Delete permanently
        </button>
        <button type="button" className={`${btn} bg-white text-slate-800 ring-1 ring-slate-300`} onClick={onClose}>
          Cancel
        </button>
      </div>
    </DialogShell>
  );
}
