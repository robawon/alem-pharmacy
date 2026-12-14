import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";

const SIGNUP_ROLES = ["customer", "cashier", "pharmacist", "inventory"];

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const role = String(body.role ?? "");

    if (!name || !email || !password || !SIGNUP_ROLES.includes(role)) {
      return NextResponse.json({ success: false, message: "Name, email, password, and a valid role are required." }, { status: 400 });
    }
    if (password.length < 6 || Buffer.byteLength(password, "utf8") > 72) {
      return NextResponse.json({ success: false, message: "Password must be at least 6 characters and no more than 72 bytes." }, { status: 400 });
    }

    const existing = await prisma.staff_profiles.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) return NextResponse.json({ success: false, message: "An account with this email already exists." }, { status: 409 });

    const requiresApproval = role !== "customer";
    const staffId = randomUUID();
    const passwordHash = await hashPassword(password);
    await prisma.$transaction(async (tx) => {
      await tx.staff_profiles.create({
        data: {
          id: staffId,
          name,
          email,
          role,
          status: requiresApproval ? "suspended" : "active",
          is_verified: !requiresApproval,
          is_active: !requiresApproval,
        },
      });
      await tx.user_credentials.create({
        data: { staff_id: staffId, password_hash: passwordHash },
      });
      await tx.audit_logs.create({
        data: {
          action_type: "ACCOUNT_REGISTERED",
          user_id: email,
          user_role: role,
          payload_delta: `${role} account registered${requiresApproval ? " and awaits administrator approval" : ""}`,
        },
      });
    });

    return NextResponse.json({
      success: true,
      requiresApproval,
      message: requiresApproval
        ? "Registration received. An administrator must approve your account before you can sign in."
        : "Account created. You can now sign in.",
    }, { status: 201 });
  } catch (error) {
    console.error("Signup failed:", error);
    return NextResponse.json({ success: false, message: "Unable to create account." }, { status: 500 });
  }
}
