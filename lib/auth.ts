
import "server-only";
import { randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

const COOKIE_NAME = "alem_session";
const SESSION_DURATION = 60 * 60 * 24 * 7; // 7 days
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
  rootId: string;
  sessionId: string;
  avatarUrl?: string;
  passwordChangeRequired: boolean;
  canSwitchAccounts?: boolean;
};

export async function hasMultiRoleSwitchAccess(
  rootId: string,
  rootRole: string,
): Promise<boolean> {
  if (rootRole === "customer") return false;
  if (rootRole === "admin") return true;
  const grant = await prisma.account_switch_authorizations.findFirst({
    where: { owner_staff_id: rootId },
    select: { owner_staff_id: true },
  });
  return Boolean(grant);
}

export type GetSessionOptions = {
  allowPasswordChange?: boolean;
};

export async function createSession(user: SessionUser) {
  const profile = await prisma.staff_profiles.findUnique({
    where: { id: user.id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      status: true,
      is_active: true,
      is_verified: true,
      avatar_url: true,
      user_credentials: {
        select: { credential_version: true, password_change_required: true },
      },
    },
  });
  if (
    !profile ||
    !profile.user_credentials ||
    profile.status !== "active" ||
    !profile.is_active ||
    (profile.role !== "customer" && !profile.is_verified)
  ) {
    throw new Error("Unable to establish a session for this account");
  }

  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_DURATION * 1000);
  await prisma.$transaction(async (tx) => {
    if (user.sessionId) {
      await tx.account_switch_sessions.deleteMany({
        where: { session_id: user.sessionId },
      });
    }
    await tx.account_switch_sessions.create({
      data: {
        session_id: sessionId,
        root_staff_id: profile.id,
        active_staff_id: profile.id,
        root_credential_version: profile.user_credentials!.credential_version,
        active_credential_version: profile.user_credentials!.credential_version,
        expires_at: expiresAt,
      },
    });
  });

  const activeUser: SessionUser = {
    id: profile.id,
    email: profile.email,
    name: profile.name,
    role: profile.role,
    rootId: profile.id,
    sessionId,
    avatarUrl: profile.avatar_url ?? undefined,
    passwordChangeRequired: profile.user_credentials.password_change_required,
  };
  const token = await new SignJWT(activeUser)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(getSecret());

  cookies().set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DURATION,
  });
}

