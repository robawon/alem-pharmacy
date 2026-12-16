import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { auditAccountSwitchEvent } from "@/lib/account-switch-audit";
import { isSameOriginMutation } from "@/lib/request-security";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });

  try {
    const authorizations = await prisma.account_switch_authorizations.findMany({
      include: {
        owner: { select: { id: true, name: true, email: true, role: true } },
        target: { select: { id: true, name: true, email: true, role: true } },
      },
      orderBy: { created_at: "desc" },
    });
    return NextResponse.json({ success: true, data: authorizations });
  } catch {
    return NextResponse.json({ success: false, message: "Unable to load authorizations." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  if (!isSameOriginMutation(request)) return NextResponse.json({ success: false, message: "Request rejected." }, { status: 403 });

  let ownerStaffId = "";
  let targetStaffId = "";
  try {
    const body = await request.json();
    ownerStaffId = typeof body.ownerStaffId === "string" ? body.ownerStaffId : "";
    targetStaffId = typeof body.targetStaffId === "string" ? body.targetStaffId : "";
    if (!ownerStaffId || !targetStaffId || ownerStaffId === targetStaffId) {
      return NextResponse.json({ success: false, message: "Select two different staff accounts." }, { status: 400 });
    }

    await prisma.$transaction(async (tx) => {
      const accounts = await tx.staff_profiles.findMany({
        where: { id: { in: [ownerStaffId, targetStaffId] } },
        select: {
          id: true,
          role: true,
          status: true,
          is_active: true,
          is_verified: true,
          user_credentials: { select: { id: true } },
        },
      });
      const eligible = accounts.length === 2 && accounts[0].role !== accounts[1].role && accounts.every((account) =>
        account.role !== "customer" &&
        account.status === "active" &&
        account.is_active &&
        account.is_verified &&
        Boolean(account.user_credentials),
      );
      if (!eligible) throw new Error("ACCOUNTS_NOT_ELIGIBLE");

      await tx.account_switch_authorizations.upsert({
        where: {
          owner_staff_id_target_staff_id: { owner_staff_id: ownerStaffId, target_staff_id: targetStaffId },
        },
        create: { owner_staff_id: ownerStaffId, target_staff_id: targetStaffId, granted_by: session.id },
        update: { granted_by: session.id, created_at: new Date() },
      });
      await tx.audit_logs.create({
        data: {
          action_type: "ACCOUNT_SWITCH_AUTHORIZATION_GRANTED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: JSON.stringify({
            actorStaffId: session.id,
            ownerStaffId,
            targetStaffId,
            previousActiveStaffId: null,
            newActiveStaffId: null,
            success: true,
          }),
          performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
          table_name: "account_switch_authorizations",
          record_id: UUID_PATTERN.test(targetStaffId) ? targetStaffId : undefined,
        },
      });
    });
    return NextResponse.json({ success: true, message: "Account pair authorized." }, { status: 201 });
  } catch (error) {
    await auditAccountSwitchEvent({
      event: "ACCOUNT_SWITCH_AUTHORIZATION_FAILED",
      actorId: session.id,
      actorRole: session.role,
      targetStaffId: targetStaffId || null,
      success: false,
      reason: error instanceof Error ? error.message : "authorization_failed",
    });
    return NextResponse.json({ success: false, message: "Unable to authorize those accounts." }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  if (!isSameOriginMutation(request)) return NextResponse.json({ success: false, message: "Request rejected." }, { status: 403 });

  try {
    const body = await request.json();
    const ownerStaffId = typeof body.ownerStaffId === "string" ? body.ownerStaffId : "";
    const targetStaffId = typeof body.targetStaffId === "string" ? body.targetStaffId : "";
    if (!ownerStaffId || !targetStaffId) {
      return NextResponse.json({ success: false, message: "Both staff accounts are required." }, { status: 400 });
    }
    await prisma.$transaction(async (tx) => {
      const deleted = await tx.account_switch_authorizations.deleteMany({
        where: { owner_staff_id: ownerStaffId, target_staff_id: targetStaffId },
      });
      if (deleted.count !== 1) throw new Error("AUTHORIZATION_NOT_FOUND");
      await tx.account_switch_links.deleteMany({
        where: { owner_staff_id: ownerStaffId, target_staff_id: targetStaffId },
      });
      await tx.account_switch_sessions.deleteMany({
        where: { root_staff_id: ownerStaffId, active_staff_id: targetStaffId },
      });
      await tx.audit_logs.create({
        data: {
          action_type: "ACCOUNT_SWITCH_AUTHORIZATION_REVOKED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: JSON.stringify({
            actorStaffId: session.id,
            ownerStaffId,
            targetStaffId,
            previousActiveStaffId: null,
            newActiveStaffId: null,
            success: true,
          }),
          performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
          table_name: "account_switch_authorizations",
          record_id: UUID_PATTERN.test(targetStaffId) ? targetStaffId : undefined,
        },
      });
    });
    return NextResponse.json({ success: true, message: "Account pair authorization revoked." });
  } catch (error) {
    if (error instanceof Error && error.message === "AUTHORIZATION_NOT_FOUND") {
      return NextResponse.json({ success: false, message: "Authorization not found." }, { status: 404 });
    }
    return NextResponse.json({ success: false, message: "Unable to revoke authorization." }, { status: 400 });
  }
}