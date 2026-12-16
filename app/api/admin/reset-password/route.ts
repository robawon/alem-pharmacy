import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { getSession } from "@/lib/auth";
import { invalidateAccountSwitchAuthorizations } from "@/lib/account-switch-invalidation";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const body = await req.json();
    const { userId, newPassword } = body;

    if (typeof userId !== "string" || typeof newPassword !== "string" || !userId || !newPassword) {
      return NextResponse.json(
        { error: "User ID and new password are required." },
        { status: 400 }
      );
    }

    if (newPassword.length < 6 || Buffer.byteLength(newPassword, "utf8") > 72) {
      return NextResponse.json(
        { error: "Password must be at least 6 characters and no more than 72 bytes." },
        { status: 400 }
      );
    }

    const passwordHash = await hashPassword(newPassword);
    await prisma.$transaction(async (tx) => {
      const target = await tx.staff_profiles.findUnique({
        where: { id: userId },
        select: { id: true },
      });
      if (!target) {
        throw new Error("TARGET_USER_NOT_FOUND");
      }

      await tx.user_credentials.upsert({
        where: { staff_id: userId },
        update: {
          password_hash: passwordHash,
          credential_version: { increment: 1 },
          password_change_required: true,
          updated_at: new Date(),
        },
        create: {
          staff_id: userId,
          password_hash: passwordHash,
          password_change_required: true,
        },
      });
      await invalidateAccountSwitchAuthorizations(tx, userId, session.id, session.role);
      await tx.audit_logs.create({
        data: {
          action_type: "password_reset",
          user_id: session.id,
          user_role: session.role,
          payload_delta: `Administrator ${session.id} reset the password for staff account ${userId}`,
          performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
          table_name: "staff_profiles",
          record_id: UUID_PATTERN.test(userId) ? userId : undefined,
        },
      });
    });

    return NextResponse.json({
      success: true,
      message: "User password reset successfully.",
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.message === "TARGET_USER_NOT_FOUND") {
      return NextResponse.json({ error: "The selected user does not exist." }, { status: 404 });
    }
    console.error("Admin password reset failed.");
    return NextResponse.json({ error: "Unable to reset the user password." }, { status: 500 });
  }
}
