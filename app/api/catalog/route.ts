import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  const items = await prisma.catalog_items.findMany({ orderBy: { drug_name: "asc" } });
  return NextResponse.json({ success: true, data: items });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || !["admin", "inventory", "pharmacist"].includes(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }
  try {
    const b = await request.json();
    const item = await prisma.catalog_items.create({
      data: {
        id: String(b.id),
        drug_name: String(b.drug_name),
        generic_name: String(b.generic_name ?? b.drug_name),
        dosage: String(b.dosage ?? ""),
        category: String(b.category),
        is_rx: Boolean(b.is_rx),
        unit_price: Number(b.unit_price),
        quantity: Number(b.quantity ?? 0),
        in_stock: Boolean(b.in_stock),
        image_url: b.image_url ?? null,
      },
    });
    return NextResponse.json({ success: true, data: item }, { status: 201 });
  } catch (error) {
    console.error("Catalog create error:", error);
    return NextResponse.json({ success: false, message: "Unable to create catalog item" }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  try {
    const b = await request.json();
    const id = String(b.id ?? "");
    if (!id) return NextResponse.json({ success: false, message: "Catalog ID is required" }, { status: 400 });

    if (b.delta !== undefined) {
      if (!["admin", "pharmacist", "cashier", "inventory"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      const delta = Number(b.delta);
      if (!Number.isSafeInteger(delta) || delta === 0) {
        return NextResponse.json({ success: false, message: "Stock adjustment must be a non-zero whole number" }, { status: 400 });
      }
      if (delta < 0) {
        const updated = await prisma.catalog_items.updateMany({
          where: { id, quantity: { gte: Math.abs(delta) } },
          data: { quantity: { decrement: Math.abs(delta) } },
        });
        if (updated.count !== 1) return NextResponse.json({ success: false, message: "Insufficient catalog stock" }, { status: 409 });
        const item = await prisma.catalog_items.findUnique({ where: { id } });
        if (item) await prisma.catalog_items.update({ where: { id }, data: { in_stock: item.quantity > 0 } });
        return NextResponse.json({ success: true, data: await prisma.catalog_items.findUnique({ where: { id } }) });
      }
      if (!["admin", "inventory"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      const item = await prisma.catalog_items.update({ where: { id }, data: { quantity: { increment: delta } } });
      await prisma.catalog_items.update({ where: { id }, data: { in_stock: item.quantity > 0 } });
      return NextResponse.json({ success: true, data: await prisma.catalog_items.findUnique({ where: { id } }) });
    }

    if (!["admin", "inventory", "pharmacist"].includes(session.role)) {
      return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
    }

    const data: Record<string, unknown> = {};
    if (b.category !== undefined) data.category = String(b.category);
    if (b.unit_price !== undefined) data.unit_price = Number(b.unit_price);
    if (b.quantity !== undefined) data.quantity = Number(b.quantity);
    if (b.in_stock !== undefined) data.in_stock = Boolean(b.in_stock);
    if (b.drug_name !== undefined) data.drug_name = String(b.drug_name);
    if (b.generic_name !== undefined) data.generic_name = String(b.generic_name);
    if (b.dosage !== undefined) data.dosage = String(b.dosage);
    if (b.is_rx !== undefined) data.is_rx = Boolean(b.is_rx);
    const item = await prisma.catalog_items.update({ where: { id }, data });
    return NextResponse.json({ success: true, data: item });
  } catch (error) {
    console.error("Catalog update error:", error);
    return NextResponse.json({ success: false, message: "Unable to update catalog item" }, { status: 400 });
  }
}
