import "server-only";
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import { DRUG_CATEGORIES } from "./categories";
import type { ConfidenceLevel, DrugCategory, ScannerDocumentType } from "./types";

export interface GeminiExtractedRow {
  rawExtractedName: string;
  brandName?: string;
  genericName?: string;
  strength?: string;
  dosageForm?: string;
  activeIngredient?: string;
  manufacturer?: string;
  barcode?: string;
  suggestedCategory?: DrugCategory | "";
  categoryReason?: string;
  purchasePrice?: number | null;
  sellingPrice?: number | null;
  totalLinePrice?: number | null;
  quantity?: number | null;
  batchNumber?: string;
  expiryDate?: string;
  overallConfidence: ConfidenceLevel;
  fieldConfidence: {
    name: ConfidenceLevel;
    category: ConfidenceLevel;
    quantity: ConfidenceLevel;
    price: ConfidenceLevel;
    batchNumber: ConfidenceLevel;
    expiryDate: ConfidenceLevel;
  };
  notes?: string;
}

export interface GeminiPageExtractionResult {
  documentType: ScannerDocumentType;
  rows: GeminiExtractedRow[];
  rawSummaryText: string;
}

const VALID_CATEGORY_VALUES = DRUG_CATEGORIES.map((c) => c.value);

const SYSTEM_INSTRUCTION = `You are a clinical pharmacy inventory extraction assistant for Alem Pharmacy in Ethiopia (currency: ETB).
Analyze the provided medicine document page (which may be a printed supplier list, handwritten sheet, supplier invoice, purchase receipt, or mixed format).
Strict extraction rules:
1. Extract every medicine / medical supply line item accurately.
2. NEVER silently replace or guess over an extracted medicine name—preserve the exact written/printed drug name in rawExtractedName.
3. Separate brandName, genericName, strength (e.g. "500mg", "250mg/5ml"), dosageForm (e.g. "Tablet", "Capsule", "Syrup", "Injection", "Cream"), activeIngredient, manufacturer, and barcode when visible.
4. For pricing in ETB: distinguish purchasePrice (supplier unit cost), sellingPrice (retail unit price), and totalLinePrice (extended line amount). Only report numbers clearly present on the document; return null if not shown.
5. Do NOT invent batch numbers, expiry dates, quantities, or prices that are not visible or clearly illegible—return empty string "" or null and set that field's confidence to "low".
6. Suggest suggestedCategory strictly from one of these exact keys: ${VALID_CATEGORY_VALUES.join(", ")}, or "" if unsure. Never invent a new category.
7. Normalize expiryDate to YYYY-MM or YYYY-MM-DD when unambiguous, otherwise preserve exact text.
8. Classify documentType as one of: printed_list, handwritten, supplier_invoice, purchase_receipt, mixed.`;

const EXTRACTION_SCHEMA = {
  type: "object",
  properties: {
    documentType: {
      type: "string",
      enum: ["printed_list", "handwritten", "supplier_invoice", "purchase_receipt", "mixed"],
    },
    rawSummaryText: {
      type: "string",
      description: "Brief 1-sentence note on document legibility or anomalies.",
    },
    rows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          rawExtractedName: { type: "string" },
          brandName: { type: "string" },
          genericName: { type: "string" },
          strength: { type: "string" },
          dosageForm: { type: "string" },
          activeIngredient: { type: "string" },
          manufacturer: { type: "string" },
          barcode: { type: "string" },
          suggestedCategory: { type: "string" },
          categoryReason: { type: "string" },
          purchasePrice: { type: ["number", "null"] },
          sellingPrice: { type: ["number", "null"] },
          totalLinePrice: { type: ["number", "null"] },
          quantity: { type: ["integer", "null"] },
          batchNumber: { type: "string" },
          expiryDate: { type: "string" },
          overallConfidence: { type: "string", enum: ["high", "medium", "low"] },
          fieldConfidence: {
            type: "object",
            properties: {
              name: { type: "string", enum: ["high", "medium", "low"] },
              category: { type: "string", enum: ["high", "medium", "low"] },
              quantity: { type: "string", enum: ["high", "medium", "low"] },
              price: { type: "string", enum: ["high", "medium", "low"] },
              batchNumber: { type: "string", enum: ["high", "medium", "low"] },
              expiryDate: { type: "string", enum: ["high", "medium", "low"] },
            },
            required: ["name", "category", "quantity", "price", "batchNumber", "expiryDate"],
          },
          notes: { type: "string" },
        },
        required: ["rawExtractedName", "overallConfidence", "fieldConfidence"],
      },
    },
  },
  required: ["documentType", "rows"],
};

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return "";
  const stripped = raw.trim().replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
  if (!stripped || stripped === "undefined" || stripped === "null") return "";
  return stripped;
}

const GEMINI_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GOOGLE_GEMINI_API_KEY",
  "GEMINI_KEY",
  "API_KEY",
  "NEXT_PUBLIC_GEMINI_API_KEY",
] as const;

