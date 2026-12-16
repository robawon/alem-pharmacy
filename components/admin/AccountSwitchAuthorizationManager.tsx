"use client";

import { useEffect, useState } from "react";
import { Check, Trash2 } from "lucide-react";
import { StaffProfile } from "@/lib/types";

type Authorization = {
  owner: { id: string; name: string; email: string; role: string };
  target: { id: string; name: string; email: string; role: string };
};

export function AccountSwitchAuthorizationManager({ staff }: { staff: StaffProfile[] }) {
  const eligibleStaff = staff.filter((account) => account.status === "active" && account.role !== "customer");
  const [authorizations, setAuthorizations] = useState<Authorization[]>([]);
  const [ownerId, setOwnerId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const response = await fetch("/api/admin/account-switch/authorizations", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || "Unable to load authorizations.");
    setAuthorizations(result.data as Authorization[]);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/admin/account-switch/authorizations", { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.message || "Unable to load authorizations.");
        if (active) setAuthorizations(result.data as Authorization[]);
      })
      .catch((error) => { if (active) setMessage(error instanceof Error ? error.message : "Unable to load authorizations."); });
    return () => { active = false; };
  }, []);

  async function authorize(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/account-switch/authorizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerStaffId: ownerId, targetStaffId: targetId }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to authorize those accounts.");
      setMessage("Account pair authorized. Each account still requires password verification before linking.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to authorize those accounts.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(grant: Authorization) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/account-switch/authorizations", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerStaffId: grant.owner.id, targetStaffId: grant.target.id }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to revoke authorization.");
      setMessage("Authorization revoked and its linked account removed.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to revoke authorization.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="border-y border-border py-5">
      <div className="mb-4">
        <h2 className="text-base font-semibold text-foreground">Multi-role account authorization</h2>
        <p className="mt-1 text-xs text-muted">Authorize specific staff account pairs. Password verification is still required to link either account.</p>
      </div>
      <form onSubmit={authorize} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label className="text-xs font-medium text-foreground">
          Switching group owner
          <select required value={ownerId} onChange={(event) => setOwnerId(event.target.value)} className="mt-1.5 h-10 w-full rounded border border-border bg-background px-3 text-sm">
            <option value="">Select staff account</option>
            {eligibleStaff.map((account) => <option key={account.id} value={account.id}>{account.name} · {account.role}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium text-foreground">
          Authorized account
          <select required value={targetId} onChange={(event) => setTargetId(event.target.value)} className="mt-1.5 h-10 w-full rounded border border-border bg-background px-3 text-sm">
            <option value="">Select staff account</option>
            {eligibleStaff.filter((account) => account.id !== ownerId && account.role !== eligibleStaff.find((candidate) => candidate.id === ownerId)?.role).map((account) => <option key={account.id} value={account.id}>{account.name} · {account.role}</option>)}
          </select>
        </label>
        <button type="submit" disabled={busy || !ownerId || !targetId} className="inline-flex h-10 items-center justify-center gap-2 rounded bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50">
          <Check className="h-4 w-4" /> Authorize pair
        </button>
      </form>
      {message && <p className="mt-3 text-sm text-muted" role="status">{message}</p>}
      <div className="mt-4 divide-y divide-border border-y border-border">
        {authorizations.map((grant) => (
          <div key={`${grant.owner.id}:${grant.target.id}`} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{grant.owner.name} <span className="text-muted">can link</span> {grant.target.name}</p>
              <p className="truncate text-xs text-muted">{grant.owner.role} to {grant.target.role} · {grant.target.email}</p>
            </div>
            <button type="button" disabled={busy} onClick={() => void revoke(grant)} className="rounded p-2 text-muted hover:bg-red-500/10 hover:text-red-400 disabled:opacity-50" title="Revoke authorization" aria-label={`Revoke ${grant.owner.name} to ${grant.target.name}`}>
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        {authorizations.length === 0 && <p className="py-4 text-sm text-muted">No multi-role account pairs are authorized.</p>}
      </div>
    </section>
  );
}