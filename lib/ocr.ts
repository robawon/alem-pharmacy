/**
 * lib/ocr.ts
 * Multi-Document OCR & Structured Medicine Parsing for Smart Medicine Scanner 2.0
 */
import { DRUG_CATEGORIES } from "./categories";
import {
  evaluateScannerRow,
  getCategoryLabel,
  normalizeAndValidateExpiry,
  resolveUnitPurchasePrice,
  suggestCategoryForMedicine,
} from "./scanner-matching";
import type {
  CatalogItem,
  ConfidenceLevel,
  DrugCategory,
  ScannerDocumentType,
  ScannerMedicineRow,
  StockBatch,
} from "./types";

export type { ScannerMedicineRow as ExtractedMedicine };

export interface ImportHistoryRecord {
  id: string;
  timestamp: string;
  userName: string;
  userRole: string;
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  details?: { name: string; action: string; status: string; reason?: string }[];
}

function matchCategoryHeader(line: string): { category: DrugCategory; label: string } | null {
  const norm = line.trim().toUpperCase().replace(/[^A-Z0-9\s]/g, "");
  if (!norm || norm.length > 48) return null;
  // Ignore lines that clearly have numbers/prices/quantities (medicine rows, not headers)
  if (/\d{2,}/.test(norm) || /(?:ETB|QTY|BATCH|EXP|LOT)/.test(norm)) return null;

  for (const cat of DRUG_CATEGORIES) {
    const catLabelUpper = cat.label.toUpperCase();
    const catValUpper = cat.value.toUpperCase().replace(/_/g, " ");
    if (norm === catLabelUpper || norm === catValUpper) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "anti_biotic" && (norm.includes("ANTIBIOTIC") || norm.includes("ANTI BIOTIC"))) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "anti_diabetics" && (norm.includes("DIABETIC") || norm.includes("ANTI DIABETIC"))) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "anti_pain" && (norm.includes("PAIN") || norm.includes("ANALGESIC"))) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "anti_protozal" && norm.includes("PROTOZOAL")) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "vitamins_minerals" && (norm.includes("VITAMIN") || norm.includes("MINERAL") || norm.includes("SUPPLEMENT"))) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "dermatology" && (norm.includes("DERMATOLOGY") || norm.includes("SKIN"))) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "respiratory_drug" && norm.includes("RESPIRATORY")) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "cosmetics" && norm.includes("COSMETIC")) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "medical_equipment" && (norm.includes("EQUIPMENT") || norm.includes("MEDICAL SUPPLIES"))) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "eye_ear_nasal" && (norm.includes("EYE") || norm.includes("EAR") || norm.includes("NASAL"))) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "cns_drugs" && norm.includes("CNS")) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "cv" && (norm.includes("CARDIO") || norm === "CV")) {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "gi" && norm === "GI") {
      return { category: cat.value, label: cat.label };
    }
    if (cat.value === "hormonal_drug" && norm.includes("HORMON")) {
      return { category: cat.value, label: cat.label };
    }
  }
  return null;
}

export function detectDocumentTypeFromText(rawText: string): ScannerDocumentType {
  const upper = rawText.toUpperCase();
  const hasInvoiceMarkers =
    /(?:INVOICE|SUPPLIER|TIN|VAT|SUBTOTAL|PROFORMA|BILL TO|UNIT PRICE|LINE TOTAL)/.test(upper);
  const hasReceiptMarkers =
    /(?:RECEIPT|CASH SALE|PAID|CHANGE DUE|POS|THANK YOU|TERMINAL)/.test(upper);
  const hasHandwrittenMarkers =
    rawText.split(/\r?\n/).filter((l) => l.trim().length > 0 && l.trim().length < 25).length > 4 &&
    !hasInvoiceMarkers &&
    !hasReceiptMarkers;

  if (hasInvoiceMarkers && hasReceiptMarkers) return "mixed";
  if (hasInvoiceMarkers) return "supplier_invoice";
  if (hasReceiptMarkers) return "purchase_receipt";
  if (hasHandwrittenMarkers) return "handwritten";
  if (rawText.trim().length > 0) return "printed_list";
  return "unknown";
}

