import { DRUG_CATEGORIES } from "./categories";
import type {
  CatalogItem,
  ConfidenceLevel,
  DrugCategory,
  ScannerCandidateMatch,
  ScannerMedicineRow,
  StockBatch,
} from "./types";

const CATEGORY_LABEL_MAP = new Map<DrugCategory, string>(
  DRUG_CATEGORIES.map((c) => [c.value, c.label])
);

export function getCategoryLabel(category: DrugCategory | "" | undefined): string {
  if (!category) return "Unassigned";
  return CATEGORY_LABEL_MAP.get(category) ?? String(category);
}

const MONTH_NAME_MAP: Record<string, string> = {
  jan: "01", january: "01",
  feb: "02", february: "02",
  mar: "03", march: "03",
  apr: "04", april: "04",
  may: "05",
  jun: "06", june: "06",
  jul: "07", july: "07",
  aug: "08", august: "08",
  sep: "09", sept: "09", september: "09",
  oct: "10", october: "10",
  nov: "11", november: "11",
  dec: "12", december: "12",
};

export interface ExpiryEvaluation {
  date: string;
  valid: boolean;
  isExpired: boolean;
  isExpiringSoon: boolean;
  warning?: string;
}

export function normalizeAndValidateExpiry(raw: string): ExpiryEvaluation {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) {
    return { date: "", valid: false, isExpired: false, isExpiringSoon: false };
  }

  let normalized = "";

  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    normalized = cleaned;
  } else if (/^\d{4}-\d{2}$/.test(cleaned)) {
    normalized = cleaned;
  } else {
    // MM/YYYY or MM-YYYY
    let m = cleaned.match(/^(\d{1,2})[\/\-](\d{4})$/);
    if (m) {
      const month = Number(m[1]);
      if (month >= 1 && month <= 12) {
        normalized = `${m[2]}-${String(month).padStart(2, "0")}`;
      }
    }

    // YYYY/MM/DD, YYYY-MM-DD, YYYY.MM.DD
    if (!normalized) {
      m = cleaned.match(/^(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})$/);
      if (m) {
        const month = Number(m[2]);
        const day = Number(m[3]);
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
          normalized = `${m[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        }
      }
    }

    // DD/MM/YYYY or MM/DD/YYYY (supports /, -, .)
    if (!normalized) {
      m = cleaned.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/);
      if (m) {
        const first = Number(m[1]);
        const second = Number(m[2]);
        let day = 0;
        let month = 0;
        if (first >= 1 && first <= 12 && second > 12 && second <= 31) {
          // Unambiguously MM/DD/YYYY (e.g. 05/31/2028)
          month = first;
          day = second;
        } else if (first > 12 && first <= 31 && second >= 1 && second <= 12) {
          // Unambiguously DD/MM/YYYY (e.g. 31/05/2028)
          day = first;
          month = second;
        } else if (first >= 1 && first <= 12 && second >= 1 && second <= 12) {
          // Ambiguous; default to DD/MM/YYYY
          day = first;
          month = second;
        }
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
          normalized = `${m[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        }
      }
    }

    // MM/YY or MM-YY
    if (!normalized) {
      m = cleaned.match(/^(\d{1,2})[\/\-](\d{2})$/);
      if (m) {
        const month = Number(m[1]);
        if (month >= 1 && month <= 12) {
          normalized = `20${m[2]}-${String(month).padStart(2, "0")}`;
        }
      }
    }

    // Month-Year text e.g. "Jun 2027", "OCT-26"
    if (!normalized) {
      m = cleaned.match(/^([a-zA-Z]{3,9})[\s\-\/]+(\d{2,4})$/);
      if (m) {
        const monthStr = MONTH_NAME_MAP[m[1].toLowerCase()];
        if (monthStr) {
          const year = m[2].length === 2 ? `20${m[2]}` : m[2];
          normalized = `${year}-${monthStr}`;
        }
      }
    }
  }

  if (!normalized) {
    return {
      date: cleaned,
      valid: false,
      isExpired: false,
      isExpiringSoon: false,
      warning: "Unrecognized expiry date format (use YYYY-MM or YYYY-MM-DD)",
    };
  }

  // Evaluate calendar validity and expiration status
  const [yStr, mStr, dStr] = normalized.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    return {
      date: normalized,
      valid: false,
      isExpired: false,
      isExpiringSoon: false,
      warning: "Expiry date out of valid calendar range",
    };
  }

  // For YYYY-MM, treat expiry as end of that month
  const dayNum = dStr ? Number(dStr) : 0;
  const parsedDate = dStr
    ? new Date(Date.UTC(year, month - 1, dayNum, 23, 59, 59))
    : new Date(Date.UTC(year, month, 0, 23, 59, 59));

  if (
    Number.isNaN(parsedDate.getTime()) ||
    (dStr &&
      (parsedDate.getUTCFullYear() !== year ||
        parsedDate.getUTCMonth() !== month - 1 ||
        parsedDate.getUTCDate() !== dayNum))
  ) {
    return {
      date: normalized,
      valid: false,
      isExpired: false,
      isExpiringSoon: false,
      warning: "Invalid expiry date",
    };
  }

  const now = Date.now();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  const isExpired = parsedDate.getTime() < now;
  const isExpiringSoon = !isExpired && parsedDate.getTime() - now <= thirtyDaysMs;

  return {
    date: normalized,
    valid: true,
    isExpired,
    isExpiringSoon,
    warning: isExpired
      ? `Expired medicine date (${normalized})`
      : isExpiringSoon
      ? `Expiring within 30 days (${normalized})`
      : undefined,
  };
}

