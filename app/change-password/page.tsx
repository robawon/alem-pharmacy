"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useStore } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const ROLE_HOME: Record<string, string> = {
  admin: "/admin",
  pharmacist: "/pharmacist",
  cashier: "/pos",
  inventory: "/inventory",
  customer: "/portal",
};

export default function ChangePasswordPage() {
  const { currentUser, dbReady } = useStore();
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!dbReady) return;
    if (!currentUser) {
      router.replace("/login");
    } else if (!currentUser.passwordChangeRequired) {
      router.replace(ROLE_HOME[currentUser.role] || "/");
    }
  }, [currentUser, dbReady, router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (newPassword.length < 6) {
      setError("Your new password must be at least 6 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }

    setSaving(true);
    try {
      const response = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || "Unable to change your password.");
      }

      window.location.assign(ROLE_HOME[currentUser?.role || ""] || "/");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to change your password.");
      setSaving(false);
    }
  }

  if (!dbReady || !currentUser || !currentUser.passwordChangeRequired) {
    return <main className="flex min-h-screen items-center justify-center bg-background text-foreground">Loading secure password page...</main>;
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10 text-foreground">
      <section className="w-full max-w-md space-y-6 rounded-xl border border-border bg-surface-container p-6 shadow-xl">
        <div>
          <h1 className="text-2xl font-bold">Change your temporary password</h1>
          <p className="mt-2 text-sm text-muted">
            Your administrator issued a temporary password. Set a new password to continue.
          </p>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <label className="block space-y-1.5 text-sm">
            <span>Temporary password</span>
            <Input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span>New password</span>
            <Input type="password" autoComplete="new-password" minLength={6} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span>Confirm new password</span>
            <Input type="password" autoComplete="new-password" minLength={6} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
          </label>
          {error && <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
          <Button type="submit" disabled={saving} className="w-full">
            {saving ? "Updating password..." : "Change password"}
          </Button>
        </form>
      </section>
    </main>
  );
}