function readKeyFromRuntimeDotEnv(): string {
  const cwd = process.cwd();
  for (const filename of [".env.local", ".env.production", ".env"]) {
    const filePath = path.join(cwd, filename);
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, "utf8");
      for (const line of content.split(/\r?\n/)) {
        const trimmedLine = line.trim();
        if (!trimmedLine || trimmedLine.startsWith("#")) continue;
        const eqIdx = trimmedLine.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = trimmedLine.slice(0, eqIdx).replace(/^export\s+/, "").trim();
        if (!GEMINI_ENV_KEYS.includes(key as (typeof GEMINI_ENV_KEYS)[number])) continue;
        const value = cleanEnvValue(trimmedLine.slice(eqIdx + 1));
        if (value) return value;
      }
    } catch {
      // Ignore unreadable env files
    }
  }
  return "";
}

export function getConfiguredGeminiApiKey(): string {
  for (const key of GEMINI_ENV_KEYS) {
    const value = cleanEnvValue(process.env[key]);
    if (value) return value;
  }
  return readKeyFromRuntimeDotEnv();
}

export function isGeminiConfigured(): boolean {
  return getConfiguredGeminiApiKey().length > 0;
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new Error("Invalid image data URL provided for document analysis.");
  }
  return {
    mimeType: match[1] || "image/jpeg",
    base64: match[2],
  };
}

function extractCleanJsonText(rawText: string | undefined): string {
  const trimmed = rawText?.trim() ?? "";
  if (!trimmed) return "";
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

const VISION_MODEL_FALLBACK_CHAIN: Array<{
  model: string;
  thinkingLevel?: "low" | "minimal";
  delayBeforeMs: number;
}> = [
  { model: "gemini-4-hydrogen", thinkingLevel: "low", delayBeforeMs: 0 },
  { model: "gemini-helium", thinkingLevel: "low", delayBeforeMs: 400 },
  { model: "gemini-helium", thinkingLevel: "low", delayBeforeMs: 1000 },
  { model: "gemini-3.5-flash-lite", delayBeforeMs: 600 },
];

function isTransientGeminiError(err: unknown): boolean {
  const anyErr = err as { status?: number; code?: string | number; message?: string } | null;
  const status = Number(anyErr?.status ?? anyErr?.code);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = String(anyErr?.message ?? err ?? "").toLowerCase();
  if (/\b(?:429|500|502|503|504)\b/.test(msg)) return true;
  return (
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("unavailable") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("try again later") ||
    msg.includes("temporarily") ||
    msg.includes("timeout") ||
    msg.includes("etimedout") ||
    msg.includes("econnreset")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function analyzeMedicinePageWithGemini(input: {
  imageDataUrl: string;
  fileName: string;
  pageNumber: number;
  embeddedText?: string;
}): Promise<GeminiPageExtractionResult> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY_NOT_CONFIGURED");
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });

  const { mimeType, base64 } = parseDataUrl(input.imageDataUrl);
  const textPromptParts = [
    `Document file: ${input.fileName} (page ${input.pageNumber}).`,
    "Extract every medicine/product row visible on this page into structured JSON.",
  ];
  if (input.embeddedText) {
    textPromptParts.push(`Embedded PDF text hint:\n${input.embeddedText.slice(0, 6000)}`);
  }

  let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;
  let lastError: unknown = null;

  for (const attempt of VISION_MODEL_FALLBACK_CHAIN) {
    if (attempt.delayBeforeMs > 0) {
      await sleep(attempt.delayBeforeMs);
    }
    try {
      interaction = await ai.interactions.create({
        model: attempt.model,
        system_instruction: SYSTEM_INSTRUCTION,
        input: [
          {
            type: "image",
            mime_type: mimeType,
            data: base64,
          },
          {
            type: "text",
            text: textPromptParts.join("\n\n"),
          },
        ],
        ...(attempt.thinkingLevel
          ? { generation_config: { thinking_level: attempt.thinkingLevel } }
          : {}),
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: EXTRACTION_SCHEMA,
        },
        store: false,
      });
      break;
    } catch (err) {
      lastError = err;
      if (!isTransientGeminiError(err)) {
        throw err;
      }
      console.warn(
        `[gemini-scanner] Transient error on ${attempt.model}, retrying/falling back:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  if (!interaction) {
    throw lastError instanceof Error
      ? lastError
      : new Error("Vision OCR service is temporarily busy. Please try again shortly.");
  }

  const rawJson = extractCleanJsonText(interaction.output_text);
  if (!rawJson) {
    throw new Error("Vision OCR returned an empty response.");
  }

  const parsed = JSON.parse(rawJson) as GeminiPageExtractionResult;
  return {
    documentType: parsed.documentType || "unknown",
    rawSummaryText: parsed.rawSummaryText || "",
    rows: Array.isArray(parsed.rows) ? parsed.rows : [],
  };
}