/**
 * Compute unit purchase price from total line price ONLY when quantity is valid & positive.
 */
export function resolveUnitPurchasePrice(
  purchasePrice: number | "",
  totalLinePrice: number | "",
  quantity: number | ""
): { purchasePrice: number | ""; calculated: boolean } {
  if (purchasePrice !== "" && !Number.isNaN(Number(purchasePrice)) && Number(purchasePrice) >= 0) {
    return { purchasePrice: Number(purchasePrice), calculated: false };
  }
  const total = Number(totalLinePrice);
  const qty = Number(quantity);
  if (
    totalLinePrice !== "" &&
    quantity !== "" &&
    Number.isFinite(total) &&
    Number.isFinite(qty) &&
    total > 0 &&
    qty > 0
  ) {
    return {
      purchasePrice: Number((total / qty).toFixed(2)),
      calculated: true,
    };
  }
  return { purchasePrice: "", calculated: false };
}

const PHARMACOLOGY_CATEGORY_RULES: {
  category: DrugCategory;
  keywords: string[];
  reason: string;
}[] = [
  {
    category: "anti_diabetics",
    keywords: [
      "metformin", "glibenclamide", "glimepiride", "gliclazide", "insulin",
      "sitagliptin", "empagliflozin", "dapagliflozin", "pioglitazone", "diabetic", "diabetes",
    ],
    reason: "Matched antidiabetic agent",
  },
  {
    category: "anti_biotic",
    keywords: [
      "amoxicillin", "amoxiclav", "augmentin", "ampicillin", "azithromycin", "ciprofloxacin",
      "ceftriaxone", "cefixime", "cephalexin", "cefuroxime", "doxycycline", "erythromycin",
      "clarithromycin", "gentamicin", "cloxacillin", "penicillin", "levofloxacin", "trimethoprim",
      "sulfamethoxazole", "cotrimoxazole", "tetracycline", "vancomycin", "antibiotic",
    ],
    reason: "Matched antibacterial / antibiotic agent",
  },
  {
    category: "anti_pain",
    keywords: [
      "paracetamol", "acetaminophen", "ibuprofen", "diclofenac", "naproxen", "aspirin",
      "tramadol", "meloxicam", "indomethacin", "piroxicam", "ketorolac", "celecoxib",
      "mefenamic", "morphine", "analgesic", "pain", "panadol",
    ],
    reason: "Matched analgesic / anti-inflammatory agent",
  },
  {
    category: "anti_protozal",
    keywords: [
      "metronidazole", "tinidazole", "albendazole", "mebendazole", "artemether",
      "lumefantrine", "coartem", "chloroquine", "primaquine", "quinine", "ivermectin",
      "praziquantel", "antiprotozoal", "antimalarial", "antihelminth",
    ],
    reason: "Matched antiprotozoal / antiparasitic agent",
  },
  {
    category: "cv",
    keywords: [
      "amlodipine", "nifedipine", "enalapril", "lisinopril", "losartan", "valsartan",
      "atenolol", "metoprolol", "propranolol", "carvedilol", "furosemide", "hydrochlorothiazide",
      "spironolactone", "atorvastatin", "simvastatin", "rosuvastatin", "clopidogrel", "warfarin",
      "digoxin", "nitroglycerin", "cardio", "antihypertensive",
    ],
    reason: "Matched cardiovascular agent",
  },
  {
    category: "gi",
    keywords: [
      "omeprazole", "pantoprazole", "esomeprazole", "lansoprazole", "rabeprazole",
      "ranitidine", "famotidine", "antacid", "magnesium", "aluminium", "loperamide",
      "ondansetron", "metoclopramide", "domperidone", "hyoscine", "buscopan", "ors",
      "bisacodyl", "lactulose", "simethicone", "gastro",
    ],
    reason: "Matched gastrointestinal agent",
  },
  {
    category: "respiratory_drug",
    keywords: [
      "salbutamol", "albuterol", "budesonide", "beclomethasone", "fluticasone",
      "montelukast", "ipratropium", "theophylline", "cetirizine", "loratadine",
      "desloratadine", "fexofenadine", "chlorpheniramine", "diphenhydramine",
      "bromhexine", "ambroxol", "guaifenesin", "dextromethorphan", "cough", "inhaler",
      "nebulizer", "bronchodilator", "antihistamine",
    ],
    reason: "Matched respiratory / antihistamine agent",
  },
  {
    category: "cns_drugs",
    keywords: [
      "diazepam", "lorazepam", "alprazolam", "clonazepam", "amitriptyline",
      "fluoxetine", "sertraline", "escitalopram", "carbamazepine", "phenytoin",
      "valproate", "phenobarbital", "haloperidol", "risperidone", "olanzapine",
      "gabapentin", "pregabalin", "levetiracetam", "cns",
    ],
    reason: "Matched central nervous system agent",
  },
  {
    category: "hormonal_drug",
    keywords: [
      "prednisolone", "prednisone", "dexamethasone", "methylprednisolone",
      "levothyroxine", "carbimazole", "propylthiouracil", "estradiol", "progesterone",
      "levonorgestrel", "medroxyprogesterone", "oxytocin", "testosterone", "hormone",
      "steroid", "contraceptive",
    ],
    reason: "Matched hormonal / endocrine agent",
  },
  {
    category: "eye_ear_nasal",
    keywords: [
      "eye drop", "eye drops", "ophthalmic", "ear drop", "ear drops", "otic",
      "nasal spray", "nasal drop", "xylometazoline", "oxymetazoline", "timolol",
      "latanoprost", "tetracycline eye", "ciprofloxacin eye", "tobramycin",
    ],
    reason: "Matched eye/ear/nasal preparation",
  },
  {
    category: "dermatology",
    keywords: [
      "clotrimazole", "miconazole", "ketoconazole", "terbinafine", "hydrocortisone",
      "betamethasone", "mometasone", "mupirocin", "fusidic", "silver sulfadiazine",
      "permethrin", "benzyl benzoate", "calamine", "tretinoin", "ointment", "topical",
    ],
    reason: "Matched dermatological / topical agent",
  },
  {
    category: "vitamins_minerals",
    keywords: [
      "vitamin", "multivitamin", "ascorbic", "folic acid", "ferrous", "iron",
      "calcium", "cholecalciferol", "zinc", "b-complex", "b12", "cyanocobalamin",
      "thiamine", "pyridoxine", "omega", "supplement",
    ],
    reason: "Matched vitamin or mineral supplement",
  },
  {
    category: "medical_equipment",
    keywords: [
      "syringe", "needle", "glove", "gloves", "gauze", "bandage", "cannula",
      "catheter", "thermometer", "glucometer", "lancet", "test strip", "stethoscop",
      "bp monitor", "sphygmomanometer", "mask", "cotton", "plaster", "swab", "iv set",
    ],
    reason: "Matched medical equipment / supply",
  },
  {
    category: "cosmetics",
    keywords: [
      "sunscreen", "lotion", "moisturizer", "cleanser", "shampoo", "conditioner",
      "serum", "lip balm", "deodorant", "cosmetic", "beauty", "vaseline",
    ],
    reason: "Matched cosmetic / personal care item",
  },
];

