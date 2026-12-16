"use client";

import Image from "next/image";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useStore } from "@/lib/store";
import type { Role } from "@/lib/types";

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
  canLink?: boolean;
  isPrimarySession?: boolean;
};

type PanelPlacement = {
  top: number;
  left: number;
  mobile: boolean;
  originClass: string;
};

const ROLE_LABELS: Record<string, string> = {
  admin: "System Admin",
  pharmacist: "Pharmacist",
  cashier: "Cashier",
  inventory: "Inventory Clerk",
  customer: "Customer",
};

const CLOSE_ANIMATION_MS = 160;

async function requestAccounts(): Promise<AccountResponse> {
  const response = await fetch("/api/account-switch", { cache: "no-store" });
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.message || "Unable to load linked accounts.");
  }
  return result.data as AccountResponse;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "ST";
  return parts
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function computePanelPlacement(
  trigger: HTMLButtonElement,
  panelEl: HTMLElement | null,
): PanelPlacement {
  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;

  if (viewportW < 768) {
    return { top: 0, left: 0, mobile: true, originClass: "origin-bottom" };
  }

  const bounds = trigger.getBoundingClientRect();
  const panelWidth = Math.min(392, viewportW - 24);
  const measuredHeight = panelEl?.offsetHeight && panelEl.offsetHeight > 0
    ? panelEl.offsetHeight
    : Math.min(520, viewportH - 24);

  const margin = 12;

  // Prefer floating cleanly to the right of a left-docked sidebar trigger so it never covers the profile card.
  const spaceRight = viewportW - bounds.right - margin;
  if (spaceRight >= panelWidth + 12) {
    const left = bounds.right + 12;
    const preferredTop = bounds.bottom - measuredHeight;
    const top = Math.max(margin, Math.min(preferredTop, viewportH - measuredHeight - margin));
    return { top, left, mobile: false, originClass: "origin-bottom-left" };
  }

  // Fallback for narrower tablet widths: anchor near trigger horizontally while clamping to viewport.
  const left = Math.max(margin, Math.min(bounds.left, viewportW - panelWidth - margin));
  const above = bounds.top - measuredHeight - 8;
  const below = bounds.bottom + 8;
  const top =
    above >= margin
      ? above
      : below + measuredHeight <= viewportH - margin
        ? below
        : Math.max(margin, viewportH - measuredHeight - margin);

  return {
    top,
    left,
    mobile: false,
    originClass: above >= margin ? "origin-bottom" : "origin-top",
  };
}

function AccountAvatar({
  name,
  avatarUrl,
  active,
}: {
  name: string;
  avatarUrl?: string;
  active: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);

  return (
    <div
      className={`relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border ${
        active
          ? "border-teal-400/60 bg-teal-500/20 text-teal-200"
          : "border-slate-700 bg-slate-800 text-slate-200"
      }`}
    >
      {avatarUrl && !failed ? (
        <Image
          src={avatarUrl}
          alt={`${name} avatar`}
          fill
          sizes="40px"
          unoptimized
          referrerPolicy="no-referrer"
          className="object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="text-xs font-semibold tracking-wide" aria-hidden="true">
          {getInitials(name)}
        </span>
      )}
    </div>
  );
}