export async function switchActiveAccount(
  session: SessionUser,
  targetStaffId: string,
): Promise<SessionUser> {
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_DURATION * 1000);
  const switched = await prisma.$transaction(async (tx) => {
    const [current, root, active, target] = await Promise.all([
      tx.account_switch_sessions.findUnique({
        where: { session_id: session.sessionId },
      }),
      tx.staff_profiles.findUnique({
        where: { id: session.rootId },
        select: {
          id: true,
          role: true,
          status: true,
          is_active: true,
          is_verified: true,
          user_credentials: { select: { credential_version: true } },
        },
      }),
      tx.staff_profiles.findUnique({
        where: { id: session.id },
        select: {
          id: true,
          role: true,
          status: true,
          is_active: true,
          is_verified: true,
          user_credentials: { select: { credential_version: true } },
        },
      }),
      tx.staff_profiles.findUnique({
        where: { id: targetStaffId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          is_active: true,
          is_verified: true,
          avatar_url: true,
          user_credentials: {
            select: { credential_version: true, password_change_required: true },
          },
        },
      }),
    ]);

    if (
      !current ||
      current.root_staff_id !== session.rootId ||
      current.active_staff_id !== session.id ||
      current.expires_at <= new Date() ||
      !root ||
      !active ||
      !root.user_credentials ||
      !active.user_credentials ||
      root.status !== "active" ||
      !root.is_active ||
      !root.is_verified ||
      active.status !== "active" ||
      !active.is_active ||
      !active.is_verified ||
      root.user_credentials.credential_version !== current.root_credential_version ||
      active.user_credentials.credential_version !== current.active_credential_version ||
      active.role !== session.role
    ) {
      throw new Error("SESSION_INVALID");
    }

    if (
      !target ||
      !target.user_credentials ||
      target.role === "customer" ||
      target.status !== "active" ||
      !target.is_active ||
      !target.is_verified
    ) {
      if (target && target.id !== root.id) {
        await tx.account_switch_links.deleteMany({
          where: { owner_staff_id: root.id, target_staff_id: target.id },
        });
        await tx.audit_logs.create({
          data: {
            action_type: "ACCOUNT_SWITCH_AUTHORIZATION_INVALIDATED",
            user_id: session.id,
            user_role: session.role,
            payload_delta: JSON.stringify({
              actorStaffId: session.id,
              ownerStaffId: root.id,
              targetStaffId: target.id,
              previousActiveStaffId: session.id,
              newActiveStaffId: null,
              success: true,
              reason: "account_unavailable",
            }),
            performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
            table_name: "account_switch_links",
            record_id: UUID_PATTERN.test(target.id) ? target.id : undefined,
          },
        });
        return { error: "TARGET_UNAVAILABLE" as const };
      }
      throw new Error("TARGET_UNAVAILABLE");
    }

    if (target.id !== root.id) {
      const link = await tx.account_switch_links.findUnique({
        where: {
          owner_staff_id_target_staff_id: {
            owner_staff_id: root.id,
            target_staff_id: target.id,
          },
        },
      });
      if (!link) throw new Error("LINK_REQUIRED");
      if (link.credential_version !== target.user_credentials.credential_version) {
        await tx.account_switch_links.deleteMany({
          where: { owner_staff_id: root.id, target_staff_id: target.id },
        });
        await tx.audit_logs.create({
          data: {
            action_type: "ACCOUNT_SWITCH_AUTHORIZATION_INVALIDATED",
            user_id: root.id,
            user_role: root.role,
            payload_delta: JSON.stringify({
              actorStaffId: root.id,
              ownerStaffId: root.id,
              targetStaffId: target.id,
              previousActiveStaffId: session.id,
              newActiveStaffId: null,
              success: true,
              reason: "credential_version_mismatch",
            }),
            performed_by: UUID_PATTERN.test(root.id) ? root.id : undefined,
            table_name: "account_switch_links",
            record_id: UUID_PATTERN.test(target.id) ? target.id : undefined,
          },
        });
        return { error: "LINK_INVALIDATED" as const };
      }

      if (root.role !== "admin") {
        if (root.role === target.role) throw new Error("NOT_AUTHORIZED");
        const authorization = await tx.account_switch_authorizations.findUnique({
          where: {
            owner_staff_id_target_staff_id: {
              owner_staff_id: root.id,
              target_staff_id: target.id,
            },
          },
        });
        if (!authorization) throw new Error("NOT_AUTHORIZED");
      }
    }

    const deleted = await tx.account_switch_sessions.deleteMany({
      where: {
        session_id: session.sessionId,
        root_staff_id: root.id,
        active_staff_id: session.id,
      },
    });
    if (deleted.count !== 1) throw new Error("SESSION_INVALID");

    await tx.account_switch_sessions.create({
      data: {
        session_id: sessionId,
        root_staff_id: root.id,
        active_staff_id: target.id,
        root_credential_version: root.user_credentials.credential_version,
        active_credential_version: target.user_credentials.credential_version,
        expires_at: expiresAt,
      },
    });
    await tx.audit_logs.create({
      data: {
        action_type: "ACCOUNT_SWITCH_SUCCEEDED",
        user_id: session.id,
        user_role: session.role,
        payload_delta: JSON.stringify({
          rootStaffId: root.id,
          previousStaffId: session.id,
          newStaffId: target.id,
          success: true,
        }),
        performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
        table_name: "staff_profiles",
        record_id: UUID_PATTERN.test(target.id) ? target.id : undefined,
      },
    });

    return { target, rootRole: root.role };
  });
  if ("error" in switched) throw new Error(switched.error);

  const canSwitchAccounts = await hasMultiRoleSwitchAccess(session.rootId, switched.rootRole);
  const activeUser: SessionUser = {
    id: switched.target.id,
    email: switched.target.email,
    name: switched.target.name,
    role: switched.target.role,
    rootId: session.rootId,
    sessionId,
    avatarUrl: switched.target.avatar_url ?? undefined,
    passwordChangeRequired: switched.target.user_credentials!.password_change_required,
    canSwitchAccounts,
  };
  const token = await new SignJWT({
    id: activeUser.id,
    email: activeUser.email,
    name: activeUser.name,
    role: activeUser.role,
    rootId: activeUser.rootId,
    sessionId: activeUser.sessionId,
    avatarUrl: activeUser.avatarUrl,
    passwordChangeRequired: activeUser.passwordChangeRequired,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(getSecret());

  cookies().set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DURATION,
  });
  return activeUser;
}

