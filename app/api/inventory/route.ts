import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export async function GET() {
  try {
    const user = await getSession();

    if (!user) {
      return NextResponse.json(
        { success: false, message: "Unauthorized" },
        { status: 401 }
      );
    }

    const inventory = await prisma.$queryRaw<any[]>`
      SELECT
        id,
        drug_name,
        batch_number,
        expiry_date,
        safety_threshold,
        unit_price,
        purchase_price,
        category,
        generic_name,
        brand_name,
        strength,
        dosage_form,
        active_ingredient,
        manufacturer,
        barcode,
        quantity,
        quarantined
      FROM public.inventory
      ORDER BY created_at ASC
    `;

    return NextResponse.json({
      success: true,
      data: inventory,
    });
  } catch (error) {
    console.error("Inventory API error:", error);

    return NextResponse.json(
      { success: false, message: "Unable to load inventory" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "inventory"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const body = await request.json();
    const batch = await prisma.inventory.create({
      data: {
        id: String(body.id),
        drug_name: String(body.drug_name),
        batch_number: String(body.batch_number),
        expiry_date: new Date(body.expiry_date),
        safety_threshold: Number(body.safety_threshold ?? 50),
        unit_price: Number(body.unit_price),
        purchase_price: body.purchase_price !== undefined && body.purchase_price !== null ? Number(body.purchase_price) : null,
        category: body.category ? String(body.category) : null,
        generic_name: body.generic_name ? String(body.generic_name) : null,
        brand_name: body.brand_name ? String(body.brand_name) : null,
        strength: body.strength ? String(body.strength) : null,
        dosage_form: body.dosage_form ? String(body.dosage_form) : null,
        active_ingredient: body.active_ingredient ? String(body.active_ingredient) : null,
        manufacturer: body.manufacturer ? String(body.manufacturer) : null,
        barcode: body.barcode ? String(body.barcode) : null,
        quantity: Number(body.quantity),
        quarantined: Boolean(body.quarantined),
      },
    });
    return NextResponse.json({ success: true, data: batch }, { status: 201 });
  } catch (error) {
    console.error("Inventory create error:", error);
    return NextResponse.json({ success: false, message: "Unable to create inventory batch" }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "inventory", "cashier", "pharmacist"].includes(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }
  try {
    const body = await request.json();
    const id = String(body.id ?? "");
    if (!id) return NextResponse.json({ success: false, message: "Batch ID is required" }, { status: 400 });

    if (body.delta !== undefined) {
      if (!["admin", "inventory", "cashier", "pharmacist"].includes(session.role)) {
        return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
      }
      const delta = Number(body.delta);
      if (!Number.isSafeInteger(delta) || delta === 0) {
        return NextResponse.json({ success: false, message: "Stock adjustment must be a non-zero whole number" }, { status: 400 });
      }
      if (delta < 0) {
        const updated = await prisma.inventory.updateMany({
          where: { id, quantity: { gte: Math.abs(delta) } },
          data: { quantity: { decrement: Math.abs(delta) } },
        });
        if (updated.count !== 1) return NextResponse.json({ success: false, message: "Insufficient stock" }, { status: 409 });
      } else {
        await prisma.inventory.update({ where: { id }, data: { quantity: { increment: delta } } });
      }
      return NextResponse.json({ success: true, data: await prisma.inventory.findUnique({ where: { id } }) });
    }

    if (!["admin", "inventory"].includes(session.role)) {
      return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
    }

    const data: Record<string, unknown> = {};
    if (body.quantity !== undefined) data.quantity = Number(body.quantity);
    if (body.quarantined !== undefined) data.quarantined = Boolean(body.quarantined);
    if (body.drug_name !== undefined) data.drug_name = String(body.drug_name);
    if (body.batch_number !== undefined) data.batch_number = String(body.batch_number);
    if (body.expiry_date !== undefined) data.expiry_date = new Date(body.expiry_date);
    if (body.safety_threshold !== undefined) data.safety_threshold = Number(body.safety_threshold);
    if (body.unit_price !== undefined) data.unit_price = Number(body.unit_price);
    if (body.purchase_price !== undefined) data.purchase_price = body.purchase_price === null ? null : Number(body.purchase_price);
    if (body.category !== undefined) data.category = body.category ? String(body.category) : null;
    if (body.generic_name !== undefined) data.generic_name = body.generic_name ? String(body.generic_name) : null;
    if (body.brand_name !== undefined) data.brand_name = body.brand_name ? String(body.brand_name) : null;
    if (body.strength !== undefined) data.strength = body.strength ? String(body.strength) : null;
    if (body.dosage_form !== undefined) data.dosage_form = body.dosage_form ? String(body.dosage_form) : null;
    if (body.active_ingredient !== undefined) data.active_ingredient = body.active_ingredient ? String(body.active_ingredient) : null;
    if (body.manufacturer !== undefined) data.manufacturer = body.manufacturer ? String(body.manufacturer) : null;
    if (body.barcode !== undefined) data.barcode = body.barcode ? String(body.barcode) : null;
    const batch = await prisma.inventory.update({ where: { id }, data });
    return NextResponse.json({ success: true, data: batch });
  } catch (error) {
    console.error("Inventory update error:", error);
    return NextResponse.json({ success: false, message: "Unable to update inventory batch" }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "inventory"].includes(session.role)) return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  try {
    const id = new URL(request.url).searchParams.get("id");
    if (!id) return NextResponse.json({ success: false, message: "Batch ID is required" }, { status: 400 });
    await prisma.inventory.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Inventory delete error:", error);
    return NextResponse.json({ success: false, message: "Unable to delete inventory batch" }, { status: 400 });
  }
}