"use client";

import { useEffect, useState } from "react";
import { ArrowLeftRight, Check, ChevronDown, Plus, Trash2, X } from "lucide-react";
import { useStore } from "@/lib/store";

type LinkedAccount = {
  id: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  isPrimary: boolean;
};

type AccountResponse = {
  active: LinkedAccount;
  accounts: LinkedAccount[];
};

const ROLE_LABELS: Record<string, string> = {
  admin: "System Admin",
  pharmacist: "Pharmacist",
  cashier: "Cashier",
  inventory: "Inventory Clerk",
  customer: "Customer",
};

export function AccountSwitcher() {
  const { currentUser } = useStore();
  const [open, setOpen] = useState(false);
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [confirmAccount, setConfirmAccount] = useState<LinkedAccount | null>(null);
  const [accounts, setAccounts] = useState<AccountResponse | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const canLink = accounts?.accounts.some((account) => account.isPrimary && account.id === currentUser?.id) ?? false;

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch("/api/account-switch", { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.message || "Unable to load accounts.");
        if (active) setAccounts(result.data as AccountResponse);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load accounts.");
      });
    return () => { active = false; };
  }, [open]);

  async function reloadAccounts() {
    const response = await fetch("/api/account-switch", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || "Unable to refresh accounts.");
    setAccounts(result.data as AccountResponse);
  }

  async function submitLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/account-switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to link account.");
      setEmail("");
      setPassword("");
      setLinkFormOpen(false);
      setNotice("Account linked.");
      await reloadAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to link account.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  async function confirmSwitch() {
    if (!confirmAccount) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/account-switch/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetStaffId: confirmAccount.id }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to switch account.");
      window.location.assign(result.destination);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to switch account.");
      setConfirmAccount(null);
      setBusy(false);
    }
  }

  async function unlinkAccount(account: LinkedAccount) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/account-switch", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetStaffId: account.id }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to unlink account.");
      setNotice("Account unlinked.");
      await reloadAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to unlink account.");
    } finally {
      setBusy(false);
    }
  }

  if (!currentUser || currentUser.role === "customer") return null;

  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); setError(""); setNotice(""); }}
        className="mt-2 flex w-full items-center justify-between gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:border-teal-500/50 hover:bg-slate-800"
        aria-haspopup="dialog"
      >
        <span className="flex min-w-0 items-center gap-2">
          <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Switch Account</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      </button>

      {open && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
          <section className="w-full max-w-lg overflow-hidden rounded-lg border border-slate-700 bg-slate-950 text-white shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="account-switcher-title">
            <header className="flex items-start justify-between border-b border-slate-800 px-5 py-4">
              <div className="min-w-0">
                <h2 id="account-switcher-title" className="text-base font-semibold">Account switcher</h2>
                <p className="mt-1 truncate text-xs text-slate-400">{currentUser?.name} · {currentUser?.email}</p>
              </div>
              <button type="button" className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white" onClick={() => setOpen(false)} aria-label="Close account switcher">
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
              {error && <p className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert">{error}</p>}
              {notice && <p className="rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200" role="status">{notice}</p>}

              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase text-slate-400">Verified accounts</p>
                {accounts?.accounts.map((account) => (
                  <div key={account.id} className={`flex items-center gap-3 rounded-md border px-3 py-3 ${account.active ? "border-teal-500/50 bg-teal-500/10" : "border-slate-800 bg-slate-900/70"}`}>
                    <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${account.active ? "bg-teal-500/20 text-teal-300" : "bg-slate-800 text-slate-300"}`}>
                      {account.active ? <Check className="h-4 w-4" /> : <span className="text-xs font-semibold">{account.name.slice(0, 1).toUpperCase()}</span>}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{account.name}{account.isPrimary ? " (Primary)" : ""}</p>
                      <p className="truncate text-xs text-slate-400">{account.email}</p>
                      <p className="mt-1 text-[11px] text-teal-300">{ROLE_LABELS[account.role] ?? account.role}</p>
                    </div>
                    {account.active ? (
                      <span className="shrink-0 text-[11px] font-semibold text-teal-300">Active</span>
                    ) : (
                      <div className="flex shrink-0 items-center gap-1">
                        <button type="button" disabled={busy} onClick={() => setConfirmAccount(account)} className="rounded p-2 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-50" title="Switch to account" aria-label={`Switch to ${account.name}`}>
                          <ArrowLeftRight className="h-4 w-4" />
                        </button>
                        {!account.isPrimary && <button type="button" disabled={busy} onClick={() => void unlinkAccount(account)} className="rounded p-2 text-slate-400 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50" title="Unlink account" aria-label={`Unlink ${account.name}`}><Trash2 className="h-4 w-4" /></button>}
                      </div>
                    )}
                  </div>
                ))}
                {!accounts && <p className="text-sm text-slate-400">Loading accounts...</p>}
              </div>

              <div className="border-t border-slate-800 pt-4">
                <button type="button" disabled={!canLink} onClick={() => { setLinkFormOpen((value) => !value); setError(""); }} className="inline-flex items-center gap-2 text-sm font-medium text-teal-300 hover:text-teal-200 disabled:cursor-not-allowed disabled:opacity-50">
                  <Plus className="h-4 w-4" /> Add Account / Link Account
                </button>
                {!canLink && <p className="mt-1 text-xs text-slate-400">Switch to your primary account to link another account.</p>}
                {linkFormOpen && (
                  <form onSubmit={submitLink} className="mt-3 space-y-3 rounded-md border border-slate-800 bg-slate-900/70 p-4">
                    <label className="block text-xs font-medium text-slate-300">
                      Existing account email
                      <input autoComplete="username" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 h-10 w-full rounded border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none focus:border-teal-500" />
                    </label>
                    <label className="block text-xs font-medium text-slate-300">
                      Account password
                      <input autoComplete="current-password" type="password" required value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 h-10 w-full rounded border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none focus:border-teal-500" />
                    </label>
                    <button type="submit" disabled={busy} className="inline-flex h-9 items-center justify-center rounded bg-teal-600 px-4 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50">
                      {busy ? "Verifying..." : "Verify and link"}
                    </button>
                  </form>
                )}
              </div>
            </div>
          </section>
        </div>
      )}

      {confirmAccount && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4" role="presentation">
          <section className="w-full max-w-sm rounded-lg border border-slate-700 bg-slate-950 p-5 text-white shadow-2xl" role="alertdialog" aria-modal="true" aria-labelledby="switch-confirm-title">
            <h2 id="switch-confirm-title" className="text-base font-semibold">Change active account?</h2>
            <p className="mt-2 text-sm text-slate-300">Switch to {confirmAccount.name} ({ROLE_LABELS[confirmAccount.role] ?? confirmAccount.role})? Your active identity and permissions will change.</p>
            {error && <p className="mt-3 text-sm text-red-300" role="alert">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => setConfirmAccount(null)} className="h-9 rounded border border-slate-700 px-3 text-sm text-slate-300 hover:bg-slate-800">Cancel</button>
              <button type="button" disabled={busy} onClick={() => void confirmSwitch()} className="h-9 rounded bg-teal-600 px-3 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50">{busy ? "Switching..." : "Switch account"}</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}