export function suggestCategoryForMedicine(
  input: {
    drugName?: string;
    brandName?: string;
    genericName?: string;
    activeIngredient?: string;
    dosageForm?: string;
    currentCategory?: DrugCategory | "";
  },
  inventory: StockBatch[],
  catalog: CatalogItem[]
): {
  category: DrugCategory | "";
  confidence: ConfidenceLevel;
  reason?: string;
} {
  // 1. Check exact/close match in existing catalog/inventory first (preserves pharmacy's established categorization)
  const searchNames = [
    input.genericName,
    input.drugName,
    input.brandName,
    input.activeIngredient,
  ]
    .map((s) => (s ?? "").trim().toLowerCase())
    .filter((s) => s.length >= 3);

  for (const q of searchNames) {
    const catMatch = catalog.find(
      (c) =>
        c.drugName.trim().toLowerCase() === q ||
        c.genericName.trim().toLowerCase() === q
    );
    if (catMatch && CATEGORY_LABEL_MAP.has(catMatch.category)) {
      return {
        category: catMatch.category,
        confidence: "high",
        reason: `Matched existing catalog item (${catMatch.drugName})`,
      };
    }

    const invMatch = inventory.find(
      (b) =>
        b.category &&
        CATEGORY_LABEL_MAP.has(b.category) &&
        (b.drugName.trim().toLowerCase() === q ||
          (b.genericName && b.genericName.trim().toLowerCase() === q))
    );
    if (invMatch && invMatch.category) {
      return {
        category: invMatch.category,
        confidence: "high",
        reason: `Matched existing stock batch (${invMatch.drugName})`,
      };
    }
  }

  // 2. Match pharmacology & dosage form keywords strictly against the 14 supported DrugCategory options
  const haystack = [
    input.genericName,
    input.activeIngredient,
    input.drugName,
    input.brandName,
    input.dosageForm,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  for (const rule of PHARMACOLOGY_CATEGORY_RULES) {
    const hit = rule.keywords.find((kw) => haystack.includes(kw));
    if (hit) {
      return {
        category: rule.category,
        confidence: input.genericName || input.activeIngredient ? "high" : "medium",
        reason: `${rule.reason} ("${hit}")`,
      };
    }
  }

  // 3. Preserve user/parser category if valid, otherwise leave unassigned with low confidence
  if (input.currentCategory && CATEGORY_LABEL_MAP.has(input.currentCategory)) {
    return {
      category: input.currentCategory,
      confidence: "low",
      reason: "Verify suggested category",
    };
  }

  return {
    category: "",
    confidence: "low",
    reason: "Could not reliably infer category; please select",
  };
}

function normalizeTokens(str: string | undefined): string[] {
  if (!str) return [];
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function tokenSimilarity(a: string | undefined, b: string | undefined): number {
  const ta = normalizeTokens(a);
  const tb = normalizeTokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  let overlap = 0;
  for (const t of ta) {
    if (setB.has(t)) overlap++;
  }
  return overlap / Math.max(ta.length, tb.length);
}

/**
 * Multi-signal match against existing inventory batches & catalog entries.
 * Never overwrites extracted medicine names — returns candidate matches for staff review.
 */
export function findCandidateMatches(
  row: Partial<ScannerMedicineRow>,
  inventory: StockBatch[],
  catalog: CatalogItem[]
): ScannerCandidateMatch[] {
  const candidates: ScannerCandidateMatch[] = [];
  const normBatch = (row.batchNumber ?? "").trim().toUpperCase();
  const normBarcode = (row.barcode ?? "").trim().toLowerCase();
  const rowName = [row.drugName, row.brandName].filter(Boolean).join(" ").trim();
  const rowGeneric = (row.genericName ?? "").trim();
  const rowStrength = (row.strength ?? "").trim().toLowerCase();
  const rowForm = (row.dosageForm ?? "").trim().toLowerCase();

  for (const batch of inventory) {
    let score = 0;
    const reasons: string[] = [];

    if (normBarcode && batch.barcode && batch.barcode.trim().toLowerCase() === normBarcode) {
      score += 55;
      reasons.push("Exact barcode match");
    }

    if (normBatch && batch.batchNumber.trim().toUpperCase() === normBatch) {
      score += 50;
      reasons.push(`Exact batch (${batch.batchNumber})`);
    }

    const catalogCompanion = catalog.find(
      (c) => c.drugName.trim().toLowerCase() === batch.drugName.trim().toLowerCase()
    );

    const nameSim = Math.max(
      tokenSimilarity(rowName, batch.drugName),
      tokenSimilarity(rowName, batch.brandName),
      tokenSimilarity(rowGeneric, batch.genericName ?? catalogCompanion?.genericName)
    );

    if (nameSim >= 0.9) {
      score += 45;
      reasons.push("Exact/near-exact medicine name match");
    } else if (nameSim >= 0.6) {
      score += 30;
      reasons.push("Strong name similarity");
    } else if (nameSim >= 0.4) {
      score += 18;
      reasons.push("Partial name similarity");
    }

    const batchStrength = (batch.strength ?? catalogCompanion?.dosage ?? "").toLowerCase();
    if (rowStrength && batchStrength && batchStrength.includes(rowStrength)) {
      score += 12;
      reasons.push(`Strength match (${row.strength})`);
    }

    const batchForm = (batch.dosageForm ?? batch.drugName).toLowerCase();
    if (rowForm && batchForm.includes(rowForm)) {
      score += 8;
      reasons.push(`Dosage form (${row.dosageForm})`);
    }

    if (score >= 30) {
      candidates.push({
        batchId: batch.id,
        catalogId: catalogCompanion?.id,
        drugName: batch.drugName,
        genericName: batch.genericName ?? catalogCompanion?.genericName,
        brandName: batch.brandName ?? catalogCompanion?.brandName,
        strength: batch.strength ?? catalogCompanion?.dosage,
        dosageForm: batch.dosageForm,
        batchNumber: batch.batchNumber,
        expiryDate: batch.expiryDate ? batch.expiryDate.slice(0, 10) : undefined,
        quantity: batch.quantity,
        unitPrice: batch.unitPrice,
        purchasePrice: batch.purchasePrice ?? catalogCompanion?.purchasePrice,
        category: batch.category ?? catalogCompanion?.category,
        score: Math.min(100, Math.round(score)),
        reasons,
      });
    }
  }

  // Also include catalog-only medicines that have no active batch yet
  for (const cat of catalog) {
    const alreadyViaBatch = candidates.some((c) => c.catalogId === cat.id);
    if (alreadyViaBatch) continue;

    let score = 0;
    const reasons: string[] = [];

    if (normBarcode && cat.barcode && cat.barcode.trim().toLowerCase() === normBarcode) {
      score += 55;
      reasons.push("Catalog barcode match");
    }

    const nameSim = Math.max(
      tokenSimilarity(rowName, cat.drugName),
      tokenSimilarity(rowName, cat.brandName),
      tokenSimilarity(rowGeneric, cat.genericName)
    );
    if (nameSim >= 0.85) {
      score += 45;
      reasons.push("Catalog medicine match");
    } else if (nameSim >= 0.55) {
      score += 28;
      reasons.push("Catalog name similarity");
    }

    if (rowStrength && cat.dosage && cat.dosage.toLowerCase().includes(rowStrength)) {
      score += 10;
      reasons.push(`Strength match (${row.strength})`);
    }

    if (score >= 30) {
      candidates.push({
        catalogId: cat.id,
        drugName: cat.drugName,
        genericName: cat.genericName,
        brandName: cat.brandName,
        strength: cat.dosage,
        quantity: cat.quantity,
        unitPrice: cat.unitPrice,
        purchasePrice: cat.purchasePrice,
        category: cat.category,
        score: Math.min(100, Math.round(score)),
        reasons,
      });
    }
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 6);
}

/**
 * Re-evaluate validation flags, missing fields, expiry warnings, and catalog matches for one row.
 */
export function evaluateScannerRow(
  row: ScannerMedicineRow,
  inventory: StockBatch[],
  catalog: CatalogItem[],
  options?: { recheckMatches?: boolean }
): ScannerMedicineRow {
  const { purchasePrice, calculated } = resolveUnitPurchasePrice(
    row.purchasePrice,
    row.totalLinePrice,
    row.quantity
  );

  const expCheck = normalizeAndValidateExpiry(row.expiryDate);
  const missingFields: string[] = [];
  const warnings: string[] = [];
  const reviewReasons: string[] = [];

  if (!row.drugName.trim()) {
    missingFields.push("Medicine Name");
    reviewReasons.push("Missing medicine name");
  }
  if (!row.category) {
    missingFields.push("Category");
    reviewReasons.push("Category needs selection");
  }
  if (row.quantity === "" || Number.isNaN(Number(row.quantity)) || Number(row.quantity) <= 0) {
    missingFields.push("Quantity");
    reviewReasons.push("Valid positive quantity required");
  }
  if (
    row.sellingPrice === "" ||
    Number.isNaN(Number(row.sellingPrice)) ||
    Number(row.sellingPrice) <= 0
  ) {
    missingFields.push("Selling Price (ETB)");
    reviewReasons.push("Selling price (ETB) missing or invalid");
  }
  if (purchasePrice === "") {
    warnings.push("Purchase Price (ETB) missing");
  }
  if (!row.batchNumber.trim()) {
    missingFields.push("Batch No");
    reviewReasons.push("Batch number missing");
  }
  if (!row.expiryDate.trim()) {
    missingFields.push("Expiry Date");
    reviewReasons.push("Expiry date missing");
  } else if (!expCheck.valid) {
    missingFields.push("Valid Expiry Date");
    reviewReasons.push(expCheck.warning || "Invalid expiry date");
  } else if (expCheck.warning) {
    warnings.push(expCheck.warning);
  }

  let candidateMatches = row.candidateMatches;
  let action = row.action;
  let selectedBatchId = row.selectedBatchId;
  let selectedCatalogId = row.selectedCatalogId;

  if (options?.recheckMatches !== false) {
    candidateMatches = findCandidateMatches(row, inventory, catalog);

    if (action !== "skip") {
      const normBatch = row.batchNumber.trim().toUpperCase();
      const exactBatchCandidate = normBatch
        ? candidateMatches.find(
            (c) => c.batchId && c.batchNumber?.trim().toUpperCase() === normBatch
          )
        : undefined;

      if (exactBatchCandidate && exactBatchCandidate.batchId) {
        selectedBatchId = exactBatchCandidate.batchId;
        selectedCatalogId = exactBatchCandidate.catalogId;
        if (action === "create_new" || action === "new_batch") {
          action = "add_to_batch";
        }
      } else if (selectedBatchId && !candidateMatches.some((c) => c.batchId === selectedBatchId)) {
        selectedBatchId = undefined;
      }

      if (!selectedCatalogId && candidateMatches[0]?.catalogId && candidateMatches[0].score >= 85) {
        selectedCatalogId = candidateMatches[0].catalogId;
      }

      // If existing medicine matches by name/generic with high confidence but different batch -> suggest new_batch
      if (
        !exactBatchCandidate &&
        candidateMatches.length > 0 &&
        candidateMatches[0].score >= 65 &&
        action === "create_new"
      ) {
        action = "new_batch";
        selectedCatalogId = candidateMatches[0].catalogId;
      }
    }
  }

  // Flag duplicate-match ambiguity or low OCR confidence for explicit human confirmation
  const hasMultipleBatches =
    candidateMatches.filter((c) => Boolean(c.batchId)).length > 1;
  if (hasMultipleBatches && action !== "skip" && action !== "create_new") {
    warnings.push("Multiple existing batches matched — verify target batch");
  }

  if (
    row.overallConfidence === "low" &&
    !reviewReasons.includes("Low OCR confidence — verify extracted values")
  ) {
    reviewReasons.push("Low OCR confidence — verify extracted values");
  }

  const selectedCandidate = candidateMatches.find(
    (c) => (selectedBatchId && c.batchId === selectedBatchId) || (selectedCatalogId && c.catalogId === selectedCatalogId)
  );

  if (
    selectedCandidate &&
    action === "add_to_batch" &&
    row.sellingPrice !== "" &&
    selectedCandidate.unitPrice > 0 &&
    Math.abs(Number(row.sellingPrice) - selectedCandidate.unitPrice) > 0.01
  ) {
    warnings.push(
      `Selling price differs from existing (${selectedCandidate.unitPrice} ETB)`
    );
  }

  if (
    selectedCandidate?.expiryDate &&
    expCheck.valid &&
    action === "add_to_batch" &&
    selectedCandidate.expiryDate.slice(0, 7) !== expCheck.date.slice(0, 7)
  ) {
    warnings.push(
      `Scanned expiry (${expCheck.date}) differs from batch (${selectedCandidate.expiryDate.slice(0, 10)}) — consider New Batch or Replace`
    );
  }

  const needsReview =
    action !== "skip" &&
    (missingFields.length > 0 ||
      row.overallConfidence === "low" ||
      expCheck.isExpired);

  return {
    ...row,
    purchasePrice,
    unitPriceCalculated: calculated,
    expiryDate: expCheck.valid ? expCheck.date : row.expiryDate,
    categoryLabel: getCategoryLabel(row.category),
    missingFields,
    warnings,
    needsReview,
    reviewReasons,
    candidateMatches,
    action,
    selectedBatchId,
    selectedCatalogId,
  };
}
