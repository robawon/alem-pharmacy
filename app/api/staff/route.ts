import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { invalidateAccountSwitchAuthorizations } from "@/lib/account-switch-invalidation";

export async function GET() {
  try {
    const user = await getSession();
    if (!user) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
    if (user.role !== "admin") return NextResponse.json({ success: true, data: [] });

    const staff = await prisma.$queryRaw<any[]>`
      SELECT id, name, email, role, status, joined_at, is_verified, is_active, avatar_url
      FROM public.staff_profiles
      ORDER BY joined_at ASC
    `;
    return NextResponse.json({ success: true, data: staff });
  } catch (error) {
    console.error("Staff API error:", error);
    return NextResponse.json({ success: false, message: "Unable to load staff" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const body = await request.json();
    const staff = await prisma.staff_profiles.create({
      data: {
        id: String(body.id),
        name: String(body.name ?? "").trim(),
        email: String(body.email ?? "").trim().toLowerCase(),
        role: String(body.role),
        status: String(body.status ?? "active"),
        joined_at: body.joined_at ? new Date(body.joined_at) : new Date(),
        is_verified: true,
        is_active: String(body.status ?? "active") === "active",
      },
    });
    return NextResponse.json({ success: true, data: staff }, { status: 201 });
  } catch (error) {
    console.error("Staff create error:", error);
    return NextResponse.json({ success: false, message: "Unable to create staff" }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  try {
    const body = await request.json();
    const id = String(body.id ?? "");
    if (!id) return NextResponse.json({ success: false, message: "Staff ID is required" }, { status: 400 });
    if (session.role !== "admin" && id !== session.id) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
    if (session.role !== "admin" && (body.role !== undefined || body.status !== undefined || body.is_verified !== undefined)) {
      return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
    }
    const data: Record<string, unknown> = {};
    if (body.role !== undefined) data.role = String(body.role);
    if (body.status !== undefined) {
      data.status = String(body.status);
      data.is_active = String(body.status) === "active";
    }
    if (body.name !== undefined) data.name = String(body.name).trim();
    if (body.avatar_url !== undefined) data.avatar_url = body.avatar_url === null ? null : String(body.avatar_url);
    if (body.is_verified !== undefined) data.is_verified = Boolean(body.is_verified);
    if (Object.keys(data).length === 0) return NextResponse.json({ success: false, message: "No fields supplied" }, { status: 400 });
    const staff = await prisma.$transaction(async (tx) => {
      const updated = await tx.staff_profiles.update({ where: { id }, data });
      const invalidating =
        (updated.status !== "active" || !updated.is_active || !updated.is_verified || updated.role === "customer");
      if (invalidating) {
        await invalidateAccountSwitchAuthorizations(
          tx,
          id,
          session.id,
          session.role,
          "account_status_or_role_changed",
          true,
        );
      }
      return updated;
    });
    return NextResponse.json({ success: true, data: staff });
  } catch (error) {
    console.error("Staff update error:", error);
    return NextResponse.json({ success: false, message: "Unable to update staff" }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const id = new URL(request.url).searchParams.get("id");
    if (!id) return NextResponse.json({ success: false, message: "Staff ID is required" }, { status: 400 });
    await prisma.$transaction(async (tx) => {
      await invalidateAccountSwitchAuthorizations(
        tx,
        id,
        session.id,
        session.role,
        "account_deleted",
        true,
      );
      await tx.staff_profiles.delete({ where: { id } });
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Staff delete error:", error);
    return NextResponse.json({ success: false, message: "Unable to delete staff" }, { status: 400 });
  }
}
