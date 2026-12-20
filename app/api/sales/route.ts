import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist", "cashier"].includes(session.role)) return NextResponse.json({ success: true, data: [] });
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const sale = await prisma.completed_sales.findUnique({ where: { id } });
    return NextResponse.json({ success: true, data: sale });
  }
  const sales = await prisma.completed_sales.findMany({ orderBy: { timestamp: "desc" } });
  return NextResponse.json({ success: true, data: sales });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist", "cashier"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const b = await request.json();
    const existing = await prisma.completed_sales.findUnique({ where: { id: String(b.id) } });
    if (existing) return NextResponse.json({ success: true, data: existing });

    const linkedOrder = await prisma.pharmacy_orders.findFirst({
      where: { sale_id: String(b.id) },
      select: { created_by: true },
    });
    const candidateSalespersonId = linkedOrder?.created_by ?? session.id;
    let validSalespersonId: string | null = null;
    if (candidateSalespersonId) {
      const sp = await prisma.staff_profiles.findUnique({
        where: { id: candidateSalespersonId },
        select: { id: true },
      });
      validSalespersonId = sp?.id ?? null;
    }
    if (!validSalespersonId && session.id && session.id !== candidateSalespersonId) {
      const spFallback = await prisma.staff_profiles.findUnique({
        where: { id: session.id },
        select: { id: true },
      });
      validSalespersonId = spFallback?.id ?? null;
    }
    const sale = await prisma.completed_sales.create({
      data: {
        id: String(b.id),
        items: b.items ?? [],
        subtotal: Number(b.subtotal ?? 0),
        discount: b.discount ?? null,
        discount_amount: Number(b.discount_amount ?? 0),
        tax: Number(b.tax ?? 0),
        total: Number(b.total ?? 0),
        payment_method: String(b.payment_method ?? "cash"),
        amount_tendered: Number(b.amount_tendered ?? 0),
        change_due: Number(b.change_due ?? 0),
        timestamp: b.timestamp ? new Date(b.timestamp) : new Date(),
        salesperson_id: validSalespersonId,
        cashier_id: session.role === "cashier" ? session.id : null,
      },
    });
    return NextResponse.json({ success: true, data: sale }, { status: 201 });
  } catch (error) {
    console.error("Sale create error:", error);
    return NextResponse.json({ success: false, message: "Unable to record sale" }, { status: 400 });
  }
}