function extractStrengthAndForm(nameText: string): {
  strength: string;
  dosageForm: string;
} {
  const strengthMatch = nameText.match(
    /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|l|iu|%|mg\/5ml|mg\/ml)(?:\/\d+(?:\.\d+)?\s*(?:mg|ml))?)\b/i
  );
  const formMatch = nameText.match(
    /\b(tablets?|tabs?|capsules?|caps?|syrup|suspension|susp\.?|injection|inj\.?|ampoule|vial|cream|ointment|gel|drops?|spray|inhaler|powder|sachet|suppository|solution|soln)\b/i
  );
  return {
    strength: strengthMatch ? strengthMatch[1].replace(/\s+/g, "") : "",
    dosageForm: formMatch ? formMatch[1] : "",
  };
}

export function normalizeExpiryDate(raw: string): { date: string; valid: boolean } {
  const res = normalizeAndValidateExpiry(raw);
  return { date: res.date, valid: res.valid };
}

/**
 * Local OCR / PDF text parser supporting printed lists, invoices, and multi-line records.
 */
export function parseOCRText(
  text: string,
  options?: {
    inventory?: StockBatch[];
    catalog?: CatalogItem[];
    sourcePageIndex?: number;
    sourceLabel?: string;
    baseConfidence?: ConfidenceLevel;
  }
): { documentType: ScannerDocumentType; items: ScannerMedicineRow[] } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const items: ScannerMedicineRow[] = [];
  const docType = detectDocumentTypeFromText(text);
  const inventory = options?.inventory ?? [];
  const catalog = options?.catalog ?? [];
  const pageIdx = options?.sourcePageIndex ?? 0;

  let currentCategory: DrugCategory | "" = "";
  let i = 0;
  let counter = 1;

  const noiseHeaderRegex =
    /^(?:item|description|medicine(?:\s+list)?|product|qty|quantity|batch|exp|expiry|price|unit price|total|amount|tin|vat|subtotal|grand total|supplier\s+invoice|purchase\s+receipt|delivery\s+note|proforma|invoice(?:\s+no)?|receipt(?:\s+no)?|date|page\s+\d+|#+|sl\.?\s*no)/i;

  while (i < lines.length) {
    const line = lines[i];

    const matchedCat = matchCategoryHeader(line);
    if (matchedCat) {
      currentCategory = matchedCat.category;
      i++;
      continue;
    }

    if (
      line.length < 3 ||
      /^[\=\-\_\*\.\|]+$/.test(line) ||
      (noiseHeaderRegex.test(line) && !/\d{2,}/.test(line) && line.length < 60)
    ) {
      i++;
      continue;
    }

    let workingLine = line.replace(/^\d+[\.\)]\s+/, "").trim();
    let batch = "";
    let expiry = "";
    let qty: number | "" = "";
    let purchasePrice: number | "" = "";
    let sellingPrice: number | "" = "";
    let totalLinePrice: number | "" = "";
    let manufacturer = "";
    let barcode = "";

    const batchMatch = workingLine.match(/(?:batch|b\/n|b\.n|lot|lot\s*no|b#)[\:\#\s]*([a-z0-9\-\/]+)/i);
    const expMatch = workingLine.match(/(?:expiry|exp\.?\s*date|exp\.?)[\:\s]*([a-z0-9\/\-]+)/i);
    const qtyMatch = workingLine.match(/(?:qty|quantity|stock|units|pcs|packs?)[\:\s]*(\d+)/i);
    const buyPriceMatch = workingLine.match(/(?:buy|cost|purchase(?:\s*price)?|unit\s*cost|rate)[\:\s]*(?:etb|birr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    const sellPriceMatch = workingLine.match(/(?:sell(?:ing)?(?:\s*price)?|unit\s*price|retail|price|etb|birr)[\:\s]*([\d,]+(?:\.\d{1,2})?)/i);
    const totalMatch = workingLine.match(/(?:total|line\s*total|amount|ext\.?\s*price)[\:\s]*(?:etb|birr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    const barcodeMatch = workingLine.match(/(?:barcode|ean|upc|sku)[\:\s]*([0-9]{6,14})/i);
    const mfgMatch = workingLine.match(/(?:mfg|mfr|manufacturer|brand\s*by)[\:\s]*([a-z0-9\s\.\-&]+)/i);

    if (batchMatch) batch = batchMatch[1].trim();
    if (expMatch) expiry = expMatch[1].trim();
    if (qtyMatch) qty = parseInt(qtyMatch[1], 10);
    if (buyPriceMatch) purchasePrice = parseFloat(buyPriceMatch[1].replace(/,/g, ""));
    if (sellPriceMatch) sellingPrice = parseFloat(sellPriceMatch[1].replace(/,/g, ""));
    if (totalMatch) totalLinePrice = parseFloat(totalMatch[1].replace(/,/g, ""));
    if (barcodeMatch) barcode = barcodeMatch[1].trim();
    if (mfgMatch) manufacturer = mfgMatch[1].trim();

    // Also try pipe/tab-delimited supplier invoice columns:
    // e.g. "Amoxicillin 500mg Caps | B1234 | 2027-08 | 100 | 12.50 | 18.00"
    const cols = workingLine.split(/\s*\|\s*|\t+| {3,}/).map((c) => c.trim()).filter(Boolean);
    if (cols.length >= 3 && !batchMatch && !qtyMatch) {
      workingLine = cols[0];
      const numericCols: number[] = [];
      for (let cIdx = 1; cIdx < cols.length; cIdx++) {
        const col = cols[cIdx];
        const maybeExp = normalizeAndValidateExpiry(col);
        if (!expiry && maybeExp.valid) {
          expiry = maybeExp.date;
        } else if (!batch && /^[A-Za-z]{1,6}[0-9\-\/]{2,}$/.test(col)) {
          batch = col;
        } else if (/^\d{8,14}$/.test(col) && !barcode) {
          barcode = col;
        } else if (/^[\d,]+(?:\.\d{1,2})?$/.test(col.replace(/(?:etb|birr)/gi, "").trim())) {
          const val = parseFloat(col.replace(/[^\d.]/g, ""));
          if (!Number.isNaN(val)) numericCols.push(val);
        }
      }
      if (numericCols.length > 0 && qty === "" && Number.isInteger(numericCols[0])) {
        qty = numericCols.shift()!;
      }
      if (numericCols.length === 1 && purchasePrice === "" && sellingPrice === "") {
        purchasePrice = numericCols[0];
      } else if (numericCols.length >= 2) {
        if (purchasePrice === "") purchasePrice = numericCols[0];
        if (sellingPrice === "") sellingPrice = numericCols[1];
      }
    } else {
      workingLine = workingLine
        .replace(/(?:batch|b\/n|b\.n|lot|lot\s*no|b#)[\:\#\s]*[a-z0-9\-\/]+/gi, "")
        .replace(/(?:expiry|exp\.?\s*date|exp\.?)[\:\s]*[a-z0-9\/\-]+/gi, "")
        .replace(/(?:qty|quantity|stock|units|pcs|packs?)[\:\s]*\d+/gi, "")
        .replace(/(?:buy|cost|purchase(?:\s*price)?|unit\s*cost|rate)[\:\s]*(?:etb|birr)?\s*[\d,]+(?:\.\d{1,2})?/gi, "")
        .replace(/(?:sell(?:ing)?(?:\s*price)?|unit\s*price|retail|price|etb|birr)[\:\s]*[\d,]+(?:\.\d{1,2})?/gi, "")
        .replace(/(?:total|line\s*total|amount|ext\.?\s*price)[\:\s]*(?:etb|birr)?\s*[\d,]+(?:\.\d{1,2})?/gi, "")
        .replace(/(?:barcode|ean|upc|sku)[\:\s]*[0-9]{6,14}/gi, "")
        .replace(/(?:mfg|mfr|manufacturer|brand\s*by)[\:\s]*[a-z0-9\s\.\-&]+/gi, "")
        .replace(/^[\-\s\|,]+|[\-\s\|,]+$/g, "")
        .trim();
    }

    // Peek ahead up to 5 lines for multi-line key-value metadata
    let peekOffset = 1;
    while (i + peekOffset < lines.length && peekOffset <= 5) {
      const nextLine = lines[i + peekOffset];
      if (matchCategoryHeader(nextLine)) break;

      const nBatch = nextLine.match(/^(?:batch|b\/n|b\.n|lot|lot\s*no|b#)[\:\#\s]*([a-z0-9\-\/]+)$/i);
      const nExp = nextLine.match(/^(?:expiry|exp\.?\s*date|exp\.?)[\:\s]*([a-z0-9\/\-]+)$/i);
      const nQty = nextLine.match(/^(?:qty|quantity|stock|units)[\:\s]*(\d+)$/i);
      const nBuy = nextLine.match(/^(?:buy|cost|purchase(?:\s*price)?)[\:\s]*(?:etb|birr)?\s*([\d,]+(?:\.\d{1,2})?)$/i);
      const nSell = nextLine.match(/^(?:sell(?:ing)?(?:\s*price)?|unit\s*price|price|etb)[\:\s]*([\d,]+(?:\.\d{1,2})?)$/i);

      if (nBatch && !batch) { batch = nBatch[1].trim(); peekOffset++; continue; }
      if (nExp && !expiry) { expiry = nExp[1].trim(); peekOffset++; continue; }
      if (nQty && qty === "") { qty = parseInt(nQty[1], 10); peekOffset++; continue; }
      if (nBuy && purchasePrice === "") { purchasePrice = parseFloat(nBuy[1].replace(/,/g, "")); peekOffset++; continue; }
      if (nSell && sellingPrice === "") { sellingPrice = parseFloat(nSell[1].replace(/,/g, "")); peekOffset++; continue; }
      break;
    }

    const rawName = workingLine || line;
    const { strength, dosageForm } = extractStrengthAndForm(rawName);
    const resolvedBuy = resolveUnitPurchasePrice(purchasePrice, totalLinePrice, qty);

    const catSuggestion = suggestCategoryForMedicine(
      {
        drugName: rawName,
        dosageForm,
        currentCategory: currentCategory,
      },
      inventory,
      catalog
    );

    const baseConf: ConfidenceLevel = options?.baseConfidence ?? (docType === "handwritten" ? "low" : "medium");

    const draftRow: ScannerMedicineRow = {
      tempId: `scan-${Date.now()}-${pageIdx}-${counter++}`,
      sourcePageIndex: pageIdx,
      sourceLabel: options?.sourceLabel,
      rawExtractedName: rawName,
      drugName: rawName,
      brandName: "",
      genericName: "",
      strength,
      dosageForm,
      activeIngredient: "",
      manufacturer,
      barcode,
      category: catSuggestion.category,
      categoryLabel: getCategoryLabel(catSuggestion.category),
      suggestedCategory: catSuggestion.category || undefined,
      categorySuggestionReason: catSuggestion.reason,
      purchasePrice: resolvedBuy.purchasePrice,
      sellingPrice,
      totalLinePrice,
      unitPriceCalculated: resolvedBuy.calculated,
      quantity: qty,
      batchNumber: batch,
      expiryDate: expiry,
      safetyThreshold: 10,
      overallConfidence: baseConf,
      fieldConfidence: {
        name: rawName.length >= 3 ? baseConf : "low",
        category: catSuggestion.confidence,
        quantity: qty !== "" ? "high" : "low",
        price: sellingPrice !== "" || resolvedBuy.purchasePrice !== "" ? "medium" : "low",
        batchNumber: batch ? "medium" : "low",
        expiryDate: expiry ? "medium" : "low",
      },
      missingFields: [],
      warnings: [],
      needsReview: false,
      reviewReasons: [],
      action: "create_new",
      candidateMatches: [],
    };

    items.push(evaluateScannerRow(draftRow, inventory, catalog));
    i += peekOffset;
  }

  return { documentType: docType, items };
}
