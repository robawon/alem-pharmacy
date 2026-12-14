"use client";

import { useCallback, useEffect, useState } from "react";

type AuthUser = {
  id: string;
  email: string;
  user_metadata?: { name?: string };
};

type AuthProfile = {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  phone?: string;
  created_at?: string;
  avatar_url?: string;
};

export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/me", { cache: "no-store" });
      if (response.status === 401) {
        setUser(null);
        setProfile(null);
        return;
      }
      const result = await response.json();
      if (!response.ok || !result.success || !result.user) {
        throw new Error(result.message || "Unable to restore session.");
      }
      const current = result.user;
      setUser({ id: current.id, email: current.email, user_metadata: { name: current.name } });
      setProfile({
        id: current.id,
        email: current.email,
        name: current.name,
        role: current.role,
        status: "active",
        avatar_url: current.avatarUrl,
      });
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to restore session.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const logout = useCallback(async () => {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || "Unable to log out.");
    setUser(null);
    setProfile(null);
  }, []);

  return { user, profile, loading, error, logout, refreshSession };
}
