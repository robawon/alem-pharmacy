import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { invalidateAccountSwitchAuthorizations } from "@/lib/account-switch-invalidation";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const token = String(body.token ?? "");
    const password = String(body.password ?? "");
    if (!/^[0-9a-f]{64}$/i.test(token) || password.length < 6 || Buffer.byteLength(password, "utf8") > 72) {
      return NextResponse.json({ success: false, message: "The reset link or new password is invalid." }, { status: 400 });
    }

    const tokenHash = createHash("sha256").update(token).digest("hex");
    const passwordHash = await hashPassword(password);
    await prisma.$transaction(async (tx) => {
      const now = new Date();
      const reset = await tx.user_password_resets.findUnique({ where: { token_hash: tokenHash } });
      if (!reset || reset.expires_at <= now) throw new Error("This password reset link is invalid or expired.");
      const consumed = await tx.user_password_resets.deleteMany({
        where: { staff_id: reset.staff_id, token_hash: tokenHash, expires_at: { gt: now } },
      });
      if (consumed.count !== 1) throw new Error("This password reset link has already been used.");
      await tx.user_credentials.update({
        where: { staff_id: reset.staff_id },
        data: {
          password_hash: passwordHash,
          credential_version: { increment: 1 },
          password_change_required: false,
          updated_at: now,
        },
      });
      await invalidateAccountSwitchAuthorizations(tx, reset.staff_id, reset.staff_id, "system");
      await tx.audit_logs.create({
        data: {
          action_type: "PASSWORD_RESET",
          user_id: reset.staff_id,
          user_role: "system",
          payload_delta: "Password reset completed using a one-time email link",
        },
      });
    });
    return NextResponse.json({ success: true, message: "Password updated. You can now sign in." });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === "This password reset link is invalid or expired." ||
        error.message === "This password reset link has already been used.")
    ) {
      return NextResponse.json({ success: false, message: error.message }, { status: 400 });
    }
    console.error("Password reset confirmation failed.");
    return NextResponse.json({ success: false, message: "Unable to reset password." }, { status: 500 });
  }
}
