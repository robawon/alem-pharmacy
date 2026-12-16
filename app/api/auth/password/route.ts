import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createSession, getSession } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import { invalidateAccountSwitchAuthorizations } from "@/lib/account-switch-invalidation";

export async function POST(request: Request) {
  const session = await getSession({ allowPasswordChange: true });
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });

  try {
    const body = await request.json();
    const currentPassword = String(body.currentPassword ?? "");
    const newPassword = String(body.newPassword ?? "");
    if (!currentPassword || newPassword.length < 6 || Buffer.byteLength(newPassword, "utf8") > 72) {
      return NextResponse.json({ success: false, message: "Invalid password values." }, { status: 400 });
    }
    if (newPassword === currentPassword) {
      return NextResponse.json({ success: false, message: "Choose a password different from your temporary password." }, { status: 400 });
    }

    const credential = await prisma.user_credentials.findUnique({ where: { staff_id: session.id } });
    if (!credential || !(await verifyPassword(currentPassword, credential.password_hash))) {
      return NextResponse.json({ success: false, message: "Current password is incorrect." }, { status: 400 });
    }

    await prisma.$transaction(async (tx) => {
      await tx.user_credentials.update({
        where: { staff_id: session.id },
        data: {
          password_hash: await hashPassword(newPassword),
          credential_version: { increment: 1 },
          password_change_required: false,
          updated_at: new Date(),
        },
      });
      await invalidateAccountSwitchAuthorizations(tx, session.id, session.id, session.role);
      await tx.audit_logs.create({
        data: {
          action_type: "PASSWORD_CHANGED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: "Changed account password",
        },
      });
    });
    await createSession({ ...session, passwordChangeRequired: false });
    return NextResponse.json({ success: true, message: "Password updated successfully." });
  } catch {
    console.error("Password update failed.");
    return NextResponse.json({ success: false, message: "Unable to update password." }, { status: 500 });
  }
}
