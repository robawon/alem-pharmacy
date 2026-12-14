import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

function uuidOrNull(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist"].includes(session.role)) {
    return NextResponse.json({ success: true, data: [] });
  }
  const logs = await prisma.audit_logs.findMany({ orderBy: { timestamp: "desc" }, take: 1000 });
  return NextResponse.json({ success: true, data: logs });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  try {
    const body = await request.json();
    const action = String(body.action_type ?? "").trim();
    const payload = String(body.payload_delta ?? "").trim();
    if (!action || !payload) {
      return NextResponse.json({ success: false, message: "Action and audit details are required." }, { status: 400 });
    }

    const log = await prisma.audit_logs.create({
      data: {
        id: typeof body.id === "string" ? body.id : undefined,
        action_type: action,
        user_id: session.id,
        user_role: session.role,
        payload_delta: payload,
        performed_by: uuidOrNull(session.id),
        table_name: typeof body.table_name === "string" ? body.table_name : null,
        record_id: typeof body.record_id === "string" ? uuidOrNull(body.record_id) : null,
      },
    });
    return NextResponse.json({ success: true, data: log }, { status: 201 });
  } catch (error) {
    console.error("Audit log append failed:", error);
    return NextResponse.json({ success: false, message: "Unable to record audit event." }, { status: 500 });
  }
}
