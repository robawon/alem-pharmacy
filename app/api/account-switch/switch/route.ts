import { NextResponse } from "next/server";
import { getSession, switchActiveAccount } from "@/lib/auth";
import { auditAccountSwitchEvent } from "@/lib/account-switch-audit";
import { isSameOriginMutation } from "@/lib/request-security";

const HOME_BY_ROLE: Record<string, string> = {
  admin: "/admin",
  pharmacist: "/pharmacist",
  cashier: "/pos",
  inventory: "/inventory",
  customer: "/portal",
};

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!isSameOriginMutation(request)) {
    await auditAccountSwitchEvent({
      event: "ACCOUNT_SWITCH_FAILED",
      actorId: session.id,
      actorRole: session.role,
      previousStaffId: session.id,
      success: false,
      reason: "cross_origin_request",
    });
    return NextResponse.json({ success: false, message: "Request rejected." }, { status: 403 });
  }

  let targetStaffId = "";
  try {
    const body = await request.json();
    targetStaffId = typeof body.targetStaffId === "string" ? body.targetStaffId : "";
    if (!targetStaffId) {
      return NextResponse.json({ success: false, message: "Target account is required." }, { status: 400 });
    }

    const active = await switchActiveAccount(session, targetStaffId);
    return NextResponse.json({
      success: true,
      user: {
        id: active.id,
        name: active.name,
        email: active.email,
        role: active.role,
        avatarUrl: active.avatarUrl,
        passwordChangeRequired: active.passwordChangeRequired,
        canSwitchAccounts: active.canSwitchAccounts === true,
      },
      destination: HOME_BY_ROLE[active.role] ?? "/",
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "switch_failed";
    await auditAccountSwitchEvent({
      event: "ACCOUNT_SWITCH_FAILED",
      actorId: session.id,
      actorRole: session.role,
      targetStaffId: targetStaffId || null,
      previousStaffId: session.id,
      success: false,
      reason,
    });
    const status =
      reason === "SESSION_INVALID" ? 401 :
      reason === "TARGET_UNAVAILABLE" ? 404 :
      reason === "LINK_INVALIDATED" ? 409 : 403;
    return NextResponse.json(
      {
        success: false,
        message: reason === "LINK_INVALIDATED"
          ? "This account must be linked again with its current password."
          : "You are not authorized to switch to that account.",
      },
      { status },
    );
  }
}