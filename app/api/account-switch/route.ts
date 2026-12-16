import { NextResponse } from "next/server";
import { verifyPassword } from "@/lib/password";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { auditAccountSwitchEvent } from "@/lib/account-switch-audit";
import { isSameOriginMutation } from "@/lib/request-security";

const INVALID_LINK_MESSAGE = "Unable to verify this account. Check the credentials and authorization, then try again.";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function rootProfile(rootId: string) {
  return prisma.staff_profiles.findUnique({
    where: { id: rootId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      status: true,
      is_active: true,
      is_verified: true,
      avatar_url: true,
    },
  });
}

async function canLinkTarget(rootId: string, rootRole: string, targetId: string) {
  if (rootId === targetId) return false;
  if (rootRole === "admin") return true;
  const target = await prisma.staff_profiles.findUnique({
    where: { id: targetId },
    select: { role: true },
  });
  if (!target || target.role === rootRole) return false;
  return Boolean(await prisma.account_switch_authorizations.findUnique({
    where: {
      owner_staff_id_target_staff_id: {
        owner_staff_id: rootId,
        target_staff_id: targetId,
      },
    },
    select: { owner_staff_id: true },
  }));
}

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });

  try {
    const root = await rootProfile(session.rootId);
    if (!root || root.role === "customer" || root.status !== "active" || !root.is_active || !root.is_verified) {
      return NextResponse.json({ success: false, message: "Account switching is unavailable." }, { status: 403 });
    }

    const authorizationCount = root.role === "admin"
      ? 1
      : await prisma.account_switch_authorizations.count({
          where: { owner_staff_id: root.id },
        });
    if (root.role !== "admin" && authorizationCount === 0) {
      return NextResponse.json({
        success: false,
        message: "Multi-role account switching is only available to administrators and authorized staff.",
      }, { status: 403 });
    }

    const links = await prisma.account_switch_links.findMany({
      where: { owner_staff_id: root.id },
      include: {
        target: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            status: true,
            is_active: true,
            is_verified: true,
            avatar_url: true,
            user_credentials: { select: { credential_version: true } },
          },
        },
      },
      orderBy: { created_at: "asc" },
    });

    const available = [{
      id: root.id,
      name: root.name,
      email: root.email,
      role: root.role,
      avatarUrl: root.avatar_url,
      active: root.id === session.id,
      isPrimary: true,
    }];
    for (const link of links) {
      const target = link.target;
      const authorized = await canLinkTarget(root.id, root.role, target.id);
      const valid =
        target.status === "active" &&
        target.is_active &&
        target.is_verified &&
        target.role !== "customer" &&
        target.user_credentials?.credential_version === link.credential_version &&
        authorized;
      if (!valid) {
        await prisma.$transaction(async (tx) => {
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
                targetStaffId: target.id,
                previousActiveStaffId: session.id,
                newActiveStaffId: null,
                success: true,
                reason: target.user_credentials?.credential_version !== link.credential_version
                  ? "credential_version_mismatch"
                  : "account_or_grant_unavailable",
              }),
              performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
              table_name: "staff_profiles",
              record_id: UUID_PATTERN.test(target.id) ? target.id : undefined,
            },
          });
        });
        continue;
      }

      available.push({
        id: target.id,
        name: target.name,
        email: target.email,
        role: target.role,
        avatarUrl: target.avatar_url,
        active: target.id === session.id,
        isPrimary: false,
      });
    }

    const isPrimarySession = session.id === session.rootId;
    const canLink = isPrimarySession && (root.role === "admin" || authorizationCount > 0);

    return NextResponse.json({
      success: true,
      data: {
        active: {
          id: session.id,
          name: session.name,
          email: session.email,
          role: session.role,
          avatarUrl: session.avatarUrl,
        },
        accounts: available,
        canLink,
        isPrimarySession,
      },
    });
  } catch {
    return NextResponse.json({ success: false, message: "Unable to load linked accounts." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.id !== session.rootId) {
    await auditAccountSwitchEvent({
      event: "ACCOUNT_LINK_ATTEMPT",
      actorId: session.id,
      actorRole: session.role,
      previousStaffId: session.id,
      success: false,
    });
    await auditAccountSwitchEvent({
      event: "ACCOUNT_LINK_FAILED",
      actorId: session.id,
      actorRole: session.role,
      previousStaffId: session.id,
      success: false,
      reason: "return_to_primary_account_before_linking",
    });
    return NextResponse.json({ success: false, message: "Switch to your primary account before linking another account." }, { status: 403 });
  }
  if (!isSameOriginMutation(request)) {
    await auditAccountSwitchEvent({
      event: "ACCOUNT_LINK_FAILED",
      actorId: session.id,
      actorRole: session.role,
      success: false,
      reason: "cross_origin_request",
    });
    return NextResponse.json({ success: false, message: "Request rejected." }, { status: 403 });
  }

  let email = "";
  let password = "";
  try {
    const body = await request.json();
    email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    password = typeof body.password === "string" ? body.password : "";
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  if (!email || !password) {
    return NextResponse.json({ success: false, message: "Email and password are required." }, { status: 400 });
  }

  let targetStaffId: string | null = null;
  try {
    const root = await rootProfile(session.rootId);
    const target = await prisma.staff_profiles.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        is_active: true,
        is_verified: true,
        user_credentials: { select: { password_hash: true, credential_version: true } },
      },
    });
    targetStaffId = target?.id ?? null;
    await auditAccountSwitchEvent({
      event: "ACCOUNT_LINK_ATTEMPT",
      actorId: session.id,
      actorRole: session.role,
      targetStaffId,
      previousStaffId: session.id,
      success: false,
    });

    const eligible = Boolean(
      root &&
      root.role !== "customer" &&
      root.status === "active" &&
      root.is_active &&
      root.is_verified &&
      target &&
      target.id !== root.id &&
      target.role !== "customer" &&
      target.status === "active" &&
      target.is_active &&
      target.is_verified &&
      target.user_credentials &&
      await canLinkTarget(root.id, root.role, target.id),
    );
    const validPassword = eligible && target?.user_credentials
      ? await verifyPassword(password, target.user_credentials.password_hash)
      : false;

    if (!eligible || !validPassword || !root || !target?.user_credentials) {
      await auditAccountSwitchEvent({
        event: "ACCOUNT_LINK_FAILED",
        actorId: session.id,
        actorRole: session.role,
        targetStaffId,
        previousStaffId: session.id,
        success: false,
        reason: !eligible ? "not_eligible_or_not_authorized" : "credential_verification_failed",
      });
      return NextResponse.json({ success: false, message: INVALID_LINK_MESSAGE }, { status: 401 });
    }
    const verifiedCredential = target.user_credentials;

    await prisma.$transaction(async (tx) => {
      const currentTarget = await tx.staff_profiles.findUnique({
        where: { id: target.id },
        select: {
          status: true,
          is_active: true,
          is_verified: true,
          role: true,
          user_credentials: { select: { password_hash: true, credential_version: true } },
        },
      });
      const stillAuthorized = root.role === "admin" || Boolean(
        await tx.account_switch_authorizations.findUnique({
          where: {
            owner_staff_id_target_staff_id: {
              owner_staff_id: root.id,
              target_staff_id: target.id,
            },
          },
          select: { owner_staff_id: true },
        }),
      );
      if (
        !currentTarget ||
        currentTarget.status !== "active" ||
        !currentTarget.is_active ||
        !currentTarget.is_verified ||
        currentTarget.role === "customer" ||
        !currentTarget.user_credentials ||
        currentTarget.user_credentials.password_hash !== verifiedCredential.password_hash ||
        currentTarget.user_credentials.credential_version !== verifiedCredential.credential_version ||
        !stillAuthorized
      ) throw new Error("LINK_VALIDATION_FAILED");

      await tx.account_switch_links.create({
        data: {
          owner_staff_id: root.id,
          target_staff_id: target.id,
          credential_version: currentTarget.user_credentials.credential_version,
        },
      });
      await tx.audit_logs.create({
        data: {
          action_type: "ACCOUNT_LINK_SUCCEEDED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: JSON.stringify({
            actorStaffId: session.id,
            targetStaffId: target.id,
            previousActiveStaffId: session.id,
            newActiveStaffId: null,
            success: true,
          }),
          performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
          table_name: "staff_profiles",
          record_id: UUID_PATTERN.test(target.id) ? target.id : undefined,
        },
      });
    });

    return NextResponse.json({ success: true, message: "Account linked successfully." }, { status: 201 });
  } catch (error) {
    const duplicate = typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
    await auditAccountSwitchEvent({
      event: duplicate ? "ACCOUNT_LINK_FAILED" : "ACCOUNT_LINK_FAILED",
      actorId: session.id,
      actorRole: session.role,
      targetStaffId,
      previousStaffId: session.id,
      success: false,
      reason: duplicate ? "already_linked" : "link_validation_failed",
    });
    return NextResponse.json(
      {
        success: false,
        message: duplicate ? "This account is already linked." : INVALID_LINK_MESSAGE,
      },
      { status: duplicate ? 409 : 401 },
    );
  } finally {
    password = "";
  }
}

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!isSameOriginMutation(request)) return NextResponse.json({ success: false, message: "Request rejected." }, { status: 403 });

  try {
    const body = await request.json();
    const targetStaffId = typeof body.targetStaffId === "string" ? body.targetStaffId : "";
    if (!targetStaffId || targetStaffId === session.rootId || targetStaffId === session.id) {
      return NextResponse.json({ success: false, message: "Switch to your primary account before unlinking." }, { status: 400 });
    }

    const deleted = await prisma.$transaction(async (tx) => {
      const result = await tx.account_switch_links.deleteMany({
        where: { owner_staff_id: session.rootId, target_staff_id: targetStaffId },
      });
      if (result.count === 1) {
        await tx.account_switch_sessions.deleteMany({
          where: { root_staff_id: session.rootId, active_staff_id: targetStaffId },
        });
        await tx.audit_logs.create({
          data: {
            action_type: "ACCOUNT_UNLINK_SUCCEEDED",
            user_id: session.id,
            user_role: session.role,
            payload_delta: JSON.stringify({
              actorStaffId: session.id,
              targetStaffId,
              previousActiveStaffId: session.id,
              newActiveStaffId: null,
              success: true,
            }),
            performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
            table_name: "account_switch_links",
            record_id: UUID_PATTERN.test(targetStaffId) ? targetStaffId : undefined,
          },
        });
      }
      return result;
    });
    if (deleted.count !== 1) {
      await auditAccountSwitchEvent({
        event: "ACCOUNT_UNLINK_FAILED",
        actorId: session.id,
        actorRole: session.role,
        targetStaffId,
        previousStaffId: session.id,
        success: false,
        reason: "link_not_found",
      });
      return NextResponse.json({ success: false, message: "Linked account not found." }, { status: 404 });
    }
    return NextResponse.json({ success: true, message: "Account unlinked." });
  } catch {
    return NextResponse.json({ success: false, message: "Unable to unlink account." }, { status: 400 });
  }
}