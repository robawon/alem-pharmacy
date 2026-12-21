import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { analyzeMedicinePageWithGemini, isGeminiConfigured } from "@/lib/gemini-scanner";
import {
  evaluateScannerRow,
  getCategoryLabel,
  resolveUnitPurchasePrice,
  suggestCategoryForMedicine,
} from "@/lib/scanner-matching";
import { DRUG_CATEGORIES } from "@/lib/categories";
import type {
  CatalogItem,
  DrugCategory,
  ScannerDocumentType,
  ScannerMedicineRow,
  StockBatch,
} from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_PAGES = 12;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_CATEGORIES = new Set<string>(DRUG_CATEGORIES.map((c) => c.value));

function safeExpiryDateString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const y = value.getUTCFullYear();
    if (y < 1 || y > 9999) return "";
    const m = String(value.getUTCMonth() + 1).padStart(2, "0");
    const d = String(value.getUTCDate()).padStart(2, "0");
    return `${String(y).padStart(4, "0")}-${m}-${d}`;
  }
  const str = String(value).trim();
  if (!str) return "";
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? match[0] : "";
}

function mapDbInventory(r: any): StockBatch {
  return {
    id: r.id,
    drugName: r.drug_name,
    category: (r.category ?? undefined) as DrugCategory | undefined,
    batchNumber: r.batch_number,
    expiryDate: safeExpiryDateString(r.expiry_date),
    safetyThreshold: r.safety_threshold,
    unitPrice: Number(r.unit_price),
    purchasePrice: r.purchase_price !== null && r.purchase_price !== undefined ? Number(r.purchase_price) : undefined,
    genericName: r.generic_name ?? undefined,
    brandName: r.brand_name ?? undefined,
    strength: r.strength ?? undefined,
    dosageForm: r.dosage_form ?? undefined,
    activeIngredient: r.active_ingredient ?? undefined,
    manufacturer: r.manufacturer ?? undefined,
    barcode: r.barcode ?? undefined,
    quantity: r.quantity,
    quarantined: r.quarantined,
  };
}

