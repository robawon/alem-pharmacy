import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { DRUG_CATEGORIES } from "@/lib/categories";
import { normalizeAndValidateExpiry } from "@/lib/scanner-matching";
import type {
  ScannerCommitRowDetail,
  ScannerCommitSummary,
  ScannerMedicineRow,
} from "@/lib/types";

const ALLOWED_ROLES = new Set(["admin", "inventory"]);
const VALID_CATEGORIES = new Set<string>(DRUG_CATEGORIES.map((c) => c.value));
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeCatalogDbCategory(category: string, isRx: boolean): string {
  const val = category.trim().toLowerCase();
  if (["otc", "prescription", "vitamins", "first_aid"].includes(val)) return val;
  if (val === "vitamins_minerals") return "vitamins";
  if (val === "medical_equipment") return "first_aid";
  if (!isRx || val === "cosmetics") return "otc";
  return "prescription";
}

function toDbExpiryDate(normalizedDate: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
    return new Date(`${normalizedDate}T00:00:00.000Z`);
  }
  const [y, m] = normalizedDate.split("-").map(Number);
  // Last day of that expiry month
  return new Date(Date.UTC(y, m, 0));
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid JSON payload" }, { status: 400 });
  }

  const idempotencyKey = String(body?.idempotencyKey ?? "").trim();
  if (!idempotencyKey || idempotencyKey.length < 8) {
    return NextResponse.json(
      { success: false, message: "Valid idempotencyKey is required" },
      { status: 400 }
    );
  }

  const draftId = body?.draftId ? String(body.draftId) : undefined;
  const rows: ScannerMedicineRow[] = Array.isArray(body?.items) ? body.items : [];
  if (rows.length === 0) {
    return NextResponse.json(
      { success: false, message: "At least one medicine row is required for commit" },
      { status: 400 }
    );
  }

  // Pre-validate every active row before opening the transaction
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    if (row.action === "skip") continue;

    if (!row.drugName?.trim()) {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1}: Medicine name is required.` },
        { status: 400 }
      );
    }
    if (!row.category || !VALID_CATEGORIES.has(row.category)) {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1} (${row.drugName}): Valid category is required.` },
        { status: 400 }
      );
    }
    const qty = Number(row.quantity);
    if (!Number.isSafeInteger(qty) || qty <= 0) {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1} (${row.drugName}): Quantity must be a positive whole number.` },
        { status: 400 }
      );
    }
    const sellPrice = Number(row.sellingPrice);
    if (!Number.isFinite(sellPrice) || sellPrice <= 0) {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1} (${row.drugName}): Selling price (ETB) must be greater than 0.` },
        { status: 400 }
      );
    }
    if (row.purchasePrice !== "" && (!Number.isFinite(Number(row.purchasePrice)) || Number(row.purchasePrice) < 0)) {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1} (${row.drugName}): Purchase price must be 0 or greater.` },
        { status: 400 }
      );
    }
    if (!row.batchNumber?.trim() && row.action !== "add_to_batch" && row.action !== "replace_batch") {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1} (${row.drugName}): Batch number is required.` },
        { status: 400 }
      );
    }
    if (row.expiryDate?.trim()) {
      const exp = normalizeAndValidateExpiry(row.expiryDate);
      if (!exp.valid) {
        return NextResponse.json(
          { success: false, message: `Row ${idx + 1} (${row.drugName}): Invalid expiry date (${row.expiryDate}).` },
          { status: 400 }
        );
      }
      if (exp.isExpired && !body?.allowExpiredConfirmed) {
        return NextResponse.json(
          { success: false, message: `Row ${idx + 1} (${row.drugName}): Expired date (${exp.date}) requires explicit confirmation.` },
          { status: 400 }
        );
      }
    } else if (row.action !== "add_to_batch") {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1} (${row.drugName}): Expiry date is required for new batches.` },
        { status: 400 }
      );
    }

    if (row.action === "replace_batch" && !row.confirmBatchReplace) {
      return NextResponse.json(
        { success: false, message: `Row ${idx + 1} (${row.drugName}): Batch replacement requires explicit confirmation.` },
        { status: 400 }
      );
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 1. Idempotency check
      const existingReceipt = await tx.scanner_commit_receipts.findUnique({
        where: { idempotency_key: idempotencyKey },
      });
      if (existingReceipt) {
        return {
          alreadyCommitted: true,
          summary: existingReceipt.summary as unknown as ScannerCommitSummary,
        };
      }

      let addedCount = 0;
      let updatedCount = 0;
      let replacedCount = 0;
      let skippedCount = 0;
      const details: ScannerCommitRowDetail[] = [];
      const auditDeltas: any[] = [];

      for (const row of rows) {
        if (row.action === "skip") {
          skippedCount++;
          details.push({
            tempId: row.tempId,
            name: row.drugName || row.rawExtractedName || "Skipped item",
            action: "skip",
            status: "skipped",
            reason: "Skipped by staff",
          });
          continue;
        }

        const scannedQty = Number(row.quantity);
        const sellingPrice = Number(row.sellingPrice);
        const purchasePrice =
          row.purchasePrice !== "" && row.purchasePrice !== undefined
            ? Number(row.purchasePrice)
            : null;
        const safetyThreshold =
          row.safetyThreshold !== "" && row.safetyThreshold !== undefined
            ? Math.max(0, Number(row.safetyThreshold))
            : 10;
        const categoryStr = String(row.category);
        const isRx = categoryStr !== "cosmetics" && categoryStr !== "medical_equipment";
        const expCheck = row.expiryDate?.trim() ? normalizeAndValidateExpiry(row.expiryDate) : null;
        const dosageCombined = [row.strength, row.dosageForm].filter(Boolean).join(" ").trim();

        if (row.action === "add_to_batch" || row.action === "replace_batch") {
          // Locate existing inventory batch by selectedBatchId or exact batch_number
          let existingBatch = row.selectedBatchId
            ? await tx.inventory.findUnique({ where: { id: row.selectedBatchId } })
            : null;

          if (!existingBatch && row.batchNumber?.trim()) {
            existingBatch = await tx.inventory.findFirst({
              where: {
                batch_number: { equals: row.batchNumber.trim(), mode: "insensitive" },
              },
            });
          }

          if (!existingBatch) {
            throw new Error(`Target batch for "${row.drugName}" was not found for ${row.action}.`);
          }

          const priceDiffers = Math.abs(Number(existingBatch.unit_price) - sellingPrice) > 0.009;
          if (priceDiffers && !row.confirmPriceChange) {
            throw new Error(
              `Selling price changed for "${row.drugName}" (${Number(existingBatch.unit_price)} -> ${sellingPrice} ETB). Confirmation required.`
            );
          }

          const prevQty = existingBatch.quantity;
          const nextQty = row.action === "add_to_batch" ? prevQty + scannedQty : scannedQty;
          const nextBatchNo = row.batchNumber?.trim() || existingBatch.batch_number;
          const nextExpiry = expCheck?.valid ? toDbExpiryDate(expCheck.date) : existingBatch.expiry_date;

          await tx.inventory.update({
            where: { id: existingBatch.id },
            data: {
              drug_name: row.drugName.trim(),
              batch_number: nextBatchNo,
              expiry_date: nextExpiry,
              unit_price: priceDiffers ? sellingPrice : existingBatch.unit_price,
              purchase_price: purchasePrice ?? existingBatch.purchase_price,
              quantity: nextQty,
              category: categoryStr,
              generic_name: row.genericName?.trim() || existingBatch.generic_name,
              brand_name: row.brandName?.trim() || existingBatch.brand_name,
              strength: row.strength?.trim() || existingBatch.strength,
              dosage_form: row.dosageForm?.trim() || existingBatch.dosage_form,
              active_ingredient: row.activeIngredient?.trim() || existingBatch.active_ingredient,
              manufacturer: row.manufacturer?.trim() || existingBatch.manufacturer,
              barcode: row.barcode?.trim() || existingBatch.barcode,
            },
          });

          // Sync matching catalog item additively (or by delta on replace)
          const catalogTarget = row.selectedCatalogId
            ? await tx.catalog_items.findUnique({ where: { id: row.selectedCatalogId } })
            : await tx.catalog_items.findFirst({
                where: { drug_name: { equals: existingBatch.drug_name, mode: "insensitive" } },
              });

          const qtyDelta = row.action === "add_to_batch" ? scannedQty : scannedQty - prevQty;
          let catalogIdUsed = catalogTarget?.id;

          if (catalogTarget) {
            const newCatQty = Math.max(0, catalogTarget.quantity + qtyDelta);
            await tx.catalog_items.update({
              where: { id: catalogTarget.id },
              data: {
                drug_name: row.drugName.trim(),
                generic_name: row.genericName?.trim() || catalogTarget.generic_name,
                dosage: dosageCombined || catalogTarget.dosage,
                unit_price: priceDiffers ? sellingPrice : catalogTarget.unit_price,
                purchase_price: purchasePrice ?? catalogTarget.purchase_price,
                brand_name: row.brandName?.trim() || catalogTarget.brand_name,
                active_ingredient: row.activeIngredient?.trim() || catalogTarget.active_ingredient,
                manufacturer: row.manufacturer?.trim() || catalogTarget.manufacturer,
                barcode: row.barcode?.trim() || catalogTarget.barcode,
                quantity: newCatQty,
                in_stock: newCatQty > 0,
              },
            });
          } else {
            catalogIdUsed = `cat_${randomUUID()}`;
            await tx.catalog_items.create({
              data: {
                id: catalogIdUsed,
                drug_name: row.drugName.trim(),
                generic_name: row.genericName?.trim() || row.drugName.trim(),
                dosage: dosageCombined,
                category: normalizeCatalogDbCategory(categoryStr, isRx),
                is_rx: isRx,
                unit_price: sellingPrice,
                purchase_price: purchasePrice,
                brand_name: row.brandName?.trim() || null,
                active_ingredient: row.activeIngredient?.trim() || null,
                manufacturer: row.manufacturer?.trim() || null,
                barcode: row.barcode?.trim() || null,
                quantity: nextQty,
                in_stock: nextQty > 0,
              },
            });
          }

          if (row.action === "replace_batch") replacedCount++;
          else updatedCount++;

          details.push({
            tempId: row.tempId,
            name: row.drugName,
            action: row.action,
            status: "success",
            batchId: existingBatch.id,
            catalogId: catalogIdUsed,
            previousQty: prevQty,
            newQty: nextQty,
          });
          auditDeltas.push({
            action: row.action,
            batchId: existingBatch.id,
            drugName: row.drugName,
            before: {
              batchNumber: existingBatch.batch_number,
              quantity: prevQty,
              unitPrice: Number(existingBatch.unit_price),
            },
            after: {
              batchNumber: nextBatchNo,
              quantity: nextQty,
              unitPrice: priceDiffers ? sellingPrice : Number(existingBatch.unit_price),
              purchasePrice,
            },
          });
        } else {
          // create_new OR new_batch
          if (!expCheck || !expCheck.valid) {
            throw new Error(`Valid expiry date is required for new batch "${row.drugName}".`);
          }
          const newBatchId = `batch_${randomUUID()}`;
          await tx.inventory.create({
            data: {
              id: newBatchId,
              drug_name: row.drugName.trim(),
              batch_number: row.batchNumber.trim(),
              expiry_date: toDbExpiryDate(expCheck.date),
              safety_threshold: safetyThreshold,
              unit_price: sellingPrice,
              purchase_price: purchasePrice,
              quantity: scannedQty,
              quarantined: false,
              category: categoryStr,
              generic_name: row.genericName?.trim() || null,
              brand_name: row.brandName?.trim() || null,
              strength: row.strength?.trim() || null,
              dosage_form: row.dosageForm?.trim() || null,
              active_ingredient: row.activeIngredient?.trim() || null,
              manufacturer: row.manufacturer?.trim() || null,
              barcode: row.barcode?.trim() || null,
            },
          });

          // Upsert/update catalog item if action is new_batch or drug already exists in catalog
          const existingCat = row.selectedCatalogId
            ? await tx.catalog_items.findUnique({ where: { id: row.selectedCatalogId } })
            : await tx.catalog_items.findFirst({
                where: { drug_name: { equals: row.drugName.trim(), mode: "insensitive" } },
              });

          let catalogIdUsed: string;
          if (existingCat) {
            catalogIdUsed = existingCat.id;
            const nextCatQty = existingCat.quantity + scannedQty;
            const priceDiffers = Math.abs(Number(existingCat.unit_price) - sellingPrice) > 0.009;
            await tx.catalog_items.update({
              where: { id: existingCat.id },
              data: {
                generic_name: row.genericName?.trim() || existingCat.generic_name,
                dosage: dosageCombined || existingCat.dosage,
                unit_price: priceDiffers && row.confirmPriceChange ? sellingPrice : existingCat.unit_price,
                purchase_price: purchasePrice ?? existingCat.purchase_price,
                brand_name: row.brandName?.trim() || existingCat.brand_name,
                active_ingredient: row.activeIngredient?.trim() || existingCat.active_ingredient,
                manufacturer: row.manufacturer?.trim() || existingCat.manufacturer,
                barcode: row.barcode?.trim() || existingCat.barcode,
                quantity: nextCatQty,
                in_stock: nextCatQty > 0,
              },
            });
          } else {
            catalogIdUsed = `cat_${randomUUID()}`;
            await tx.catalog_items.create({
              data: {
                id: catalogIdUsed,
                drug_name: row.drugName.trim(),
                generic_name: row.genericName?.trim() || row.drugName.trim(),
                dosage: dosageCombined,
                category: normalizeCatalogDbCategory(categoryStr, isRx),
                is_rx: isRx,
                unit_price: sellingPrice,
                purchase_price: purchasePrice,
                brand_name: row.brandName?.trim() || null,
                active_ingredient: row.activeIngredient?.trim() || null,
                manufacturer: row.manufacturer?.trim() || null,
                barcode: row.barcode?.trim() || null,
                quantity: scannedQty,
                in_stock: scannedQty > 0,
              },
            });
          }

          addedCount++;
          details.push({
            tempId: row.tempId,
            name: row.drugName,
            action: row.action,
            status: "success",
            batchId: newBatchId,
            catalogId: catalogIdUsed,
            previousQty: 0,
            newQty: scannedQty,
          });
          auditDeltas.push({
            action: row.action,
            batchId: newBatchId,
            catalogId: catalogIdUsed,
            drugName: row.drugName,
            after: {
              batchNumber: row.batchNumber.trim(),
              quantity: scannedQty,
              unitPrice: sellingPrice,
              purchasePrice,
              expiryDate: expCheck.date,
            },
          });
        }
      }

      const committedAt = new Date().toISOString();
      const summary: ScannerCommitSummary = {
        idempotencyKey,
        draftId,
        addedCount,
        updatedCount,
        replacedCount,
        skippedCount,
        failedCount: 0,
        committedAt,
        committedByName: session.name,
        committedByRole: session.role,
        details,
      };

      if (draftId) {
        const existingDraft = await tx.scanner_import_drafts.findUnique({ where: { id: draftId } });
        if (existingDraft) {
          await tx.scanner_import_drafts.update({
            where: { id: draftId },
            data: {
              status: "approved",
              approved_by: session.id,
              approved_at: new Date(),
              updated_at: new Date(),
              items: rows as any,
              missing_count: 0,
            },
          });
        }
      }

      await tx.scanner_commit_receipts.create({
        data: {
          idempotency_key: idempotencyKey,
          draft_id: draftId ?? null,
          committed_by: session.id,
          summary: summary as any,
        },
      });

      await tx.audit_logs.create({
        data: {
          action_type: "SCANNER_IMPORT_COMMITTED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: JSON.stringify({
            idempotencyKey,
            draftId,
            addedCount,
            updatedCount,
            replacedCount,
            skippedCount,
            changes: auditDeltas,
          }),
          performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
          table_name: "inventory",
        },
      });

      return { alreadyCommitted: false, summary };
    });

    return NextResponse.json({
      success: true,
      alreadyCommitted: result.alreadyCommitted,
      data: result.summary,
    });
  } catch (error: any) {
    console.error("[scanner/commit POST] Transaction rolled back:", error);
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Failed to commit scanner import",
      },
      { status: 400 }
    );
  }
}
