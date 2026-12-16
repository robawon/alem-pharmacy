"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, Check, ChevronDown, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useStore } from "@/lib/store";

type LinkedAccount = {
  id: string;
  name: string;
  email: string;
  role: string;
  avatarUrl?: string;
  active: boolean;
  isPrimary: boolean;
};

type AccountResponse = {
  active: LinkedAccount;
  accounts: LinkedAccount[];
};

type PanelPlacement = { top: number; left: number; mobile: boolean };

const ROLE_LABELS: Record<string, string> = {
  admin: "System Admin",
  pharmacist: "Pharmacist",
  cashier: "Cashier",
  inventory: "Inventory Clerk",
  customer: "Customer",
};

async function requestAccounts(): Promise<AccountResponse> {
  const response = await fetch("/api/account-switch", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.message || "Unable to load linked accounts.");
  return result.data as AccountResponse;
}

function getPanelPlacement(trigger: HTMLButtonElement): PanelPlacement {
  const bounds = trigger.getBoundingClientRect();
  if (window.innerWidth < 640) return { top: 0, left: 0, mobile: true };

  const panelWidth = Math.min(380, window.innerWidth - 24);
  const panelHeight = Math.min(640, window.innerHeight * 0.82);
  const left = Math.max(12, Math.min(bounds.right - panelWidth, window.innerWidth - panelWidth - 12));
  const above = bounds.top - panelHeight - 8;
  const top = above >= 8
    ? above
    : Math.max(8, Math.min(bounds.bottom + 8, window.innerHeight - panelHeight - 8));
  return { top, left, mobile: false };
}

