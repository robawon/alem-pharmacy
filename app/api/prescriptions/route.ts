import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist"].includes(session.role)) {
    return NextResponse.json({ success: true, data: [] });
  }
  const prescriptions = await prisma.prescriptions.findMany({ orderBy: { created_at: "desc" } });
  return NextResponse.json({ success: true, data: prescriptions });
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist"].includes(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const id = String(body.id ?? "");
    const status = String(body.status ?? "");
    if (!id || !["verified", "rejected"].includes(status)) {
      return NextResponse.json({ success: false, message: "A prescription ID and valid status are required." }, { status: 400 });
    }
    if (status === "rejected" && !String(body.rejection_reason ?? "").trim()) {
      return NextResponse.json({ success: false, message: "A rejection reason is required." }, { status: 400 });
    }

    await prisma.$transaction(async (tx) => {
      const current = await tx.prescriptions.findUnique({ where: { id } });
      if (!current) throw new Error("Prescription not found.");
      if (current.status !== "pending") throw new Error("Only pending prescriptions can be reviewed.");
      const now = new Date();
      await tx.prescriptions.update({
        where: { id },
        data: status === "verified"
          ? { status, verified_at: now }
          : { status, rejected_at: now, rejection_reason: String(body.rejection_reason).trim() },
      });
      await tx.audit_logs.create({
        data: {
          action_type: status === "verified" ? "PRESCRIPTION_VERIFIED" : "PRESCRIPTION_REJECTED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: `${status === "verified" ? "Verified" : "Rejected"} prescription ${id}${status === "rejected" ? `: ${String(body.rejection_reason).trim()}` : ""}`,
        },
      });
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to update prescription.";
    console.error("Prescription review failed:", error);
    return NextResponse.json({ success: false, message }, { status: 400 });
  }
}
