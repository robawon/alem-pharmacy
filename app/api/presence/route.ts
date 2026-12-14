import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role === "customer") return NextResponse.json({ success: true, data: [] });
  const onlineSince = new Date(Date.now() - 60000);
  const users = await prisma.user_presence.findMany({
    where: { last_seen_at: { gte: onlineSince }, staff_profiles: { status: "active", is_active: true } },
    select: { staff_id: true },
  });
  return NextResponse.json({ success: true, data: users.map(({ staff_id }) => ({ id: staff_id })) });
}

export async function POST() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "customer") {
    await prisma.user_presence.upsert({
      where: { staff_id: session.id },
      create: { staff_id: session.id, last_seen_at: new Date() },
      update: { last_seen_at: new Date() },
    });
  }
  return NextResponse.json({ success: true });
}

export async function DELETE() {
  const session = await getSession();
  if (session) {
    await prisma.user_presence.deleteMany({ where: { staff_id: session.id } });
  }
  return NextResponse.json({ success: true });
}
