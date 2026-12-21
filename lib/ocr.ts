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

const UNIT_TOKENS = new Set([
  "PK", "PKG", "PACK", "PACKS", "PACKET", "PACKETS",
  "BOTTLE", "BOTTLES", "BTL", "BTLS", "BOT",
  "TAB", "TABS", "TABLET", "TABLETS",
  "CAP", "CAPS", "CAPSULE", "CAPSULES",
  "BOX", "BOXES", "BX",
  "VIAL", "VIALS", "AMP", "AMPS", "AMPOULE", "AMPOULES",
  "TIN", "TINS", "STRIP", "STRIPS", "PC", "PCS", "PIECE", "PIECES",
  "SACHET", "SACHETS", "TUBE", "TUBES", "JAR", "JARS", "BAG", "BAGS",
  "UNIT", "UNITS", "DOSE", "DOSES", "SYR", "SYRUP", "DROP", "DROPS",
  "EA", "EACH", "SET", "KIT", "ROLL", "NO", "NOS", "PCE", "CARTON", "CTN",
  "CAN", "CANS", "POUCH", "BLISTER", "BLISTERS", "FLASK", "TRAY", "PEN",
]);

const WATERMARK_WORDS_REGEX = /\b(?:attachment|original|duplicate|watermark|cancelled)\b/gi;

const NUMBER_WORDS = [
  "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen",
  "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "sixty", "seventy",
  "eighty", "ninety", "hundred", "thousand", "million", "zero", "cents", "birr", "only",
];