export function AccountSwitcher() {
  const { currentUser, applySwitchedUser } = useStore();
  const router = useRouter();

  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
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
  const [placement, setPlacement] = useState<PanelPlacement>({
    top: 0,
    left: 0,
    mobile: false,
    originClass: "origin-bottom-left",
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const wasMounted = useRef(false);

  const isPrimarySession =
    accounts?.isPrimarySession ??
    (accounts?.accounts.some((account) => account.isPrimary && account.id === currentUser?.id) ?? false);
  const canLink = accounts?.canLink ?? isPrimarySession;

  const updatePlacement = useCallback(() => {
    if (!triggerRef.current) return;
    setPlacement(computePanelPlacement(triggerRef.current, panelRef.current));
  }, []);

  const openPanel = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setError("");
    setNotice("");
    if (triggerRef.current) {
      setPlacement(computePanelPlacement(triggerRef.current, null));
    }
    setMounted(true);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        setVisible(true);
      });
    });
  }, []);

  const closePanel = useCallback((force = false) => {
    if (!force && switchingId !== null) return;
    setVisible(false);
    setLinkFormOpen(false);
    setPassword("");
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      setMounted(false);
      closeTimerRef.current = null;
    }, CLOSE_ANIMATION_MS);
  }, [switchingId]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!mounted) {
      if (wasMounted.current) {
        triggerRef.current?.focus();
      }
      wasMounted.current = false;
      return;
    }
    wasMounted.current = true;
    const focusTimer = window.setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 30);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && switchingId === null) {
        event.preventDefault();
        closePanel();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [mounted, switchingId, closePanel]);

  useLayoutEffect(() => {
    if (!mounted) return;
    updatePlacement();

    const handleViewportChange = () => updatePlacement();
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);

    let observer: ResizeObserver | null = null;
    if (panelRef.current && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => updatePlacement());
      observer.observe(panelRef.current);
    }

    return () => {
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
      observer?.disconnect();
    };
  }, [mounted, updatePlacement, accounts, linkFormOpen, error, notice]);

  useEffect(() => {
    if (!mounted) return;
    let active = true;
    setAccountsLoading(true);
    setLoadError("");

    requestAccounts()
      .then((result) => {
        if (active) setAccounts(result);
      })
      .catch((cause) => {
        if (active) {
          setLoadError(cause instanceof Error ? cause.message : "Unable to load linked accounts.");
        }
      })
      .finally(() => {
        if (active) setAccountsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [mounted]);

  useEffect(() => {
    if (linkFormOpen) {
      window.setTimeout(() => emailInputRef.current?.focus(), 20);
    }
  }, [linkFormOpen]);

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

  function handlePanelKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (!panelRef.current) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = Array.from(
        panelRef.current.querySelectorAll<HTMLButtonElement>('[data-account-select="true"]:not([disabled])'),
      );
      if (items.length > 0) {
        const currentIndex = items.findIndex((el) => el === document.activeElement);
        if (currentIndex !== -1 || document.activeElement === closeButtonRef.current) {
          event.preventDefault();
          const nextIndex =
            event.key === "ArrowDown"
              ? (currentIndex + 1) % items.length
              : (currentIndex - 1 + items.length) % items.length;
          items[nextIndex].focus();
          return;
        }
      }
    }

    if (event.key !== "Tab") return;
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
      if (!response.ok || !result.success) {
        throw new Error(result.message || "Unable to link account.");
      }
      setEmail("");
      setPassword("");
      setLinkFormOpen(false);
      setNotice("Account verified and linked.");
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to link account.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  async function switchAccount(account: LinkedAccount) {
    if (account.active || switchingId !== null || busy) return;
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
      if (!response.ok || !result.success || !result.user) {
        throw new Error(result.message || "Unable to switch account.");
      }

      applySwitchedUser({
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        role: result.user.role as Role,
        avatarUrl: result.user.avatarUrl,
        passwordChangeRequired: result.user.passwordChangeRequired === true,
        canSwitchAccounts: result.user.canSwitchAccounts === true,
      });

      setSwitchingId(null);
      closePanel(true);

      const destination = typeof result.destination === "string" ? result.destination : "/";
      router.push(destination);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to switch account.");
      setSwitchingId(null);
    }
  }

  async function unlinkAccount(account: LinkedAccount) {
    if (busy || switchingId !== null) return;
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
      if (!response.ok || !result.success) {
        throw new Error(result.message || "Unable to unlink account.");
      }
      setNotice(`Unlinked ${account.name}.`);
      await refreshAccounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to unlink account.");
    } finally {
      setBusy(false);
    }
  }

  if (!currentUser || currentUser.role === "customer" || !currentUser.canSwitchAccounts) {
    return null;
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (mounted && visible) closePanel();
          else openPanel();
        }}
        className="mt-2 flex min-h-[38px] w-full items-center justify-between gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-left text-xs font-medium text-slate-200 transition-colors hover:border-teal-500/50 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        aria-haspopup="dialog"
        aria-expanded={mounted && visible}
        aria-controls="account-switcher-panel"
      >
        <span className="flex min-w-0 items-center gap-2">
          <ArrowLeftRight className="h-3.5 w-3.5 shrink-0 text-teal-400" />
          <span className="truncate whitespace-nowrap">Switch Account</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-150 ${
            mounted && visible ? "rotate-180" : ""
          }`}
        />
      </button>

      {mounted &&
        createPortal(
          <div
            className={`fixed inset-0 z-[70] transition-opacity duration-150 ease-out motion-reduce:transition-none ${
              visible ? "bg-black/45 opacity-100 md:bg-black/20" : "bg-black/0 opacity-0"
            }`}
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closePanel();
            }}
          >
            <section
              ref={panelRef}
              id="account-switcher-panel"
              role="dialog"
              aria-modal="true"
              aria-labelledby="account-switcher-title"
              aria-describedby="account-switcher-description"
              onKeyDown={handlePanelKeyDown}
              style={placement.mobile ? undefined : { top: placement.top, left: placement.left }}
              className={`fixed flex flex-col overflow-hidden border border-slate-700/90 bg-slate-950 text-white shadow-2xl transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                placement.mobile
                  ? "inset-x-3 bottom-3 max-h-[85dvh] rounded-xl"
                  : `w-[min(392px,calc(100vw-24px))] max-h-[min(82vh,38rem)] rounded-lg ${placement.originClass}`
              } ${
                visible
                  ? "translate-y-0 scale-100 opacity-100"
                  : placement.mobile
                    ? "translate-y-3 scale-100 opacity-0"
                    : "translate-y-1 scale-95 opacity-0"
              }`}
            >
              {/* Fixed Pop-Out Header */}
              <header className="flex shrink-0 items-start justify-between border-b border-slate-800 px-4 py-3.5 sm:px-5">
                <div className="min-w-0">
                  <h2 id="account-switcher-title" className="text-sm font-semibold text-white sm:text-base">
                    Switch Account
                  </h2>
                  <p id="account-switcher-description" className="mt-0.5 text-xs text-slate-400">
                    Choose one of your linked accounts.
                  </p>
                </div>
                <button
                  ref={closeButtonRef}
                  type="button"
                  onClick={() => closePanel()}
                  disabled={switchingId !== null}
                  className="ml-3 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:opacity-50"
                  aria-label="Close account switcher"
                >
                  <X className="h-4 w-4" />
                </button>
              </header>

              {/* Inline Status / Error Feedback */}
              {(error || notice) && (
                <div className="shrink-0 px-4 pt-3 sm:px-5">
                  {error && (
                    <p
                      className="rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-200"
                      role="alert"
                    >
                      {error}
                    </p>
                  )}
                  {!error && notice && (
                    <p
                      className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
                      role="status"
                    >
                      {notice}
                    </p>
                  )}
                </div>
              )}

              {/* Independently Scrollable Account List */}
              <div
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-700 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-1.5"
                style={{ maxHeight: placement.mobile ? "42dvh" : "min(38vh, 21rem)" }}
              >
                {accountsLoading && !accounts ? (
                  <div className="space-y-2 py-2" role="status" aria-live="polite">
                    <div className="flex items-center justify-center gap-2 py-3 text-xs text-slate-300">
                      <Loader2 className="h-4 w-4 animate-spin text-teal-400" />
                      <span>Loading linked accounts...</span>
                    </div>
                    {[0, 1].map((skeleton) => (
                      <div
                        key={skeleton}
                        className="flex animate-pulse items-center gap-3 rounded-lg border border-slate-800/80 bg-slate-900/50 px-3 py-3"
                      >
                        <div className="h-10 w-10 rounded-full bg-slate-800" />
                        <div className="flex-1 space-y-1.5">
                          <div className="h-3 w-32 rounded bg-slate-800" />
                          <div className="h-2.5 w-44 rounded bg-slate-800/70" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : loadError ? (
                  <div className="rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-5 text-center">
                    <p className="text-xs text-red-200" role="alert">
                      {loadError}
                    </p>
                    <button
                      type="button"
                      onClick={() => void refreshAccounts()}
                      disabled={accountsLoading}
                      className="mt-3 inline-flex min-h-[36px] items-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:opacity-50"
                    >
                      {accountsLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Retry
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2" role="list" aria-label="Linked accounts">
                    {accounts?.accounts.map((account) => {
                      const isSwitchingThis = switchingId === account.id;
                      const roleLabel = ROLE_LABELS[account.role] ?? account.role;

                      return (
                        <div
                          key={account.id}
                          role="listitem"
                          className={`flex items-center gap-2 rounded-lg border transition-colors ${
                            account.active
                              ? "border-teal-500/55 bg-teal-500/10"
                              : "border-slate-800 bg-slate-900/75 hover:border-slate-600 hover:bg-slate-900"
                          }`}
                        >
                          {account.active ? (
                            <div
                              className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 px-3 py-2.5"
                              aria-current="true"
                            >
                              <AccountAvatar
                                name={account.name}
                                avatarUrl={account.avatarUrl}
                                active
                              />
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-semibold text-white">
                                  {account.name}
                                </p>
                                <p className="truncate text-xs text-slate-400">{account.email}</p>
                                <p className="mt-1 flex items-center gap-1.5 text-[11px] text-teal-300">
                                  <span>{roleLabel}</span>
                                  {account.isPrimary && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-slate-400">Primary</span>
                                    </>
                                  )}
                                </p>
                              </div>
                              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-teal-300">
                                <Check className="h-3.5 w-3.5" />
                                Active
                              </span>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                data-account-select="true"
                                disabled={switchingId !== null || busy}
                                onClick={() => void switchAccount(account)}
                                className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 rounded-l-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-60"
                                aria-label={`Switch to ${account.name}, ${roleLabel}`}
                              >
                                <AccountAvatar
                                  name={account.name}
                                  avatarUrl={account.avatarUrl}
                                  active={false}
                                />
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-sm font-medium text-slate-100">
                                    {account.name}
                                  </p>
                                  <p className="truncate text-xs text-slate-400">{account.email}</p>
                                  <p className="mt-1 flex items-center gap-1.5 text-[11px] text-teal-300">
                                    <span>{roleLabel}</span>
                                    {account.isPrimary && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="text-slate-400">Primary</span>
                                      </>
                                    )}
                                  </p>
                                </div>
                                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-slate-300">
                                  {isSwitchingThis ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-400" />
                                      <span>Switching</span>
                                    </>
                                  ) : (
                                    <ArrowLeftRight className="h-4 w-4 text-slate-400" />
                                  )}
                                </span>
                              </button>
                              {!account.isPrimary && (
                                <button
                                  type="button"
                                  disabled={busy || switchingId !== null}
                                  onClick={() => void unlinkAccount(account)}
                                  className="mr-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-red-500/15 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:cursor-not-allowed disabled:opacity-50"
                                  title={`Unlink ${account.name}`}
                                  aria-label={`Unlink ${account.name}`}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}

                    {accounts && accounts.accounts.length <= 1 && (
                      <div className="rounded-lg border border-dashed border-slate-700/80 px-3 py-4 text-center">
                        <p className="text-xs font-medium text-slate-300">
                          No other linked accounts yet.
                        </p>
                        <p className="mt-1 text-[11px] text-slate-400">
                          Use the button below to verify and link an authorized account.
                        </p>
                      </div>
                    )}

                    {accountsLoading && accounts && (
                      <p
                        className="flex items-center justify-center gap-2 py-2 text-xs text-slate-400"
                        role="status"
                      >
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-400" />
                        Refreshing accounts...
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Sticky Pop-Out Footer */}
              <footer className="shrink-0 border-t border-slate-800 bg-slate-950 px-4 py-3 sm:px-5">
                <button
                  type="button"
                  disabled={!canLink || busy || switchingId !== null}
                  onClick={() => {
                    setLinkFormOpen((value) => !value);
                    setError("");
                  }}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-md border border-teal-500/40 bg-teal-500/10 px-4 py-2 text-xs font-semibold text-teal-200 transition-colors hover:bg-teal-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span>Link Another Account</span>
                </button>

                {!isPrimarySession && accounts && (
                  <p className="mt-1.5 text-center text-[11px] text-slate-400">
                    Switch to your primary account to link another account.
                  </p>
                )}

                {linkFormOpen && canLink && (
                  <form
                    onSubmit={submitLink}
                    className="mt-3 space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/80 p-3"
                  >
                    <label className="block text-xs font-medium text-slate-300">
                      Existing account email
                      <input
                        ref={emailInputRef}
                        autoComplete="username"
                        type="email"
                        required
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        placeholder="staff@alempharmacy.com"
                        className="mt-1 h-9 w-full rounded border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500"
                      />
                    </label>
                    <label className="block text-xs font-medium text-slate-300">
                      Account password
                      <input
                        autoComplete="current-password"
                        type="password"
                        required
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        className="mt-1 h-9 w-full rounded border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500"
                      />
                    </label>
                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setLinkFormOpen(false);
                          setPassword("");
                          setError("");
                        }}
                        className="inline-flex h-9 items-center justify-center rounded border border-slate-700 px-3 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={busy}
                        className="inline-flex h-9 flex-1 items-center justify-center gap-2 rounded bg-teal-600 px-4 text-xs font-semibold text-white hover:bg-teal-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-300 disabled:opacity-50"
                      >
                        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {busy ? "Verifying..." : "Verify & Link"}
                      </button>
                    </div>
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