import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { invalidateAccountSwitchAuthorizations } from "@/lib/account-switch-invalidation";

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  const users = await prisma.staff_profiles.findMany({
    where: { is_verified: false },
    select: { id: true, name: true, email: true, role: true, joined_at: true },
    orderBy: { joined_at: "desc" },
  });
  return NextResponse.json({ success: true, data: users });
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });

  try {
    const body = await request.json();
    const id = String(body.id ?? "");
    const decision = String(body.decision ?? "");
    if (!id || !["approve", "reject"].includes(decision)) {
      return NextResponse.json({ success: false, message: "A user ID and approve/reject decision are required." }, { status: 400 });
    }

    await prisma.$transaction(async (tx) => {
      const current = await tx.staff_profiles.findUnique({ where: { id } });
      if (!current) throw new Error("User not found");
      if (current.is_verified) throw new Error("This user has already been reviewed");

      const approved = decision === "approve";
      await tx.staff_profiles.update({
        where: { id },
        data: {
          is_verified: true,
          is_active: approved,
          status: approved ? "active" : "suspended",
        },
      });
      if (!approved) {
        await invalidateAccountSwitchAuthorizations(
          tx,
          id,
          session.id,
          session.role,
          "account_rejected",
          true,
        );
      }
      await tx.audit_logs.create({
        data: {
          action_type: approved ? "ACCOUNT_APPROVED" : "ACCOUNT_REJECTED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: `${approved ? "Approved" : "Rejected"} registration for ${current.email}`,
          performed_by: /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(session.id) ? session.id : null,
          table_name: "staff_profiles",
          record_id: /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id) ? id : null,
        },
      });
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to review user.";
    console.error("Pending user review failed:", error);
    return NextResponse.json({ success: false, message }, { status: 400 });
  }
}
