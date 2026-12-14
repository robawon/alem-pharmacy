import { NextResponse } from "next/server";
import { deleteSession, getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function POST() {
  try {
    const user = await getSession();
    if (user) {
      await prisma.audit_logs.create({
        data: {
          action_type: "USER_LOGOUT",
          user_id: user.id,
          user_role: user.role,
          payload_delta: `User ${user.name} logged out`,
        },
      });
    }
  } catch (error) {
    console.error("Logout audit event failed:", error);
  } finally {
    await deleteSession();
  }
  return NextResponse.json({ success: true, message: "Logged out successfully." });
}
