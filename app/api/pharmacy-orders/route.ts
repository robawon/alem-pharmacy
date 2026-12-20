import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist", "cashier"].includes(session.role)) return NextResponse.json({ success: true, data: [] });
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const order = await prisma.pharmacy_orders.findUnique({ where: { id } });
    return NextResponse.json({ success: true, data: order });
  }
  const orders = await prisma.pharmacy_orders.findMany({ orderBy: { created_at: "desc" } });
  return NextResponse.json({ success: true, data: orders });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const b = await request.json();
    const order = await prisma.pharmacy_orders.create({
      data: {
        id: String(b.id),
        patient_name: String(b.patient_name),
        items: b.items ?? [],
        subtotal: Number(b.subtotal ?? 0),
        tax: Number(b.tax ?? 0),
        total: Number(b.total ?? 0),
        status: "pending_cashier",
        created_by: session.id,
        created_at: b.created_at ? new Date(b.created_at) : new Date(),
        pharmacist_viewed: Boolean(b.pharmacist_viewed),
      },
    });
    return NextResponse.json({ success: true, data: order }, { status: 201 });
  } catch (error) {
    console.error("Pharmacy order create error:", error);
    return NextResponse.json({ success: false, message: "Unable to create pharmacy order" }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist", "cashier"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const b = await request.json();
    if (b.claimSaleId !== undefined) {
      if (!["admin", "cashier"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      const orderId = String(b.id);
      const claimId = String(b.claimSaleId);

      // 1. Try claiming an order already in ready_for_checkout (preserves received_by/received_at)
      let claimed = await prisma.pharmacy_orders.updateMany({
        where: { id: orderId, status: "ready_for_checkout", sale_id: null },
        data: { sale_id: claimId },
      });

      // 2. Allow cashier to atomically receive & claim a pending_cashier order in one step
      if (claimed.count === 0) {
        claimed = await prisma.pharmacy_orders.updateMany({
          where: { id: orderId, status: "pending_cashier", sale_id: null },
          data: {
            status: "ready_for_checkout",
            sale_id: claimId,
            received_by: session.id,
            received_at: new Date(),
          },
        });
      }

      if (claimed.count === 1) {
        return NextResponse.json({ success: true, claimed: true });
      }

      const existing = await prisma.pharmacy_orders.findUnique({
        where: { id: orderId },
        select: { status: true, sale_id: true },
      });
      if (!existing) {
        return NextResponse.json({ success: true, claimed: false, message: "Order not found." });
      }
      if (existing.status === "completed") {
        return NextResponse.json({ success: true, claimed: false, message: "This order has already been completed." });
      }
      if (existing.status === "cancelled") {
        return NextResponse.json({ success: true, claimed: false, message: "This order has been cancelled." });
      }
      if (existing.sale_id && existing.sale_id !== claimId) {
        return NextResponse.json({ success: true, claimed: false, message: "This order is already being checked out. Please refresh and try again." });
      }
      return NextResponse.json({ success: true, claimed: false, message: "This order cannot be checked out right now." });
    }
    if (b.releaseSaleId !== undefined) {
      if (!["admin", "cashier"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      const released = await prisma.pharmacy_orders.updateMany({
        where: {
          id: String(b.id),
          status: { in: ["pending_cashier", "ready_for_checkout"] },
          sale_id: String(b.releaseSaleId),
        },
        data: { sale_id: null },
      });
      return NextResponse.json({ success: true, released: released.count === 1 });
    }
    if (b.sale_id !== undefined) {
      if (!["admin", "cashier"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      const updated = await prisma.$transaction(async (tx) => {
        const order = await tx.pharmacy_orders.findUnique({ where: { id: String(b.id) } });
        if (!order) throw new Error("Pharmacy order not found.");
        if (
          !["pending_cashier", "ready_for_checkout", "completed"].includes(order.status) ||
          (order.sale_id !== null && order.sale_id !== String(b.sale_id))
        ) throw new Error("Pharmacy order cannot be completed in its current state.");
        const sale = await tx.completed_sales.findUnique({ where: { id: String(b.sale_id) } });
        if (!sale) throw new Error("A confirmed sale is required to complete the order.");
        return tx.pharmacy_orders.update({
          where: { id: order.id },
          data: {
            status: "completed",
            sale_id: sale.id,
            ...(order.received_by ? {} : { received_by: session.id }),
            ...(order.received_at ? {} : { received_at: new Date() }),
            completed_at: b.completed_at ? new Date(b.completed_at) : new Date(),
          },
        });
      });
      return NextResponse.json({ success: true, data: updated });
    }
    if (
      b.status !== undefined &&
      !["pending_cashier", "ready_for_checkout", "cancelled"].includes(String(b.status))
    ) {
      return NextResponse.json({ success: false, message: "Invalid pharmacy order status" }, { status: 400 });
    }
    const order = await prisma.pharmacy_orders.update({
      where: { id: String(b.id) },
      data: {
        ...(b.status !== undefined ? { status: String(b.status) } : {}),
        ...(b.received_by !== undefined ? { received_by: b.received_by } : {}),
        ...(b.received_at !== undefined ? { received_at: b.received_at ? new Date(b.received_at) : null } : {}),
        ...(b.completed_at !== undefined ? { completed_at: b.completed_at ? new Date(b.completed_at) : null } : {}),
        ...(b.pharmacist_viewed !== undefined ? { pharmacist_viewed: Boolean(b.pharmacist_viewed) } : {}),
      },
    });
    return NextResponse.json({ success: true, data: order });
  } catch (error) {
    console.error("Pharmacy order update error:", error);
    return NextResponse.json({ success: false, message: "Unable to update pharmacy order" }, { status: 400 });
  }
}