export function AccountSwitcher() {
  const { currentUser } = useStore();
  const [open, setOpen] = useState(false);
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [accounts, setAccounts] = useState<AccountResponse | null>(null);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [placement, setPlacement] = useState<PanelPlacement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const canLink = accounts?.accounts.some((account) => account.isPrimary && account.id === currentUser?.id) ?? false;

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem("account-switch-success")) {
        window.sessionStorage.removeItem("account-switch-success");
        setNotice("Account switched successfully.");
      }
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      if (wasOpen.current) triggerRef.current?.focus();
      wasOpen.current = false;
      return;
    }

    wasOpen.current = true;
    closeButtonRef.current?.focus();
    const positionPanel = () => {
      if (triggerRef.current) setPlacement(getPanelPlacement(triggerRef.current));
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && switchingId === null) setOpen(false);
    };
    positionPanel();
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, switchingId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setAccounts(null);
    setAccountsLoading(true);
    setLoadError("");
    requestAccounts()
      .then((result) => { if (active) setAccounts(result); })
      .catch((cause) => { if (active) setLoadError(cause instanceof Error ? cause.message : "Unable to load linked accounts."); })
      .finally(() => { if (active) setAccountsLoading(false); });
    return () => { active = false; };
  }, [open]);

  async function refreshAccounts() {
    setAccountsLoading(true);
    setLoadError("");
    try {
      setAccounts(await requestAccounts());
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : "Unable to load linked accounts.");
    } finally {
      setAccountsLoading(false);
    }
  }

  function closePanel() {
    if (switchingId !== null) return;
    setOpen(false);
    setLinkFormOpen(false);
  }

  function handlePanelKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab" || !panelRef.current) return;
    const focusable = panelRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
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
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to link account.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  async function switchAccount(account: LinkedAccount) {
    if (account.active || switchingId !== null) return;
    setSwitchingId(account.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/account-switch/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetStaffId: account.id }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "Unable to switch account.");
      try { window.sessionStorage.setItem("account-switch-success", "true"); } catch { }
      window.location.assign(result.destination);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to switch account.");
      setSwitchingId(null);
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
      await refreshAccounts();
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
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (open) closePanel();
          else {
            if (triggerRef.current) setPlacement(getPanelPlacement(triggerRef.current));
            setError("");
            setNotice("");
            setOpen(true);
          }
        }}
        className="mt-2 flex w-full items-center justify-between gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:border-teal-500/50 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="account-switcher-panel"
      >
        <span className="flex min-w-0 items-center gap-2">
          <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Switch Account</span>
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && placement && createPortal(
        <div
          className="fixed inset-0 z-[70] bg-black/35 animate-in fade-in duration-150 sm:bg-transparent"
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) closePanel(); }}
        >
          <section
            ref={panelRef}
            id="account-switcher-panel"
            className={`fixed flex max-h-[88dvh] w-full flex-col overflow-hidden border border-slate-700 bg-slate-950 text-white shadow-2xl animate-in fade-in slide-in-from-bottom-2 duration-150 sm:w-[min(380px,calc(100vw-24px))] sm:max-h-[min(80vh,40rem)] sm:rounded-lg sm:slide-in-from-bottom-0 sm:zoom-in-95 ${placement.mobile ? "inset-x-0 bottom-0 rounded-t-xl" : "rounded-lg"}`}
            style={placement.mobile ? undefined : { top: placement.top, left: placement.left }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="account-switcher-title"
            onKeyDown={handlePanelKeyDown}
          >
            <header className="flex shrink-0 items-start justify-between border-b border-slate-800 px-4 py-4 sm:px-5">
              <div className="min-w-0">
                <h2 id="account-switcher-title" className="text-base font-semibold">Switch Account</h2>
                <p className="mt-1 text-xs text-slate-400">Choose one of your linked accounts.</p>
              </div>
              <button ref={closeButtonRef} type="button" className="ml-3 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500" onClick={closePanel} aria-label="Close account switcher">
                <X className="h-4 w-4" />
              </button>
            </header>

            {(error || notice) && (
              <div className="shrink-0 px-4 pt-3 sm:px-5">
                {error && <p className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert">{error}</p>}
                {!error && notice && <p className="rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200" role="status">{notice}</p>}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5" style={{ maxHeight: "min(42vh, 26rem)" }}>
              {accountsLoading && !accounts ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-300" role="status">
                  <Loader2 className="h-4 w-4 animate-spin text-teal-300" /> Loading linked accounts...
                </div>
              ) : loadError ? (
                <div className="py-4 text-center">
                  <p className="text-sm text-red-200" role="alert">{loadError}</p>
                  <button type="button" onClick={() => void refreshAccounts()} disabled={accountsLoading} className="mt-3 inline-flex items-center gap-2 rounded border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50">
                    {accountsLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    Retry
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {accounts?.accounts.map((account) => (
                    <div key={account.id} className={`flex items-center gap-3 rounded-md border px-3 py-3 transition-colors ${account.active ? "border-teal-500/50 bg-teal-500/10" : "border-slate-800 bg-slate-900/70 hover:border-slate-600"}`}>
                      <div className={`relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border ${account.active ? "border-teal-400/50 bg-teal-500/20 text-teal-200" : "border-slate-700 bg-slate-800 text-slate-300"}`}>
                        {account.avatarUrl ? (
                          <Image src={account.avatarUrl} alt={`${account.name} profile`} fill sizes="40px" unoptimized className="object-cover" />
                        ) : (
                          <span className="text-xs font-semibold" aria-hidden="true">{account.name.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{account.name}{account.isPrimary ? " (Primary)" : ""}</p>
                        <p className="truncate text-xs text-slate-400">{account.email}</p>
                        <p className="mt-1 text-[11px] text-teal-300">{ROLE_LABELS[account.role] ?? account.role}</p>
                      </div>
                      {account.active ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-teal-300" aria-current="true"><Check className="h-3.5 w-3.5" /> Active</span>
                      ) : (
                        <div className="flex shrink-0 items-center gap-1">
                          <button type="button" disabled={switchingId !== null || busy} onClick={() => void switchAccount(account)} className="rounded p-2 text-slate-300 hover:bg-slate-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-50" title={`Switch to ${account.name}`} aria-label={`Switch to ${account.name}`}>
                            {switchingId === account.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowLeftRight className="h-4 w-4" />}
                          </button>
                          {!account.isPrimary && <button type="button" disabled={busy || switchingId !== null} onClick={() => void unlinkAccount(account)} className="rounded p-2 text-slate-400 hover:bg-red-500/10 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-50" title={`Unlink ${account.name}`} aria-label={`Unlink ${account.name}`}><Trash2 className="h-4 w-4" /></button>}
                        </div>
                      )}
                    </div>
                  ))}
                  {accounts && accounts.accounts.length <= 1 && <p className="rounded-md border border-dashed border-slate-700 px-3 py-4 text-center text-sm text-slate-400">No other linked accounts yet.</p>}
                  {accountsLoading && accounts && <p className="flex items-center justify-center gap-2 py-2 text-xs text-slate-400" role="status"><Loader2 className="h-3.5 w-3.5 animate-spin" />Refreshing accounts...</p>}
                </div>
              )}
            </div>

            <footer className="shrink-0 border-t border-slate-800 bg-slate-950 px-4 py-3 sm:px-5">
              <button type="button" disabled={!canLink || busy || switchingId !== null} onClick={() => { setLinkFormOpen((value) => !value); setError(""); }} className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-md border border-teal-500/40 bg-teal-500/10 px-3 text-sm font-medium text-teal-200 transition-colors hover:bg-teal-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-50">
                <Plus className="h-4 w-4" /> Link Another Account
              </button>
              {!canLink && <p className="mt-1 text-center text-xs text-slate-400">Switch to your primary account to link another account.</p>}
              {linkFormOpen && canLink && (
                <form onSubmit={submitLink} className="mt-3 space-y-3 rounded-md border border-slate-800 bg-slate-900/70 p-3">
                  <label className="block text-xs font-medium text-slate-300">
                    Existing account email
                    <input autoComplete="username" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 h-10 w-full rounded border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500" />
                  </label>
                  <label className="block text-xs font-medium text-slate-300">
                    Account password
                    <input autoComplete="current-password" type="password" required value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 h-10 w-full rounded border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500" />
                  </label>
                  <button type="submit" disabled={busy} className="inline-flex h-9 w-full items-center justify-center gap-2 rounded bg-teal-600 px-4 text-sm font-semibold text-white hover:bg-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-300 disabled:opacity-50">
                    {busy && <Loader2 className="h-4 w-4 animate-spin" />}{busy ? "Verifying..." : "Verify and link"}
                  </button>
                </form>
              )}
            </footer>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}