function cleanLineBorders(line: string): string {
  return line
    .replace(/[|¦\[\]{}~_`]+/g, " ")
    .replace(/[•·]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseLocaleNumber(token: string): number | null {
  const cleaned = token
    .replace(/^(?:etb|birr|br\.?|usd|\$)\s*/i, "")
    .replace(/\s*(?:etb|birr|br\.?)$/i, "")
    .replace(/[),;]+$/, "")
    .replace(/^[(\s]+/, "")
    .trim();
  if (!cleaned) return null;
  if (!/^\d{1,3}(?:,\d{3})*(?:\.\d{1,4})?$|^\d+(?:\.\d{1,4})?$/.test(cleaned)) {
    return null;
  }
  const value = parseFloat(cleaned.replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

function isPlausibleBatchToken(token: string): boolean {
  const cleaned = token.replace(/^[,.:;]+|[,.:;]+$/g, "");
  if (cleaned.length < 2 || cleaned.length > 22) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9\-\/]*$/.test(cleaned)) return false;
  // Must contain at least one digit so plain drug words aren't misread as batches
  if (!/\d/.test(cleaned)) return false;
  // Reject decimal prices, commas, or currency amounts
  if (/[.,]/.test(cleaned)) return false;
  // Reject pure dosage strengths (500mg, 250ml, 5ml, 100iu, 10mcg, 2%)
  if (/^\d+(?:\.\d+)?(?:mg|mcg|g|ml|l|iu|kg|%)$/i.test(cleaned)) return false;
  // Reject pure dates
  if (normalizeAndValidateExpiry(cleaned).valid && /[\/\-]/.test(cleaned)) return false;
  // Reject plain small integers like "10" or "5" (quantities or row IDs)
  if (/^\d{1,4}$/.test(cleaned)) return false;
  return true;
}

function isUnitToken(token: string): boolean {
  const norm = token.toUpperCase().replace(/[^A-Z]/g, "");
  return norm.length >= 2 && UNIT_TOKENS.has(norm);
}

function matchCategoryHeader(line: string): { category: DrugCategory; label: string } | null {
  const norm = line.trim().toUpperCase().replace(/[^A-Z0-9\s]/g, "");
  if (!norm || norm.length > 48) return null;
  // Ignore lines that clearly have numbers/prices/quantities (medicine rows, not headers)
  if (/\d{2,}/.test(norm) || /(?:ETB|QTY|BATCH|EXP|LOT|SUBTOTAL|PRICE|VAT|TIN)/.test(norm)) return null;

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

interface TableHeaderInfo {
  isHeader: boolean;
  hasSubtotalCol: boolean;
  hasUnitCol: boolean;
  hasBatchCol: boolean;
  hasExpiryCol: boolean;
  hasQtyCol: boolean;
  hasPriceCol: boolean;
  hasIdCol: boolean;
}

function inspectTableHeader(line: string): TableHeaderInfo {
  const cleaned = cleanLineBorders(line).toUpperCase();
  const hasNameCol = /\b(?:DESCRIPTION|DESCNPTION|DESCRIPTI0N|ITEM(?:\s+NAME)?|MEDICINE(?:\s+NAME)?|PRODUCT(?:\s+NAME)?|DRUG(?:\s+NAME)?|PARTICULARS)\b/.test(cleaned);
  const hasBatchCol = /\b(?:BATCH|LOT|B\.?\s*N\.?)\b/.test(cleaned);
  const hasExpiryCol = /\b(?:EXP\.?\s*DATE|EXPIRY(?:\s*DATE)?|EXPIRE|EXP\.?)\b/.test(cleaned);
  const hasUnitCol = /\b(?:UNIT|UOM|PACK(?:\s*SIZE)?)\b/.test(cleaned);
  const hasQtyCol = /\b(?:QTY|QUANTITY)\b/.test(cleaned);
  const hasPriceCol = /\b(?:PRICE|RATE|UNIT\s*COST|COST)\b/.test(cleaned);
  const hasSubtotalCol = /\b(?:SUBTOTAL|SUB\s*TOTAL|LINE\s*TOTAL|AMOUNT|EXT\.?\s*PRICE|TOTAL)\b/.test(cleaned);
  const hasIdCol = /^(?:ID|NO\.?|S\.?\s*N\.?|SL\.?\s*NO\.?|#|ITEM\s*NO)\b/.test(cleaned);

  const metaCount = [hasBatchCol, hasExpiryCol, hasUnitCol, hasQtyCol, hasPriceCol, hasSubtotalCol].filter(Boolean).length;
  // Don't classify a real medicine row with prices/dates as a header
  const looksLikeDataRow = /\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\d+,\d{3}\.\d{2}/.test(cleaned);
  const isHeader = !looksLikeDataRow && ((hasNameCol && metaCount >= 2) || metaCount >= 4);

  return {
    isHeader,
    hasSubtotalCol,
    hasUnitCol,
    hasBatchCol,
    hasExpiryCol,
    hasQtyCol,
    hasPriceCol,
    hasIdCol,
  };
}

function isAmountInWordsLine(line: string): boolean {
  const lower = line.toLowerCase();
  const words = lower.match(/[a-z]+/g) || [];
  if (words.length < 3) return false;
  let hits = 0;
  for (const w of words) {
    if (NUMBER_WORDS.includes(w)) hits++;
  }
  return (
    (hits >= 3 && hits / words.length >= 0.45) ||
    /\b(?:cents?\s+only|birr\s+only|etb\s+only|and\s+zero\s+cents)\b/i.test(lower)
  );
}

function isInvoiceFooterLine(line: string): boolean {
  const cleaned = cleanLineBorders(line);
  if (!cleaned) return false;
  const lower = cleaned.toLowerCase();

  if (
    /^(?:payment\s*method|amount\s*in\s*words|sub\s*[-]?\s*total|subtotal|grand\s*total|net\s*total|gross\s*total|total\s*amount|total\s*etb|total\s*birr|vat\b|tax\b|withholding|discount\b|prepared\s*by|approved\s*by|checked\s*by|verified\s*by|received\s*by|recevied\s*by|delivered\s*by|issued\s*by|collected\s*by|customer\s*sign|sign(?:ature)?\s*[:\._]|not\s*valid\s*without|fiscal\s*rece(?:ip|pi)et|thank\s*you|terms\s*(?:&|and)\s*conditions|page\s+\d+\s+of\s+\d+)/i.test(
      lower
    )
  ) {
    return true;
  }

  // Standalone "Total <amount>" summary line
  if (/^total\b[\s:]*[\d,]+(?:\.\d{1,2})?$/i.test(lower)) {
    return true;
  }

  // Amount in words line
  if (isAmountInWordsLine(cleaned)) {
    return true;
  }

  // Inline footer summary like "Subtotal 12,593.00" when OCR drops left border
  if (/(?:^|\s)(?:sub\s*total|subtotal|grand\s*total)\s*[:\-]?\s*[\d,]+(?:\.\d{1,2})?$/i.test(lower)) {
    return true;
  }

  // VAT summary line e.g. "VAT 0.00" or "VAT (15%) 123.45"
  if (/^vat\s*(?:\(\s*\d+%?\s*\))?\s*[:\-]?\s*[\d,]+(?:\.\d{1,2})?$/i.test(lower)) {
    return true;
  }

  return false;
}

function isInvoiceNoiseLine(line: string): boolean {
  const cleaned = cleanLineBorders(line);
  if (cleaned.length < 3) return true;

  // Borders, punctuation, digits only, or pure amounts
  if (/^[\=\-\_\*\.\,\:\;\+\/\\\#]+$/.test(cleaned)) return true;
  if (/^[\d\s,\.\-\/\:\(\)]+$/.test(cleaned)) return true;

  // Single-word watermark / label lines
  if (
    /^(?:attachment|original|duplicate|copy|draft|sample|cancelled|void|paid|approved|received|recevied|sign|signature|stamp|pharmaceutical|pharmaceuticals|pharmacy|invoice|receipt|proforma|subtotal|total|vat|tin|date|reference|fsno|station|store|address|unit|qty|price|batch|description|none|nil|n\/a|na)$/i.test(
      cleaned
    )
  ) {
    return true;
  }

  // If the line contains mostly non-Latin (e.g. Ethiopic stamp) or symbols and no numbers
  const asciiLetters = (cleaned.match(/[A-Za-z]/g) || []).length;
  if (asciiLetters < 2) return true;

  // Footers / totals / signatures / amount-in-words
  if (isInvoiceFooterLine(cleaned)) return true;

  // Header metadata key/value lines (never medicines)
  if (
    /^(?:bill\s*to|sold\s*to|ship\s*to|billed\s*to|customer(?:\s*name)?|supplier(?:\s*name)?|vendor|tin\s*[:\.\-\#]?|vat\s*(?:reg|no|number|#)|address|a\/?c\s*(?:number|no\.?|#)|account\s*(?:number|no)|s\.?p\.?(?:\s|$|:)|date\s*[:\-]?|time\s*[:\-]?|ref(?:erence)?\s*(?:no\.?|:|\s)|fsno\b|mrc\s*no|station\b|store\b|warehouse\b|tel(?:ephone)?\b|phone\b|fax\b|mob(?:ile)?\b|e-?mail\b|web(?:site)?\b|p\.?\s*o\.?\s*box|h\.?\s*no\b|s\/c\b|sub[\s\-]?city|woreda\b|kebele\b|region\b|cash\s*sales?(?:\s+attachment)?|credit\s*sales?|proforma|invoice\s*(?:no\.?|#|number)|receipt\s*(?:no\.?|#|number)|delivery\s*note|purchase\s*order|order\s*no|page\s+\d+|prepared\s*by|approved\s*by|rece(?:iv|vi)ed\s*by|checked\s*by|technical\s*manager|manager\b)/i.test(
      cleaned
    )
  ) {
    return true;
  }

  // Document reference / code / serial numbers like "BEN0028400", "CSI-ST1-01-0003217", "STORE1"
  if (/^[A-Z]{2,5}[-]?[A-Z0-9]{2,}[-][A-Z0-9\-]+$/.test(cleaned)) return true;
  if (/^[A-Z]{2,4}\d{5,}$/i.test(cleaned)) return true;

  // Ethiopian / general street address or contact lines containing phone or house number markers
  if (/\b(?:tel|mob|phone|fax|p\.?o\.?\s*box|h\.?\s*no|s\/c|k\/keraniyo|sub\s*city)\b/i.test(cleaned)) {
    return true;
  }
  // Multiple 9–10 digit phone numbers on one line
  if (/\b0[79]\d{8}\b/.test(cleaned)) return true;

  // Check if line looks like a real company banner without product data (no expiry, no decimals)
  const hasPriceOrExpiry = /\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\b\d+(?:,\d{3})*\.\d{2}\b/.test(cleaned);
  if (
    !hasPriceOrExpiry &&
    /\b(?:pharmaceutical(?:s)?|distributor(?:s)?|trading|impex|plc|enterprise|medical\s+supplies|healthcare|pharmacy|clinic|hospital)\b/i.test(
      cleaned
    ) &&
    cleaned === cleaned.toUpperCase()
  ) {
    return true;
  }

  // "Station 1", "Store 1", "Cash Sales Attachment", "Bill to ALEM PHARMACY"
  if (/^(?:station|store|branch|counter|terminal)\s*[A-Z0-9\-]*$/i.test(cleaned)) return true;

  // Stamp/seal circular text fragments
  if (/\b(?:fiscal\s*rece|not\s*valid|technical\s*manager|valid\s*without)\b/i.test(cleaned)) {
    return true;
  }

  // Date/timestamp-only header lines like "Date 12/16/2026 16:20:47" or "16.12.2026 05:31:24"
  if (
    /^\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(cleaned) ||
    /\b\d{1,2}:\d{2}:\d{2}\b/.test(cleaned)
  ) {
    return true;
  }

  // Amount in words
  if (isAmountInWordsLine(cleaned)) return true;

  return false;
}

export function detectDocumentTypeFromText(rawText: string): ScannerDocumentType {
  const upper = rawText.toUpperCase();
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const hasTableHeader = lines.some((l) => inspectTableHeader(l).isHeader);
  const strongInvoiceMarkers =
    /(?:\bINVOICE\b|\bPROFORMA\b|\bSUPPLIER\b|CASH\s+SALES?\b|\bBILL\s+TO\b|\bUNIT\s+PRICE\b|\bLINE\s+TOTAL\b|\bGRAND\s+TOTAL\b|\bSUBTOTAL\b|\bSUB\s+TOTAL\b|\bFSNO\b|AMOUNT\s+IN\s+WORDS|EXP\.?\s*DATE|A\/?C\s+NUMBER|\bTIN\b|\bVAT\b|DELIVERY\s+NOTE)/.test(
      upper
    );

  const supportingKeywords = [
    /\bDESCRIPTION\b/,
    /\bBATCH\b/,
    /\bUNIT\b/,
    /\bQTY\b/,
    /\bPRICE\b/,
    /\bPHARMACEUTICAL/,
    /\bATTACHMENT\b/,
    /\bPREPARED\s+BY\b/,
    /\bAPPROVED\s+BY\b/,
    /\bRECE(?:IV|VI)ED\s+BY\b/,
    /\bPAYMENT\s+METHOD\b/,
    /\bREFERENCE\b/,
    /\bSTATION\b/,
    /\bSTORE\b/,
    /\bFISCAL\b/,
  ];
  const supportingCount = supportingKeywords.filter((re) => re.test(upper)).length;
  const hasInvoiceMarkers = hasTableHeader || strongInvoiceMarkers || supportingCount >= 3;

  // Distinguish retail POS receipt from "Cash Sales Attachment" supplier invoice
  const isCashSalesInvoice = /CASH\s+SALES?\s+ATTACHMENT|BILL\s+TO|SUBTOTAL|GRAND\s+TOTAL|FSNO|BATCH/.test(upper);
  const hasReceiptMarkers =
    /(?:\bRECEIPT\b|\bCHANGE\s+DUE\b|\bPOS\b|\bTHANK\s+YOU\b|\bTERMINAL\b)/.test(upper) ||
    (/\bCASH\s+SALE\b/.test(upper) && !isCashSalesInvoice);

  // Count structured numeric/date lines so clean printed lists aren't misread as handwritten
  const structuredDataLines = lines.filter(
    (l) => /\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\b\d+(?:,\d{3})*\.\d{2}\b/.test(l)
  ).length;
  const shortLineCount = lines.filter((l) => l.length > 0 && l.length < 25).length;

  if (hasInvoiceMarkers && hasReceiptMarkers && !isCashSalesInvoice) return "mixed";
  if (hasInvoiceMarkers) return "supplier_invoice";
  if (hasReceiptMarkers) return "purchase_receipt";
  if (shortLineCount > 4 && structuredDataLines < 2) return "handwritten";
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

interface ParsedRowFields {
  name: string;
  batch: string;
  expiry: string;
  qty: number | "";
  purchasePrice: number | "";
  sellingPrice: number | "";
  totalLinePrice: number | "";
  barcode: string;
  manufacturer: string;
  structured: boolean;
  mathVerified: boolean;
}

function assignNumericColumns(
  numericCols: number[],
  headerHint: TableHeaderInfo | null,
  docType: ScannerDocumentType
): {
  qty: number | "";
  purchasePrice: number | "";
  sellingPrice: number | "";
  totalLinePrice: number | "";
  mathVerified: boolean;
} {
  let qty: number | "" = "";
  let purchasePrice: number | "" = "";
  let sellingPrice: number | "" = "";
  let totalLinePrice: number | "" = "";
  let mathVerified = false;

  if (numericCols.length >= 3) {
    const [n0, n1, n2] = numericCols;
    const isInvoiceSubtotal =
      Math.abs(n0 * n1 - n2) <= Math.max(0.5, Math.abs(n2) * 0.02);

    if (n0 > 0 && Number.isInteger(n0)) {
      qty = n0;
      if (
        isInvoiceSubtotal ||
        headerHint?.hasSubtotalCol ||
        docType === "supplier_invoice"
      ) {
        purchasePrice = n1;
        totalLinePrice = n2;
        mathVerified = isInvoiceSubtotal;
      } else {
        purchasePrice = n1;
        sellingPrice = n2;
      }
    } else if (isInvoiceSubtotal) {
      qty = n0;
      purchasePrice = n1;
      totalLinePrice = n2;
      mathVerified = true;
    } else {
      purchasePrice = n0;
      sellingPrice = n1;
      totalLinePrice = n2;
    }
  } else if (numericCols.length === 2) {
    const [n0, n1] = numericCols;
    if (n0 > 0 && Number.isInteger(n0) && (n0 <= n1 || n0 < 10000)) {
      qty = n0;
      purchasePrice = n1;
    } else {
      purchasePrice = n0;
      if (headerHint?.hasSubtotalCol || docType === "supplier_invoice") {
        totalLinePrice = n1;
      } else {
        sellingPrice = n1;
      }
    }
  } else if (numericCols.length === 1) {
    const [n0] = numericCols;
    if (Number.isInteger(n0) && n0 > 0 && n0 < 5000 && !headerHint?.hasPriceCol) {
      qty = n0;
    } else if (!Number.isInteger(n0) || n0 >= 100) {
      purchasePrice = n0;
    } else {
      qty = n0;
    }
  }

  return { qty, purchasePrice, sellingPrice, totalLinePrice, mathVerified };
}

/**
 * Parse a space-delimited printed invoice/table row such as:
 *   "54 cal-d left tab NX4131 05/31/2028 PK 10.00 1,029.30 10,293.00"
 *   "280 VITAL IRON DROP NX4133 05/31/2028 BOTTLE 5.00 460.00 2,300.00"
 *   "1 Amoxicillin 500mg Caps B1234 2027-08 100 12.50 1,250.00"
 */
function parseSpaceDelimitedInvoiceRow(
  rawLine: string,
  headerHint: TableHeaderInfo | null,
  docType: ScannerDocumentType
): ParsedRowFields | null {
  let cleaned = cleanLineBorders(rawLine);
  // Strip diagonal watermark word only when the row has numeric/date signals
  const hasRowSignals =
    /\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\b\d+(?:,\d{3})*\.\d{2}\b/.test(cleaned);
  if (hasRowSignals) {
    cleaned = cleaned.replace(WATERMARK_WORDS_REGEX, " ").replace(/\s+/g, " ").trim();
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return null;

  // Strip optional leading row ID / serial number (e.g. "54", "280", "1.", "1)")
  let startIdx = 0;
  if (
    tokens.length >= 4 &&
    /^\d{1,4}[\.\)]?$/.test(tokens[0]) &&
    /[A-Za-z]/.test(tokens[1])
  ) {
    startIdx = 1;
  }

  const workingTokens = tokens.slice(startIdx);
  if (workingTokens.length < 2) return null;

  // Scan from right to left to collect trailing numbers, unit, expiry date, and batch
  let expIdx = -1;
  let expLen = 1;
  let expiry = "";
  for (let idx = workingTokens.length - 1; idx >= 1; idx--) {
    const tok = workingTokens[idx].replace(/^[,;]+|[,;]+$/g, "");
    const single = normalizeAndValidateExpiry(tok);
    if (single.valid && (tok.includes("/") || tok.includes("-") || tok.includes("."))) {
      expIdx = idx;
      expLen = 1;
      expiry = single.date;
      break;
    }
    if (idx >= 2) {
      const pair = `${workingTokens[idx - 1]} ${workingTokens[idx]}`.replace(/^[,;]+|[,;]+$/g, "");
      if (/^[A-Za-z]{3,9}\s+\d{2,4}$/.test(pair)) {
        const pairCheck = normalizeAndValidateExpiry(pair);
        if (pairCheck.valid) {
          expIdx = idx - 1;
          expLen = 2;
          expiry = pairCheck.date;
          break;
        }
      }
    }
  }

  let batch = "";
  let batchIdx = -1;
  let barcode = "";
  const numericCols: number[] = [];

  if (expIdx >= 1) {
    // Parse tokens AFTER the expiry date (typically: [UNIT] QTY PRICE [SUBTOTAL])
    for (let idx = expIdx + expLen; idx < workingTokens.length; idx++) {
      const tok = workingTokens[idx];
      if (/^(?:etb|birr|br\.?)$/i.test(tok)) continue;
      const num = parseLocaleNumber(tok);
      if (num !== null) {
        numericCols.push(num);
        continue;
      }
      if (isUnitToken(tok)) continue;
      if (!batch && isPlausibleBatchToken(tok)) {
        batch = tok.replace(/^[,.:;]+|[,.:;]+$/g, "");
      }
    }

    // Look for batch code right before expiry (or scan backwards across up to 2 tokens)
    if (!batch) {
      for (let idx = expIdx - 1; idx >= Math.max(1, expIdx - 2); idx--) {
        const tok = workingTokens[idx];
        if (isPlausibleBatchToken(tok)) {
          batch = tok.replace(/^[,.:;]+|[,.:;]+$/g, "");
          batchIdx = idx;
          break;
        }
        // If we hit a unit token right before expiry, skip over it
        if (isUnitToken(tok)) {
          batchIdx = idx;
          continue;
        }
        break;
      }
    }

    const nameEndIdx = batchIdx !== -1 ? Math.min(batchIdx, expIdx) : expIdx;
    const nameTokens = workingTokens
      .slice(0, nameEndIdx)
      .filter((t) => !/^\d{8,14}$/.test(t));

    for (const t of workingTokens.slice(0, nameEndIdx)) {
      if (/^\d{8,14}$/.test(t) && !barcode) barcode = t;
    }

    const name = nameTokens
      .join(" ")
      .replace(/^[\-\s\|,.:;]+|[\-\s\|,.:;]+$/g, "")
      .trim();

    if (!/[A-Za-z]{2,}/.test(name) || isInvoiceNoiseLine(name)) return null;
    if (numericCols.length === 0 && !batch) return null;

    const { qty, purchasePrice, sellingPrice, totalLinePrice, mathVerified } =
      assignNumericColumns(numericCols, headerHint, docType);

    return {
      name,
      batch,
      expiry,
      qty,
      purchasePrice,
      sellingPrice,
      totalLinePrice,
      barcode,
      manufacturer: "",
      structured: true,
      mathVerified,
    };
  }

  // Fallback when no expiry date is present: look for trailing numeric columns (e.g. >= 2 numbers)
  let tailStart = workingTokens.length;
  for (let idx = workingTokens.length - 1; idx >= 1; idx--) {
    const tok = workingTokens[idx];
    if (/^(?:etb|birr|br\.?)$/i.test(tok)) {
      tailStart = idx;
      continue;
    }
    const num = parseLocaleNumber(tok);
    if (num !== null) {
      numericCols.unshift(num);
      tailStart = idx;
      continue;
    }
    if (numericCols.length > 0 && isUnitToken(tok)) {
      tailStart = idx;
      continue;
    }
    if (numericCols.length > 0 && !batch && isPlausibleBatchToken(tok)) {
      batch = tok.replace(/^[,.:;]+|[,.:;]+$/g, "");
      tailStart = idx;
      continue;
    }
    break;
  }

  if (numericCols.length < 2 && !(numericCols.length === 1 && batch)) {
    return null;
  }

  const name = workingTokens
    .slice(0, tailStart)
    .join(" ")
    .replace(/^[\-\s\|,.:;]+|[\-\s\|,.:;]+$/g, "")
    .trim();

  if (!/[A-Za-z]{2,}/.test(name) || isInvoiceNoiseLine(name)) return null;

  const { qty, purchasePrice, sellingPrice, totalLinePrice, mathVerified } =
    assignNumericColumns(numericCols, headerHint, docType);

  return {
    name,
    batch,
    expiry,
    qty,
    purchasePrice,
    sellingPrice,
    totalLinePrice,
    barcode,
    manufacturer: "",
    structured: Boolean(batch || numericCols.length >= 2),
    mathVerified,
  };
}

/**
 * Local OCR / PDF text parser supporting printed lists, supplier invoices, and multi-line records.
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
  const rawLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parsedEntries: Array<{ row: ScannerMedicineRow; structured: boolean }> = [];
  const docType = detectDocumentTypeFromText(text);
  const inventory = options?.inventory ?? [];
  const catalog = options?.catalog ?? [];
  const pageIdx = options?.sourcePageIndex ?? 0;

  // Detect table header boundaries if the document contains an invoice/table header
  const headerInfos = rawLines.map((l) => inspectTableHeader(l));
  const hasTableHeader = headerInfos.some((h) => h.isHeader);

  let lines = rawLines;
  let activeHeader: TableHeaderInfo | null = null;

  if (hasTableHeader) {
    const tableLines: string[] = [];
    let inTable = false;
    for (let idx = 0; idx < rawLines.length; idx++) {
      const info = headerInfos[idx];
      if (info.isHeader) {
        inTable = true;
        activeHeader = info;
        continue;
      }
      if (!inTable) continue;
      if (isInvoiceFooterLine(rawLines[idx])) {
        inTable = false;
        continue;
      }
      tableLines.push(rawLines[idx]);
    }
    if (tableLines.length > 0) {
      lines = tableLines;
    }
  }

  let currentCategory: DrugCategory | "" = "";
  let i = 0;
  let counter = 1;

  while (i < lines.length) {
    const line = lines[i];

    const matchedCat = matchCategoryHeader(line);
    if (matchedCat) {
      currentCategory = matchedCat.category;
      i++;
      continue;
    }

    if (
      inspectTableHeader(line).isHeader ||
      isInvoiceNoiseLine(line)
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
    let structured = false;
    let mathVerified = false;

    const batchMatch = workingLine.match(/(?:batch|b\/n|b\.n|lot|lot\s*no|b#)[\:\#\s]*([a-z0-9\-\/]+)/i);
    const expMatch = workingLine.match(/(?:expiry|exp\.?\s*date|exp\.?)[\:\s]*([a-z0-9\/\-\.]+)/i);
    const qtyMatch = workingLine.match(/(?:qty|quantity|stock|units|pcs|packs?)[\:\s]*(\d+)/i);
    const buyPriceMatch = workingLine.match(/(?:buy|cost|purchase(?:\s*price)?|unit\s*cost|rate)[\:\s]*(?:etb|birr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    const sellPriceMatch = workingLine.match(/(?:sell(?:ing)?(?:\s*price)?|unit\s*price|retail|price|etb|birr)[\:\s]*([\d,]+(?:\.\d{1,2})?)/i);
    const totalMatch = workingLine.match(/(?:total|line\s*total|amount|ext\.?\s*price)[\:\s]*(?:etb|birr)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    const barcodeMatch = workingLine.match(/(?:barcode|ean|upc|sku)[\:\s]*([0-9]{6,14})/i);
    const mfgMatch = workingLine.match(/(?:mfg|mfr|manufacturer|brand\s*by)[\:\s]*([a-z0-9\s\.\-&]+)/i);

    const hasExplicitKeyValue = Boolean(
      batchMatch || expMatch || qtyMatch || buyPriceMatch || sellPriceMatch || totalMatch || barcodeMatch || mfgMatch
    );

    // 1) Try pipe/tab/multi-space delimited table columns first
    const cols = workingLine
      .split(/\s*\|\s*|\t+| {3,}/)
      .map((c) => c.trim())
      .filter(Boolean);

    if (cols.length >= 3 && !hasExplicitKeyValue) {
      let nameColIdx = 0;
      if (/^\d{1,4}$/.test(cols[0]) && cols.length >= 4 && /[A-Za-z]/.test(cols[1])) {
        nameColIdx = 1;
      }
      workingLine = cols[nameColIdx].replace(WATERMARK_WORDS_REGEX, " ").trim();
      const numericCols: number[] = [];

      for (let cIdx = nameColIdx + 1; cIdx < cols.length; cIdx++) {
        const col = cols[cIdx].replace(WATERMARK_WORDS_REGEX, " ").trim();
        if (!col) continue;
        const maybeExp = normalizeAndValidateExpiry(col);
        if (!expiry && maybeExp.valid && /[\/\-\.]|\s/.test(col)) {
          expiry = maybeExp.date;
        } else if (!barcode && /^\d{8,14}$/.test(col)) {
          barcode = col;
        } else if (isUnitToken(col)) {
          continue;
        } else if (!batch && isPlausibleBatchToken(col)) {
          batch = col;
        } else {
          const val = parseLocaleNumber(col);
          if (val !== null) numericCols.push(val);
        }
      }

      const assigned = assignNumericColumns(numericCols, activeHeader, docType);
      qty = assigned.qty;
      purchasePrice = assigned.purchasePrice;
      sellingPrice = assigned.sellingPrice;
      totalLinePrice = assigned.totalLinePrice;
      mathVerified = assigned.mathVerified;
      structured = Boolean(batch || expiry || numericCols.length >= 2);
    } else if (!hasExplicitKeyValue) {
      // 2) Try space-delimited printed invoice row parsing (Tesseract single-space output)
      const spaceParsed = parseSpaceDelimitedInvoiceRow(line, activeHeader, docType);
      if (spaceParsed) {
        workingLine = spaceParsed.name;
        batch = spaceParsed.batch;
        expiry = spaceParsed.expiry;
        qty = spaceParsed.qty;
        purchasePrice = spaceParsed.purchasePrice;
        sellingPrice = spaceParsed.sellingPrice;
        totalLinePrice = spaceParsed.totalLinePrice;
        barcode = spaceParsed.barcode;
        manufacturer = spaceParsed.manufacturer;
        structured = spaceParsed.structured;
        mathVerified = spaceParsed.mathVerified;
      }
    } else {
      if (batchMatch) batch = batchMatch[1].trim();
      if (expMatch) expiry = expMatch[1].trim();
      if (qtyMatch) qty = parseInt(qtyMatch[1], 10);
      if (buyPriceMatch) purchasePrice = parseFloat(buyPriceMatch[1].replace(/,/g, ""));
      if (sellPriceMatch) sellingPrice = parseFloat(sellPriceMatch[1].replace(/,/g, ""));
      if (totalMatch) totalLinePrice = parseFloat(totalMatch[1].replace(/,/g, ""));
      if (barcodeMatch) barcode = barcodeMatch[1].trim();
      if (mfgMatch) manufacturer = mfgMatch[1].trim();
      structured = Boolean(batch || expiry || qty !== "" || purchasePrice !== "" || sellingPrice !== "");

      workingLine = workingLine
        .replace(/(?:batch|b\/n|b\.n|lot|lot\s*no|b#)[\:\#\s]*[a-z0-9\-\/]+/gi, "")
        .replace(/(?:expiry|exp\.?\s*date|exp\.?)[\:\s]*[a-z0-9\/\-\.]+/gi, "")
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
      const nExp = nextLine.match(/^(?:expiry|exp\.?\s*date|exp\.?)[\:\s]*([a-z0-9\/\-\.]+)$/i);
      const nQty = nextLine.match(/^(?:qty|quantity|stock|units)[\:\s]*(\d+)$/i);
      const nBuy = nextLine.match(/^(?:buy|cost|purchase(?:\s*price)?)[\:\s]*(?:etb|birr)?\s*([\d,]+(?:\.\d{1,2})?)$/i);
      const nSell = nextLine.match(/^(?:sell(?:ing)?(?:\s*price)?|unit\s*price|price|etb)[\:\s]*([\d,]+(?:\.\d{1,2})?)$/i);

      if (nBatch && !batch) { batch = nBatch[1].trim(); structured = true; peekOffset++; continue; }
      if (nExp && !expiry) { expiry = nExp[1].trim(); structured = true; peekOffset++; continue; }
      if (nQty && qty === "") { qty = parseInt(nQty[1], 10); structured = true; peekOffset++; continue; }
      if (nBuy && purchasePrice === "") { purchasePrice = parseFloat(nBuy[1].replace(/,/g, "")); structured = true; peekOffset++; continue; }
      if (nSell && sellingPrice === "") { sellingPrice = parseFloat(nSell[1].replace(/,/g, "")); structured = true; peekOffset++; continue; }
      break;
    }

    const rawName = cleanLineBorders(workingLine).replace(/^[\-\s\|,.:;]+|[\-\s\|,.:;]+$/g, "").trim();

    // In structured invoice/receipt documents, skip unstructured leftover noise lines
    if (
      (docType === "supplier_invoice" || hasTableHeader) &&
      !structured &&
      (isInvoiceNoiseLine(rawName) || rawName.length < 4 || !/[A-Za-z]{3,}/.test(rawName))
    ) {
      i += peekOffset;
      continue;
    }

    // Even inside a table zone, skip any row whose extracted name ended up empty or pure noise
    if (!rawName || rawName.length < 2 || !/[A-Za-z]{2,}/.test(rawName) || isInvoiceNoiseLine(rawName)) {
      i += peekOffset;
      continue;
    }

    // Skip single-token uppercase header/watermark fragments inside an invoice without structured data
    if (
      (docType === "supplier_invoice" || hasTableHeader) &&
      !structured &&
      rawName.split(/\s+/).length === 1 &&
      rawName.length < 8
    ) {
      i += peekOffset;
      continue;
    }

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

    const expValid = expiry ? normalizeAndValidateExpiry(expiry) : null;
    const baseConf: ConfidenceLevel =
      options?.baseConfidence ??
      (mathVerified && batch && expValid?.valid
        ? "high"
        : structured && (batch || expValid?.valid) && qty !== ""
        ? "medium"
        : docType === "handwritten"
        ? "low"
        : "medium");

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
      expiryDate: expValid?.valid ? expValid.date : expiry,
      safetyThreshold: 10,
      overallConfidence: baseConf,
      fieldConfidence: {
        name: rawName.length >= 3 ? baseConf : "low",
        category: catSuggestion.confidence,
        quantity: qty !== "" ? "high" : "low",
        price: mathVerified
          ? "high"
          : sellingPrice !== "" || resolvedBuy.purchasePrice !== ""
          ? "medium"
          : "low",
        batchNumber: batch ? (mathVerified ? "high" : "medium") : "low",
        expiryDate: expValid?.valid ? (mathVerified ? "high" : "medium") : "low",
      },
      missingFields: [],
      warnings: [],
      needsReview: false,
      reviewReasons: [],
      action: "create_new",
      candidateMatches: [],
    };

    parsedEntries.push({
      row: evaluateScannerRow(draftRow, inventory, catalog),
      structured,
    });
    i += peekOffset;
  }

  const hasStructuredRows = parsedEntries.some((e) => e.structured);
  const finalItems =
    (docType === "supplier_invoice" || hasTableHeader) && hasStructuredRows
      ? parsedEntries.filter((e) => e.structured).map((e) => e.row)
      : parsedEntries.map((e) => e.row);

  return { documentType: docType, items: finalItems };
}