export async function getSession(
  { allowPasswordChange = false }: GetSessionOptions = {},
): Promise<SessionUser | null> {
  const token = cookies().get(COOKIE_NAME)?.value;

  if (!token) return null;

  let payload;
  try {
    ({ payload } = await jwtVerify(token, getSecret()));

    if (typeof payload.sessionId !== "string") {
      return null;
    }
  } catch {
    return null;
  }

  const sessionId = payload.sessionId as string;
  const sessionRecord = await prisma.account_switch_sessions.findUnique({
    where: { session_id: sessionId },
    select: {
      root_staff_id: true,
      active_staff_id: true,
      root_credential_version: true,
      active_credential_version: true,
      expires_at: true,
    },
  });
  if (!sessionRecord || sessionRecord.expires_at <= new Date()) return null;
  if (
    payload.id !== sessionRecord.active_staff_id ||
    payload.rootId !== sessionRecord.root_staff_id
  ) return null;

  const [profile, root] = await Promise.all([
    prisma.staff_profiles.findUnique({
      where: { id: sessionRecord.active_staff_id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        is_active: true,
        is_verified: true,
        avatar_url: true,
        user_credentials: {
          select: { credential_version: true, password_change_required: true },
        },
      },
    }),
    prisma.staff_profiles.findUnique({
      where: { id: sessionRecord.root_staff_id },
      select: {
        id: true,
        status: true,
        is_active: true,
        is_verified: true,
        role: true,
        user_credentials: { select: { credential_version: true } },
      },
    }),
  ]);
  if (
    !profile ||
    !root ||
    !profile.user_credentials ||
    !root.user_credentials ||
    profile.status !== "active" ||
    !profile.is_active ||
    (profile.role !== "customer" && !profile.is_verified) ||
    root.status !== "active" ||
    !root.is_active ||
    (root.role !== "customer" && !root.is_verified) ||
    profile.user_credentials.credential_version !== sessionRecord.active_credential_version ||
    root.user_credentials.credential_version !== sessionRecord.root_credential_version
  ) return null;

  if (
    profile.user_credentials.password_change_required &&
    !allowPasswordChange
  ) return null;

  if (sessionRecord.active_staff_id !== sessionRecord.root_staff_id) {
    const [link, authorization] = await Promise.all([
      prisma.account_switch_links.findUnique({
        where: {
          owner_staff_id_target_staff_id: {
            owner_staff_id: root.id,
            target_staff_id: profile.id,
          },
        },
      }),
      root.role === "admin"
        ? Promise.resolve(true)
        : prisma.account_switch_authorizations.findUnique({
            where: {
              owner_staff_id_target_staff_id: {
                owner_staff_id: root.id,
                target_staff_id: profile.id,
              },
            },
            select: { owner_staff_id: true },
          }),
    ]);
    const authorized = root.role === "admin" || (
      root.role !== profile.role && Boolean(authorization)
    );
    if (
      !link ||
      link.credential_version !== profile.user_credentials.credential_version ||
      !authorized
    ) {
      await prisma.$transaction(async (tx) => {
        await tx.account_switch_sessions.deleteMany({ where: { session_id: sessionId } });
        if (link && link.credential_version !== profile.user_credentials!.credential_version) {
          await tx.account_switch_links.deleteMany({
            where: { owner_staff_id: root.id, target_staff_id: profile.id },
          });
          await tx.audit_logs.create({
            data: {
              action_type: "ACCOUNT_SWITCH_AUTHORIZATION_INVALIDATED",
              user_id: root.id,
              user_role: root.role,
              payload_delta: JSON.stringify({
                actorStaffId: root.id,
                targetStaffId: profile.id,
                previousActiveStaffId: profile.id,
                newActiveStaffId: null,
                success: true,
                reason: "credential_version_mismatch",
              }),
              performed_by: UUID_PATTERN.test(root.id) ? root.id : undefined,
              table_name: "account_switch_links",
              record_id: UUID_PATTERN.test(profile.id) ? profile.id : undefined,
            },
          });
        }
      });
      return null;
    }
  }

  const canSwitchAccounts = await hasMultiRoleSwitchAccess(root.id, root.role);

  return {
    id: profile.id,
    email: profile.email,
    name: profile.name,
    role: profile.role,
    rootId: root.id,
    sessionId,
    avatarUrl: profile.avatar_url ?? undefined,
    passwordChangeRequired: profile.user_credentials.password_change_required,
    canSwitchAccounts,
  };
}

export async function deleteSession() {
  const token = cookies().get(COOKIE_NAME)?.value;
  if (token) {
    try {
      const { payload } = await jwtVerify(token, getSecret());
      if (typeof payload.sessionId === "string") {
        await prisma.account_switch_sessions.deleteMany({
          where: { session_id: payload.sessionId },
        });
      }
    } catch {
      // Clearing an invalid cookie is still a successful logout.
    }
  }
  cookies().delete(COOKIE_NAME);
}
