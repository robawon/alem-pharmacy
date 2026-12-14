
import "server-only";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

const COOKIE_NAME = "alem_session";
const SESSION_DURATION = 60 * 60 * 24 * 7; // 7 days

function getSecret() {
  const secret = process.env.SESSION_SECRET;

  if (!secret) {
    throw new Error("SESSION_SECRET is not configured");
  }

  return new TextEncoder().encode(secret);
}

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: string;
  avatarUrl?: string;
  passwordChangeRequired: boolean;
};

export type GetSessionOptions = {
  allowPasswordChange?: boolean;
};

export async function createSession(user: SessionUser) {
  const token = await new SignJWT(user)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(getSecret());

  cookies().set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DURATION,
  });
}

export async function getSession(
  { allowPasswordChange = false }: GetSessionOptions = {},
): Promise<SessionUser | null> {
  const token = cookies().get(COOKIE_NAME)?.value;

  if (!token) return null;

  let payload;
  try {
    ({ payload } = await jwtVerify(token, getSecret()));

    if (
      typeof payload.id !== "string" ||
      typeof payload.email !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.role !== "string"
    ) {
      return null;
    }

  } catch {
    return null;
  }

  const profile = await prisma.staff_profiles.findUnique({
    where: { id: payload.id as string },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      status: true,
      is_active: true,
      is_verified: true,
      avatar_url: true,
      user_credentials: { select: { password_change_required: true } },
    },
  });
  if (
    !profile ||
    profile.status !== "active" ||
    !profile.is_active ||
    (profile.role !== "customer" && !profile.is_verified) ||
    (profile.user_credentials?.password_change_required && !allowPasswordChange)
  ) return null;

  return {
    id: profile.id,
    email: profile.email,
    name: profile.name,
    role: profile.role,
    avatarUrl: profile.avatar_url ?? undefined,
    passwordChangeRequired: profile.user_credentials?.password_change_required ?? false,
  };
}

export async function deleteSession() {
  cookies().delete(COOKIE_NAME);
}