function mapDbCatalog(r: any): CatalogItem {
  return {
    id: r.id,
    drugName: r.drug_name,
    genericName: r.generic_name,
    dosage: r.dosage,
    category: r.category as DrugCategory,
    isRx: r.is_rx,
    unitPrice: Number(r.unit_price),
    purchasePrice: r.purchase_price !== null && r.purchase_price !== undefined ? Number(r.purchase_price) : undefined,
    brandName: r.brand_name ?? undefined,
    activeIngredient: r.active_ingredient ?? undefined,
    manufacturer: r.manufacturer ?? undefined,
    barcode: r.barcode ?? undefined,
    quantity: r.quantity,
    inStock: r.in_stock,
    imageUrl: r.image_url ?? undefined,
  };
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }
  if (!["admin", "inventory"].includes(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid JSON payload" }, { status: 400 });
  }

  const pages = Array.isArray(body?.pages) ? body.pages : [];
  if (pages.length === 0) {
    return NextResponse.json({ success: false, message: "At least one document page is required" }, { status: 400 });
  }
  if (pages.length > MAX_PAGES) {
    return NextResponse.json(
      { success: false, message: `Maximum ${MAX_PAGES} pages per scan batch` },
      { status: 400 }
    );
  }

  if (!isGeminiConfigured()) {
    return NextResponse.json({
      success: true,
      engine: "local_fallback_required",
      fallbackRecommended: true,
      message:
        "GEMINI_API_KEY is not set in this server's runtime environment variables (add it in Settings > Secrets for AI Studio, or in your AletCloud/server Environment Variables). Switching to Local Browser OCR (pdfjs-dist + tesseract.js).",
    });
  }

  try {
    const [rawInv, rawCat] = await Promise.all([
      prisma.$queryRaw<any[]>`
        SELECT
          id,
          drug_name,
          batch_number,
          expiry_date::text AS expiry_date,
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
      `,
      prisma.catalog_items.findMany({ orderBy: { drug_name: "asc" } }),
    ]);

    const inventory = rawInv.map(mapDbInventory);
    const catalog = rawCat.map(mapDbCatalog);

    const validPages = pages
      .map((page: any, idx: number) => ({ page, idx }))
      .filter(({ page }: { page: any }) => Boolean(page?.imageDataUrl && typeof page.imageDataUrl === "string"));

    const pageResults: Array<{ idx: number; page: any; result: Awaited<ReturnType<typeof analyzeMedicinePageWithGemini>> }> = [];
    const CONCURRENCY = 3;
    for (let start = 0; start < validPages.length; start += CONCURRENCY) {
      const batch = validPages.slice(start, start + CONCURRENCY);
      const settled = await Promise.all(
        batch.map(async ({ page, idx }: { page: any; idx: number }) => {
          const result = await analyzeMedicinePageWithGemini({
            imageDataUrl: page.imageDataUrl,
            fileName: String(page.fileName || `page-${idx + 1}`),
            pageNumber: Number(page.pageNumber || idx + 1),
            embeddedText: typeof page.embeddedText === "string" ? page.embeddedText : undefined,
          });
          return { idx, page, result };
        })
      );
      pageResults.push(...settled);
    }
    pageResults.sort((a, b) => a.idx - b.idx);

    const allRows: ScannerMedicineRow[] = [];
    const pageDocTypes: ScannerDocumentType[] = [];
    const notes: string[] = [];

    for (const { idx, page, result } of pageResults) {
      pageDocTypes.push(result.documentType);
      if (result.rawSummaryText) {
        notes.push(`Page ${idx + 1}: ${result.rawSummaryText}`);
      }

      result.rows.forEach((rawRow, rIdx) => {
        const rawName = (rawRow.rawExtractedName || rawRow.brandName || rawRow.genericName || "").trim();
        const strength = (rawRow.strength || "").trim();
        const dosageForm = (rawRow.dosageForm || "").trim();
        const purchasePrice =
          rawRow.purchasePrice !== null && rawRow.purchasePrice !== undefined && !Number.isNaN(Number(rawRow.purchasePrice))
            ? Number(rawRow.purchasePrice)
            : "";
        const sellingPrice =
          rawRow.sellingPrice !== null && rawRow.sellingPrice !== undefined && !Number.isNaN(Number(rawRow.sellingPrice))
            ? Number(rawRow.sellingPrice)
            : "";
        const totalLinePrice =
          rawRow.totalLinePrice !== null && rawRow.totalLinePrice !== undefined && !Number.isNaN(Number(rawRow.totalLinePrice))
            ? Number(rawRow.totalLinePrice)
            : "";
        const quantity =
          rawRow.quantity !== null && rawRow.quantity !== undefined && Number.isInteger(Number(rawRow.quantity))
            ? Number(rawRow.quantity)
            : "";

        const resolvedBuy = resolveUnitPurchasePrice(purchasePrice, totalLinePrice, quantity);

        const aiSuggestedCat =
          rawRow.suggestedCategory && VALID_CATEGORIES.has(rawRow.suggestedCategory)
            ? (rawRow.suggestedCategory as DrugCategory)
            : "";

        const catResult = suggestCategoryForMedicine(
          {
            drugName: rawName,
            brandName: rawRow.brandName,
            genericName: rawRow.genericName,
            activeIngredient: rawRow.activeIngredient,
            dosageForm,
            currentCategory: aiSuggestedCat,
          },
          inventory,
          catalog
        );

        const row: ScannerMedicineRow = {
          tempId: `gem-${Date.now()}-${idx}-${rIdx}`,
          sourcePageIndex: idx,
          sourceLabel: `${String(page.fileName || "Document")} (p.${Number(page.pageNumber || idx + 1)})`,
          rawExtractedName: rawName,
          drugName: rawName,
          brandName: (rawRow.brandName || "").trim(),
          genericName: (rawRow.genericName || "").trim(),
          strength,
          dosageForm,
          activeIngredient: (rawRow.activeIngredient || "").trim(),
          manufacturer: (rawRow.manufacturer || "").trim(),
          barcode: (rawRow.barcode || "").trim(),
          category: catResult.category,
          categoryLabel: getCategoryLabel(catResult.category),
          suggestedCategory: catResult.category || undefined,
          categorySuggestionReason: rawRow.categoryReason || catResult.reason,
          purchasePrice: resolvedBuy.purchasePrice,
          sellingPrice,
          totalLinePrice,
          unitPriceCalculated: resolvedBuy.calculated,
          quantity,
          batchNumber: (rawRow.batchNumber || "").trim(),
          expiryDate: (rawRow.expiryDate || "").trim(),
          safetyThreshold: 10,
          overallConfidence: rawRow.overallConfidence || "medium",
          fieldConfidence: rawRow.fieldConfidence || {
            name: "medium",
            category: catResult.confidence,
            quantity: quantity !== "" ? "high" : "low",
            price: sellingPrice !== "" || resolvedBuy.purchasePrice !== "" ? "medium" : "low",
            batchNumber: rawRow.batchNumber ? "medium" : "low",
            expiryDate: rawRow.expiryDate ? "medium" : "low",
          },
          missingFields: [],
          warnings: [],
          needsReview: false,
          reviewReasons: [],
          action: "create_new",
          candidateMatches: [],
          notes: rawRow.notes,
        };

        allRows.push(evaluateScannerRow(row, inventory, catalog));
      });
    }

    const uniqueTypes = Array.from(new Set(pageDocTypes.filter((t) => t !== "unknown")));
    const documentType: ScannerDocumentType =
      uniqueTypes.length === 0
        ? "unknown"
        : uniqueTypes.length === 1
        ? uniqueTypes[0]
        : "mixed";

    await prisma.audit_logs.create({
      data: {
        action_type: "SCANNER_DOCUMENT_ANALYZED",
        user_id: session.id,
        user_role: session.role,
        payload_delta: JSON.stringify({
          engine: "gemini_hybrid",
          pageCount: pages.length,
          documentType,
          extractedRows: allRows.length,
        }),
        performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
        table_name: "scanner_import_drafts",
      },
    });

    return NextResponse.json({
      success: true,
      engine: "gemini_hybrid",
      fallbackRecommended: false,
      documentType,
      pageDocTypes,
      notes,
      items: allRows,
    });
  } catch (error: any) {
    console.error("[scanner/analyze] Gemini extraction error:", error);
    const message = error instanceof Error ? error.message : "Vision OCR analysis failed";
    return NextResponse.json(
      {
        success: false,
        fallbackRecommended: true,
        message: `Vision AI analysis failed (${message}). You can switch to Local Browser OCR to continue offline.`,
      },
      { status: 502 }
    );
  }
}
