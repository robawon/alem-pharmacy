"use client";

import { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { KeyRound, Lock, Eye, EyeOff, Sparkles, Copy, Check, AlertCircle, Loader2, User } from "lucide-react";

export type TargetUser = {
  id: string;
  name: string;
  email: string;
  role?: string;
};

interface AdminResetPasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetUser: TargetUser | null;
  onSuccess?: () => void;
}

export function AdminResetPasswordModal({
  isOpen,
  onClose,
  targetUser,
  onSuccess,
}: AdminResetPasswordModalProps) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setNewPassword("");
      setConfirmPassword("");
      setError(null);
      setSuccessMsg(null);
      setCopied(false);
      setConfirming(false);
    }
  }, [isOpen]);

  if (!targetUser) return null;

  const generateRandomPassword = () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    const randomValues = new Uint32Array(20);
    crypto.getRandomValues(randomValues);
    let pass = "";
    for (const value of randomValues) {
      pass += chars[value % chars.length];
    }
    setNewPassword(pass);
    setConfirmPassword(pass);
    setError(null);
  };

  const copyToClipboard = () => {
    if (!newPassword) return;
    navigator.clipboard.writeText(newPassword);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const reviewReset = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!newPassword) {
      setError("Please enter a new password.");
      return;
    }

    if (newPassword.length < 6) {
      setError("Password must be at least 6 characters long.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setConfirming(true);
  };

  const handleReset = async () => {
    setError(null);
    setSuccessMsg(null);
    setLoading(true);

    try {
      const res = await fetch("/api/admin/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: targetUser.id,
          newPassword,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Failed to reset password.");
      }

      setSuccessMsg(data.message || `Password for ${targetUser.name} has been reset successfully!`);
      onSuccess?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "An error occurred while resetting the password.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md bg-slate-900 border-slate-700 text-white">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl font-bold text-white">
            <KeyRound className="h-5 w-5 text-amber-400" />
            Reset User Password
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            Set a new login password for this user account.
          </DialogDescription>
        </DialogHeader>

        {/* User Card */}
        <div className="flex items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/80 p-3 my-2">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-800 text-slate-300">
            <User className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-white truncate">{targetUser.name}</p>
            <p className="text-xs text-slate-400 truncate">{targetUser.email}</p>
            {targetUser.role && (
              <span className="inline-block mt-1 text-[10px] px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 uppercase tracking-wider font-semibold">
                {targetUser.role}
              </span>
            )}
          </div>
        </div>

        <form onSubmit={reviewReset} className="space-y-4">
          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-300">
                <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>{successMsg}</span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-md border border-slate-700 bg-slate-950 p-3">
                <code className="break-all font-mono text-sm text-white">{newPassword}</code>
                <Button type="button" variant="ghost" size="sm" onClick={copyToClipboard} className="shrink-0">
                  {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                  <span className="sr-only">Copy temporary password</span>
                </Button>
              </div>
              <p className="text-xs text-slate-400">
                Share this temporary password with the user securely. They must change it after signing in.
              </p>
            </div>
          )}

          {!successMsg && !confirming && (
            <>
              <div className="flex items-center justify-between">
                <Label htmlFor="admin-new-password">New Password</Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={generateRandomPassword}
                  className="h-7 text-xs text-teal-400 hover:text-teal-300 hover:bg-teal-950/50 gap-1"
                >
                  <Sparkles className="h-3 w-3" />
                  Auto-Generate
                </Button>
              </div>

              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <Input
                  id="admin-new-password"
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter or generate new password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="pl-9 pr-20 bg-slate-950/60 border-slate-700 text-white placeholder:text-slate-500 font-mono"
                />
                <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                  {newPassword && (
                    <button
                      type="button"
                      onClick={copyToClipboard}
                      title="Copy Password"
                      className="p-1 text-slate-400 hover:text-white rounded"
                    >
                      {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="p-1 text-slate-400 hover:text-white rounded"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="admin-confirm-password">Confirm Password</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <Input
                    id="admin-confirm-password"
                    type={showPassword ? "text" : "password"}
                    placeholder="Confirm new password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="pl-9 pr-10 bg-slate-950/60 border-slate-700 text-white placeholder:text-slate-500 font-mono"
                  />
                </div>
              </div>
            </>
          )}

          {confirming && !successMsg && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
              Reset the password for <strong>{targetUser.name}</strong> ({targetUser.email})?
              The user will be required to change this temporary password after signing in.
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => confirming && !successMsg ? setConfirming(false) : onClose()}
              className="border-slate-700 text-slate-300 hover:bg-slate-800"
            >
              {successMsg ? "Close" : confirming ? "Back" : "Cancel"}
            </Button>
            {!successMsg && !confirming && (
              <Button
                type="submit"
                disabled={loading}
                className="bg-amber-600 hover:bg-amber-500 text-white font-medium gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Resetting...
                  </>
                ) : (
                  <>
                    <KeyRound className="h-4 w-4" />
                    Reset Password
                  </>
                )}
              </Button>
            )}
            {confirming && !successMsg && (
              <Button
                type="button"
                disabled={loading}
                onClick={handleReset}
                className="bg-amber-600 hover:bg-amber-500 text-white font-medium gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Resetting...
                  </>
                ) : (
                  <>
                    <KeyRound className="h-4 w-4" />
                    Confirm Reset
                  </>
                )}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
