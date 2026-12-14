import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist", "cashier", "customer"].includes(session.role)) {
    return NextResponse.json({ success: true, data: [] });
  }
  const where = session.role === "customer" ? { user_id: session.id } : {};
  const orders = await prisma.customer_orders.findMany({ where, orderBy: { created_at: "desc" } });
  return NextResponse.json({ success: true, data: orders });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist", "cashier", "customer"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const b = await request.json();
    const order = await prisma.customer_orders.create({
      data: {
        id: String(b.id),
        patient_name: String(b.patient_name),
        items: b.items ?? [],
        is_rx: Boolean(b.is_rx),
        status: session.role === "customer" ? "placed" : String(b.status ?? "placed"),
        created_at: b.created_at ? new Date(b.created_at) : new Date(),
        updated_at: b.updated_at ? new Date(b.updated_at) : new Date(),
        pickup_ready: Boolean(b.pickup_ready),
        contact_full_name: b.contact_full_name ?? null,
        contact_phone: b.contact_phone ?? null,
        contact_email: b.contact_email ?? null,
        contact_address: b.contact_address ?? null,
        contact_notes: b.contact_notes ?? null,
        prescription_file_name: b.prescription_file_name ?? null,
        prescription_notes: b.prescription_notes ?? null,
        user_id: session.role === "customer" ? session.id : null,
      },
    });
    return NextResponse.json({ success: true, data: order }, { status: 201 });
  } catch (error) {
    console.error("Customer order create error:", error);
    return NextResponse.json({ success: false, message: "Unable to create customer order" }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  try {
    const b = await request.json();
    if (b.pharmacist_viewed !== undefined) {
      if (!["admin", "pharmacist"].includes(session.role)) {
        return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      }
      const updated = await prisma.customer_orders.updateMany({
        where: { id: String(b.id), ...(session.role === "customer" ? { user_id: session.id } : {}) },
        data: { pharmacist_viewed: Boolean(b.pharmacist_viewed) },
      });
      if (updated.count !== 1) return NextResponse.json({ success: false, message: "Order not found" }, { status: 404 });
      return NextResponse.json({ success: true });
    }
    if (!["admin", "pharmacist", "cashier"].includes(session.role)) {
      return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
    }
    const order = await prisma.customer_orders.update({
      where: { id: String(b.id) },
      data: {
        ...(b.status !== undefined ? { status: String(b.status) } : {}),
        ...(b.updated_at !== undefined ? { updated_at: new Date(b.updated_at) } : {}),
      },
    });
    return NextResponse.json({ success: true, data: order });
  } catch (error) {
    console.error("Customer order update error:", error);
    return NextResponse.json({ success: false, message: "Unable to update customer order" }, { status: 400 });
  }
}
