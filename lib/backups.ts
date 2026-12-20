import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const BACKUP_FORMAT = "alem-pharmacy-backup" as const;
export const SQL_BACKUP_HEADER = "alem-pharmacy-sql-backup" as const;
export const BACKUP_VERSION = 1 as const;
export const MAX_BACKUP_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

export type BackupFileFormat = "sql" | "json";

export type BackupDataTables = {
  catalog_items: Record<string, unknown>[];
  inventory: Record<string, unknown>[];
  prescriptions: Record<string, unknown>[];
  uploaded_prescriptions: Record<string, unknown>[];
  customer_orders: Record<string, unknown>[];
  pharmacy_orders: Record<string, unknown>[];
  completed_sales: Record<string, unknown>[];
  staff_profiles: Record<string, unknown>[];
  audit_logs: Record<string, unknown>[];
};

export type BackupArchive = {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  createdAt: string;
  createdBy: {
    id: string;
    email: string;
    name: string;
  };
  notes?: string;
  source?: "generated" | "uploaded";
  checksum: string;
  counts: Record<keyof BackupDataTables, number>;
  data: BackupDataTables;
};

export type BackupSummary = {
  filename: string;
  fileFormat: BackupFileFormat;
  createdAt: string;
  createdBy: {
    id: string;
    email: string;
    name: string;
  };
  notes?: string;
  source: "generated" | "uploaded";
  sizeBytes: number;
  checksum: string;
  totalRecords: number;
  counts: Record<string, number>;
};

const BACKUP_TABLES: (keyof BackupDataTables)[] = [
  "staff_profiles",
  "catalog_items",
  "inventory",
  "prescriptions",
  "uploaded_prescriptions",
  "customer_orders",
  "pharmacy_orders",
  "completed_sales",
  "audit_logs",
];

const DEFAULT_TABLE_COLUMNS: Record<keyof BackupDataTables, string[]> = {
  staff_profiles: [
    "id",
    "name",
    "email",
    "role",
    "status",
    "joined_at",
    "is_verified",
    "is_active",
    "avatar_url",
  ],
  catalog_items: [
    "id",
    "drug_name",
    "generic_name",
    "dosage",
    "category",
    "is_rx",
    "unit_price",
    "purchase_price",
    "brand_name",
    "active_ingredient",
    "manufacturer",
    "barcode",
    "quantity",
    "in_stock",
    "image_url",
    "created_at",
  ],
  inventory: [
    "id",
    "drug_name",
    "category",
    "batch_number",
    "expiry_date",
    "safety_threshold",
    "unit_price",
    "purchase_price",
    "generic_name",
    "brand_name",
    "strength",
    "dosage_form",
    "active_ingredient",
    "manufacturer",
    "barcode",
    "quantity",
    "quarantined",
    "created_at",
  ],
  prescriptions: [
    "id",
    "patient_name",
    "doctor_name",
    "patient_history",
    "drug_name",
    "batch_id",
    "dosage",
    "prescription_text",
    "conflict_warning",
    "status",
    "rejection_reason",
    "created_at",
    "verified_at",
    "rejected_at",
  ],
  uploaded_prescriptions: [
    "id",
    "file_name",
    "file_url",
    "doctor_name",
    "target_drug_name",
    "patient_notes",
    "status",
    "uploaded_at",
    "user_id",
    "requested_quantity",
  ],
  customer_orders: [
    "id",
    "patient_name",
    "items",
    "is_rx",
    "status",
    "created_at",
    "updated_at",
    "pickup_ready",
    "contact_full_name",
    "contact_phone",
    "contact_email",
    "contact_address",
    "contact_notes",
    "prescription_file_name",
    "prescription_notes",
    "user_id",
    "pharmacist_viewed",
  ],
  pharmacy_orders: [
    "id",
    "patient_name",
    "items",
    "subtotal",
    "tax",
    "total",
    "status",
    "created_by",
    "created_at",
    "received_by",
    "received_at",
    "completed_at",
    "sale_id",
    "pharmacist_viewed",
  ],
  completed_sales: [
    "id",
    "items",
    "subtotal",
    "discount",
    "discount_amount",
    "tax",
    "total",
    "payment_method",
    "amount_tendered",
    "change_due",
    "timestamp",
    "salesperson_id",
    "cashier_id",
  ],
  audit_logs: [
    "id",
    "timestamp",
    "action_type",
    "user_id",
    "user_role",
    "payload_delta",
    "performed_by",
    "table_name",
    "record_id",
  ],
};

function createEmptyTables(): BackupDataTables {
  return {
    catalog_items: [],
    inventory: [],
    prescriptions: [],
    uploaded_prescriptions: [],
    customer_orders: [],
    pharmacy_orders: [],
    completed_sales: [],
    staff_profiles: [],
    audit_logs: [],
  };
}

function buildCounts(data: BackupDataTables): Record<keyof BackupDataTables, number> {
  return {
    catalog_items: data.catalog_items.length,
    inventory: data.inventory.length,
    prescriptions: data.prescriptions.length,
    uploaded_prescriptions: data.uploaded_prescriptions.length,
    customer_orders: data.customer_orders.length,
    pharmacy_orders: data.pharmacy_orders.length,
    completed_sales: data.completed_sales.length,
    staff_profiles: data.staff_profiles.length,
    audit_logs: data.audit_logs.length,
  };
}

export function getBackupsDirectory(): string {
  return path.join(
    process.env.DATA_DIR || path.join(process.cwd(), "data", "uploads"),
    "backups",
  );
}

export function getBackupFileFormat(filename: string): BackupFileFormat {
  return filename.toLowerCase().endsWith(".sql") ? "sql" : "json";
}

export function assertValidBackupFilename(filename: string): string {
  const base = path.basename(filename);
  if (
    base !== filename ||
    base.toLowerCase().endsWith(".meta.json") ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,160}\.(sql|json)$/i.test(base)
  ) {
    throw new Error("Invalid backup filename. Must end with .sql or .json.");
  }
  return base;
}

export function getBackupFilePath(filename: string): string {
  const safeName = assertValidBackupFilename(filename);
  const dir = path.resolve(getBackupsDirectory());
  const resolved = path.resolve(dir, safeName);
  if (!resolved.startsWith(`${dir}${path.sep}`)) {
    throw new Error("Invalid backup path.");
  }
  return resolved;
}

function getBackupMetaFilePath(filename: string): string {
  const safeName = assertValidBackupFilename(filename);
  const dir = path.resolve(getBackupsDirectory());
  const resolved = path.resolve(dir, `${safeName}.meta.json`);
  if (!resolved.startsWith(`${dir}${path.sep}`)) {
    throw new Error("Invalid backup metadata path.");
  }
  return resolved;
}

export function decodeSqlBuffer(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le").replace(/^\uFEFF/, "");
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buffer.length - 2 - ((buffer.length - 2) % 2));
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    return swapped.toString("utf16le").replace(/^\uFEFF/, "");
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    return buffer.subarray(3).toString("utf8");
  }
  // Heuristic for un-BOMmed UTF-16LE (common from PowerShell / Windows tools)
  if (buffer.length >= 8 && buffer.length % 2 === 0) {
    const sampleLen = Math.min(buffer.length, 64);
    let oddNulls = 0;
    let evenNonNulls = 0;
    for (let i = 0; i < sampleLen; i += 2) {
      if (buffer[i] !== 0) evenNonNulls += 1;
      if (buffer[i + 1] === 0) oddNulls += 1;
    }
    if (evenNonNulls >= sampleLen / 4 && oddNulls >= sampleLen / 4) {
      return buffer.toString("utf16le").replace(/^\uFEFF/, "");
    }
  }
  return buffer.toString("utf8").replace(/^\uFEFF/, "");
}

export function computeBackupChecksum(data: BackupDataTables): string {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

function computeTextChecksum(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function toSerializable<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function sanitizeCommentValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function escapeSqlString(value: string): string {
  if (value.includes("\0")) {
    value = value.replace(/\0/g, "");
  }
  if (/[\n\r\t\\]/.test(value)) {
    const escaped = value
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "''")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\t/g, "\\t");
    return `E'${escaped}'`;
  }
  return `'${value.replace(/'/g, "''")}'`;
}

function formatSqlValue(
  table: keyof BackupDataTables,
  column: string,
  value: unknown,
): string {
  if (value === null || value === undefined) {
    return "NULL";
  }

  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }

  if (
    (table === "prescriptions" && column === "patient_history") ||
    (table === "customer_orders" && column === "items")
  ) {
    const items = Array.isArray(value) ? value.map(String) : [];
    if (items.length === 0) {
      return "ARRAY[]::text[]";
    }
    return `ARRAY[${items.map(escapeSqlString).join(", ")}]::text[]`;
  }

  if (
    (table === "pharmacy_orders" && column === "items") ||
    (table === "completed_sales" && (column === "items" || column === "discount"))
  ) {
    return `${escapeSqlString(JSON.stringify(value))}::jsonb`;
  }

  if (
    (table === "audit_logs" &&
      (column === "performed_by" || column === "record_id")) &&
    typeof value === "string"
  ) {
    return isUuid(value) ? `${escapeSqlString(value)}::uuid` : "NULL";
  }

  return escapeSqlString(String(value));
}

function renderSqlBackup(archive: BackupArchive): string {
  const lines: string[] = [
    "-- Alem Pharmacy SQL Backup",
    `-- Format: ${SQL_BACKUP_HEADER} v${BACKUP_VERSION}`,
    `-- CreatedAt: ${sanitizeCommentValue(archive.createdAt)}`,
    `-- CreatedById: ${sanitizeCommentValue(archive.createdBy.id)}`,
    `-- CreatedByEmail: ${sanitizeCommentValue(archive.createdBy.email)}`,
    `-- CreatedByName: ${sanitizeCommentValue(archive.createdBy.name)}`,
    `-- Source: ${archive.source ?? "generated"}`,
  ];
  if (archive.notes) {
    lines.push(`-- Notes: ${sanitizeCommentValue(archive.notes)}`);
  }
  lines.push(`-- DataChecksum: ${archive.checksum}`);
  lines.push("");
  lines.push("BEGIN;");
  lines.push("");

  for (const table of BACKUP_TABLES) {
    const rows = archive.data[table];
    if (!rows.length) continue;
    const cols = DEFAULT_TABLE_COLUMNS[table];
    const quotedCols = cols.map((c) => `"${c}"`).join(", ");

    lines.push(`-- Table: ${table} (${rows.length} rows)`);
    for (const row of rows) {
      const valuesSql = cols
        .map((col) => formatSqlValue(table, col, row[col]))
        .join(", ");

      if (table === "staff_profiles" || table === "audit_logs") {
        lines.push(
          `INSERT INTO "public"."${table}" (${quotedCols}) VALUES (${valuesSql}) ON CONFLICT ("id") DO NOTHING;`,
        );
      } else {
        const updateCols = cols
          .filter((c) => c !== "id" && c !== "created_at")
          .map((c) => `"${c}" = EXCLUDED."${c}"`)
          .join(", ");
        lines.push(
          `INSERT INTO "public"."${table}" (${quotedCols}) VALUES (${valuesSql}) ON CONFLICT ("id") DO UPDATE SET ${updateCols};`,
        );
      }
    }
    lines.push("");
  }

  lines.push("COMMIT;");
  lines.push("");
  return lines.join("\n");
}

function stripIdentifierQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  return trimmed;
}

function unescapeCopyField(raw: string): string | null {
  if (raw === "\\N") return null;
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    i += 1;
    switch (next) {
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "v":
        out += "\v";
        break;
      case "\\":
        out += "\\";
        break;
      default:
        out += next;
    }
  }
  return out;
}

function splitSqlStatements(sqlWithoutCopyBlocks: string): string[] {
  const statements: string[] = [];
  const chunks: string[] = [];
  let chunkStart = 0;
  let i = 0;
  const len = sqlWithoutCopyBlocks.length;

  const flushChunk = (end: number) => {
    if (end > chunkStart) {
      chunks.push(sqlWithoutCopyBlocks.slice(chunkStart, end));
    }
  };

  while (i < len) {
    const ch = sqlWithoutCopyBlocks[i];
    const next = i + 1 < len ? sqlWithoutCopyBlocks[i + 1] : "";

    // Line comment
    if (ch === "-" && next === "-") {
      flushChunk(i);
      const nl = sqlWithoutCopyBlocks.indexOf("\n", i + 2);
      i = nl === -1 ? len : nl + 1;
      chunks.push(" ");
      chunkStart = i;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      flushChunk(i);
      const closeIdx = sqlWithoutCopyBlocks.indexOf("*/", i + 2);
      i = closeIdx === -1 ? len : closeIdx + 2;
      chunks.push(" ");
      chunkStart = i;
      continue;
    }

    // E'...'
    if ((ch === "E" || ch === "e") && next === "'") {
      i += 2;
      while (i < len) {
        const c = sqlWithoutCopyBlocks[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "'") {
          if (i + 1 < len && sqlWithoutCopyBlocks[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // '...'
    if (ch === "'") {
      i += 1;
      while (i < len) {
        const closeQuote = sqlWithoutCopyBlocks.indexOf("'", i);
        if (closeQuote === -1) {
          i = len;
          break;
        }
        if (closeQuote + 1 < len && sqlWithoutCopyBlocks[closeQuote + 1] === "'") {
          i = closeQuote + 2;
          continue;
        }
        i = closeQuote + 1;
        break;
      }
      continue;
    }

    // "..."
    if (ch === '"') {
      i += 1;
      while (i < len) {
        const closeQuote = sqlWithoutCopyBlocks.indexOf('"', i);
        if (closeQuote === -1) {
          i = len;
          break;
        }
        if (closeQuote + 1 < len && sqlWithoutCopyBlocks[closeQuote + 1] === '"') {
          i = closeQuote + 2;
          continue;
        }
        i = closeQuote + 1;
        break;
      }
      continue;
    }

    // Dollar-quoted string $tag$...$tag$
    if (ch === "$") {
      const tagMatch = sqlWithoutCopyBlocks
        .slice(i, Math.min(len, i + 64))
        .match(/^\$([a-zA-Z0-9_]*)\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        const endIdx = sqlWithoutCopyBlocks.indexOf(tag, i + tag.length);
        if (endIdx !== -1) {
          i = endIdx + tag.length;
          continue;
        }
      }
    }

    if (ch === ";") {
      flushChunk(i);
      const stmt = (chunks.length <= 1 ? (chunks[0] ?? "") : chunks.join("")).trim();
      if (stmt) {
        statements.push(stmt);
      }
      chunks.length = 0;
      i += 1;
      chunkStart = i;
      continue;
    }

    i += 1;
  }

  flushChunk(len);
  const tail = (chunks.length <= 1 ? (chunks[0] ?? "") : chunks.join("")).trim();
  if (tail) {
    statements.push(tail);
  }
  return statements;
}

function parseSqlValueExpression(
  input: string,
  startIndex: number,
  depth = 0,
): { value: unknown; nextIndex: number } {
  const len = input.length;
  let i = startIndex;
  while (i < len && /\s/.test(input[i])) i += 1;

  const skipTypeCast = (idx: number): number => {
    let k = idx;
    while (k < len && /\s/.test(input[k])) k += 1;
    while (k + 1 < len && input[k] === ":" && input[k + 1] === ":") {
      k += 2;
      while (k < len && !/[,)]/.test(input[k])) {
        if (input[k] === "(") {
          const close = input.indexOf(")", k + 1);
          k = close === -1 ? len : close + 1;
          continue;
        }
        k += 1;
      }
      while (k < len && /\s/.test(input[k])) k += 1;
    }
    return k;
  };

  if (i >= len) {
    return { value: null, nextIndex: i };
  }

  // E'...'
  if ((input[i] === "E" || input[i] === "e") && input[i + 1] === "'") {
    i += 2;
    const parts: string[] = [];
    let segStart = i;
    while (i < len) {
      const c = input[i];
      if (c === "\\" && i + 1 < len) {
        if (i > segStart) parts.push(input.slice(segStart, i));
        const next = input[i + 1];
        i += 2;
        segStart = i;
        switch (next) {
          case "n":
            parts.push("\n");
            break;
          case "r":
            parts.push("\r");
            break;
          case "t":
            parts.push("\t");
            break;
          case "b":
            parts.push("\b");
            break;
          case "f":
            parts.push("\f");
            break;
          default:
            parts.push(next);
        }
        continue;
      }
      if (c === "'") {
        if (i > segStart) parts.push(input.slice(segStart, i));
        if (i + 1 < len && input[i + 1] === "'") {
          parts.push("'");
          i += 2;
          segStart = i;
          continue;
        }
        i += 1;
        break;
      }
      i += 1;
    }
    return { value: parts.join(""), nextIndex: skipTypeCast(i) };
  }

  // '...'
  if (input[i] === "'") {
    i += 1;
    const parts: string[] = [];
    while (i < len) {
      const closeIdx = input.indexOf("'", i);
      if (closeIdx === -1) {
        parts.push(input.slice(i));
        i = len;
        break;
      }
      parts.push(input.slice(i, closeIdx));
      if (closeIdx + 1 < len && input[closeIdx + 1] === "'") {
        parts.push("'");
        i = closeIdx + 2;
        continue;
      }
      i = closeIdx + 1;
      break;
    }
    return { value: parts.join(""), nextIndex: skipTypeCast(i) };
  }

  // $tag$...$tag$
  if (input[i] === "$") {
    const tagMatch = input.slice(i, Math.min(len, i + 64)).match(/^\$([a-zA-Z0-9_]*)\$/);
    if (tagMatch) {
      const tag = tagMatch[0];
      const endIdx = input.indexOf(tag, i + tag.length);
      if (endIdx !== -1) {
        const str = input.slice(i + tag.length, endIdx);
        return {
          value: str,
          nextIndex: skipTypeCast(endIdx + tag.length),
        };
      }
    }
  }

  // ARRAY[...]
  if (depth < 16 && /^ARRAY\s*\[/i.test(input.slice(i, Math.min(len, i + 12)))) {
    const bracketPos = input.indexOf("[", i);
    let k = bracketPos + 1;
    const arr: unknown[] = [];
    while (k < len) {
      while (k < len && /\s/.test(input[k])) k += 1;
      if (k >= len || input[k] === "]") {
        if (k < len) k += 1;
        break;
      }
      const prevK = k;
      const parsed = parseSqlValueExpression(input, k, depth + 1);
      arr.push(parsed.value);
      k = parsed.nextIndex > prevK ? parsed.nextIndex : prevK + 1;
      while (k < len && /\s/.test(input[k])) k += 1;
      if (input[k] === ",") {
        k += 1;
      } else if (input[k] === "]") {
        k += 1;
        break;
      } else {
        break;
      }
    }
    return { value: arr, nextIndex: skipTypeCast(k) };
  }

  // Bare token, number, boolean, NULL, or function call like now() / CAST(...)
  const tokenStart = i;
  let parenDepth = 0;
  while (i < len) {
    const c = input[i];
    if (c === "'") {
      i += 1;
      while (i < len) {
        const q = input.indexOf("'", i);
        if (q === -1) {
          i = len;
          break;
        }
        if (q + 1 < len && input[q + 1] === "'") {
          i = q + 2;
          continue;
        }
        i = q + 1;
        break;
      }
      continue;
    }
    if (c === "(") {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (c === ")") {
      if (parenDepth === 0) break;
      parenDepth -= 1;
      i += 1;
      continue;
    }
    if (c === "," && parenDepth === 0) break;
    if (c === ":" && input[i + 1] === ":" && parenDepth === 0) break;
    i += 1;
  }
  const rawToken = input.slice(tokenStart, i).trim();
  const nextIndex = skipTypeCast(i);
  const upper = rawToken.toUpperCase();
  if (upper === "NULL" || upper === "DEFAULT" || rawToken === "") {
    return { value: null, nextIndex };
  }
  if (upper === "TRUE") return { value: true, nextIndex };
  if (upper === "FALSE") return { value: false, nextIndex };
  if (/^-?\d+(\.\d+)?$/.test(rawToken)) {
    return { value: Number(rawToken), nextIndex };
  }
  return { value: rawToken, nextIndex };
}

function parseValuesTuples(valuesClause: string): unknown[][] {
  const rows: unknown[][] = [];
  let i = 0;
  const len = valuesClause.length;

  while (i < len) {
    while (i < len && /[\s,]/.test(valuesClause[i])) i += 1;
    if (i >= len) break;
    if (valuesClause[i] !== "(") break;
    i += 1;

    const tuple: unknown[] = [];
    while (i < len) {
      while (i < len && /\s/.test(valuesClause[i])) i += 1;
      if (i >= len) break;
      if (valuesClause[i] === ")") {
        i += 1;
        break;
      }
      const prevI = i;
      const parsed = parseSqlValueExpression(valuesClause, i);
      tuple.push(parsed.value);
      i = parsed.nextIndex > prevI ? parsed.nextIndex : prevI + 1;
      while (i < len && /\s/.test(valuesClause[i])) i += 1;
      if (valuesClause[i] === ",") {
        i += 1;
      } else if (valuesClause[i] === ")") {
        i += 1;
        break;
      } else {
        break;
      }
    }
    rows.push(tuple);
  }

  return rows;
}

function parsePgArrayString(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map(String);
  }
  if (typeof raw !== "string") {
    return [];
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "{}") return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // Fall through to Postgres {} parser
    }
  }
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return [trimmed];
  }
  const inner = trimmed.slice(1, -1);
  const result: string[] = [];
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === '"') {
      i += 1;
      let val = "";
      while (i < inner.length) {
        if (inner[i] === "\\" && i + 1 < inner.length) {
          val += inner[i + 1];
          i += 2;
          continue;
        }
        if (inner[i] === '"') {
          i += 1;
          break;
        }
        val += inner[i];
        i += 1;
      }
      result.push(val);
      if (inner[i] === ",") i += 1;
    } else {
      const comma = inner.indexOf(",", i);
      const token =
        comma === -1 ? inner.slice(i) : inner.slice(i, comma);
      if (token.toUpperCase() !== "NULL") {
        result.push(token);
      }
      if (comma === -1) break;
      i = comma + 1;
    }
  }
  return result;
}

function parseBoolValue(raw: unknown, defaultVal = false): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true" || lower === "t" || lower === "1" || lower === "yes") {
      return true;
    }
    if (lower === "false" || lower === "f" || lower === "0" || lower === "no") {
      return false;
    }
  }
  return defaultVal;
}

function parseJsonValue(raw: unknown, fallback: unknown): unknown {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    try {
      return JSON.parse(trimmed);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function normalizeRowForTable(
  table: keyof BackupDataTables,
  rawRow: Record<string, unknown>,
): Record<string, unknown> {
  const row = { ...rawRow };

  if (table === "staff_profiles") {
    row.is_verified = parseBoolValue(row.is_verified, false);
    row.is_active = row.is_active === null || row.is_active === undefined ? true : parseBoolValue(row.is_active, true);
  } else if (table === "catalog_items") {
    row.is_rx = parseBoolValue(row.is_rx, false);
    row.in_stock = row.in_stock === null || row.in_stock === undefined ? true : parseBoolValue(row.in_stock, true);
    row.unit_price = Number(row.unit_price ?? 0);
    row.quantity = Number(row.quantity ?? 0);
  } else if (table === "inventory") {
    row.safety_threshold = Number(row.safety_threshold ?? 50);
    row.unit_price = Number(row.unit_price ?? 0);
    row.quantity = Number(row.quantity ?? 0);
    row.quarantined = parseBoolValue(row.quarantined, false);
  } else if (table === "prescriptions") {
    row.patient_history = parsePgArrayString(row.patient_history);
  } else if (table === "uploaded_prescriptions") {
    row.requested_quantity = Number(row.requested_quantity ?? 1);
  } else if (table === "customer_orders") {
    row.items = parsePgArrayString(row.items);
    row.is_rx = parseBoolValue(row.is_rx, false);
    row.pickup_ready = parseBoolValue(row.pickup_ready, false);
    row.pharmacist_viewed = parseBoolValue(row.pharmacist_viewed, false);
  } else if (table === "pharmacy_orders") {
    row.items = parseJsonValue(row.items, []);
    row.subtotal = Number(row.subtotal ?? 0);
    row.tax = Number(row.tax ?? 0);
    row.total = Number(row.total ?? 0);
    row.pharmacist_viewed = parseBoolValue(row.pharmacist_viewed, false);
  } else if (table === "completed_sales") {
    row.items = parseJsonValue(row.items, []);
    row.discount = parseJsonValue(row.discount, null);
    row.subtotal = Number(row.subtotal ?? 0);
    row.discount_amount = Number(row.discount_amount ?? 0);
    row.tax = Number(row.tax ?? 0);
    row.total = Number(row.total ?? 0);
    row.amount_tendered = Number(row.amount_tendered ?? 0);
    row.change_due = Number(row.change_due ?? 0);
  }

  return row;
}

function extractSqlHeaderMetadataFromLines(lines: string[]): Record<string, string> {
  const headerMeta: Record<string, string> = {};
  for (let i = 0; i < lines.length && i < 40; i += 1) {
    const line = lines[i].trimEnd();
    const match = line.match(/^--\s*([A-Za-z0-9_]+):\s*(.*)$/);
    if (match) {
      headerMeta[match[1].toLowerCase()] = match[2].trim();
    }
  }
  return headerMeta;
}

function extractSqlHeaderMetadata(normalizedSql: string): Record<string, string> {
  const lines: string[] = [];
  let pos = 0;
  for (let lineIdx = 0; lineIdx < 40 && pos < normalizedSql.length; lineIdx += 1) {
    const nl = normalizedSql.indexOf("\n", pos);
    lines.push(nl === -1 ? normalizedSql.slice(pos) : normalizedSql.slice(pos, nl));
    if (nl === -1) break;
    pos = nl + 1;
  }
  return extractSqlHeaderMetadataFromLines(lines);
}

type IncrementalStatementMode =
  | "normal"
  | "single_quote"
  | "e_string"
  | "double_quote"
  | "block_comment"
  | "dollar_quote";

type IncrementalStatementState = {
  mode: IncrementalStatementMode;
  dollarTag: string;
  chunks: string[];
  bufferedChars: number;
};

function createIncrementalStatementState(): IncrementalStatementState {
  return {
    mode: "normal",
    dollarTag: "",
    chunks: [],
    bufferedChars: 0,
  };
}

function resetIncrementalStatementState(state: IncrementalStatementState): void {
  state.mode = "normal";
  state.dollarTag = "";
  state.chunks.length = 0;
  state.bufferedChars = 0;
}

function pushStatementChunk(state: IncrementalStatementState, text: string): void {
  if (!text) return;
  state.bufferedChars += text.length;
  if (state.bufferedChars > MAX_BACKUP_UPLOAD_BYTES + 64 * 1024) {
    throw new Error("Backup .sql file statement exceeds the 25 MB limit.");
  }
  state.chunks.push(text);
}

function feedSqlLineToStatements(
  lineWithNewline: string,
  state: IncrementalStatementState,
  onStatement: (stmt: string) => void,
): void {
  const len = lineWithNewline.length;
  let i = 0;
  let segStart = 0;

  const flushSeg = (end: number) => {
    if (end > segStart) {
      pushStatementChunk(state, lineWithNewline.slice(segStart, end));
    }
  };

  while (i < len) {
    if (state.mode === "block_comment") {
      const closeIdx = lineWithNewline.indexOf("*/", i);
      if (closeIdx === -1) {
        segStart = len;
        break;
      }
      i = closeIdx + 2;
      pushStatementChunk(state, " ");
      state.mode = "normal";
      segStart = i;
      continue;
    }

    if (state.mode === "single_quote") {
      const closeIdx = lineWithNewline.indexOf("'", i);
      if (closeIdx === -1) {
        flushSeg(len);
        segStart = len;
        break;
      }
      if (closeIdx + 1 < len && lineWithNewline[closeIdx + 1] === "'") {
        i = closeIdx + 2;
        continue;
      }
      state.mode = "normal";
      i = closeIdx + 1;
      continue;
    }

    if (state.mode === "e_string") {
      const ch = lineWithNewline[i];
      if (ch === "\\") {
        if (i + 1 < len) {
          i += 2;
          continue;
        }
        // Trailing backslash at end of chunk (edge case)
        i += 1;
        continue;
      }
      if (ch === "'") {
        if (i + 1 < len && lineWithNewline[i + 1] === "'") {
          i += 2;
          continue;
        }
        state.mode = "normal";
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (state.mode === "double_quote") {
      const closeIdx = lineWithNewline.indexOf('"', i);
      if (closeIdx === -1) {
        flushSeg(len);
        segStart = len;
        break;
      }
      if (closeIdx + 1 < len && lineWithNewline[closeIdx + 1] === '"') {
        i = closeIdx + 2;
        continue;
      }
      state.mode = "normal";
      i = closeIdx + 1;
      continue;
    }

    if (state.mode === "dollar_quote") {
      const endIdx = lineWithNewline.indexOf(state.dollarTag, i);
      if (endIdx === -1) {
        flushSeg(len);
        segStart = len;
        break;
      }
      i = endIdx + state.dollarTag.length;
      state.mode = "normal";
      state.dollarTag = "";
      continue;
    }

    // Normal mode
    const ch = lineWithNewline[i];
    const next = i + 1 < len ? lineWithNewline[i + 1] : "";

    if (ch === "-" && next === "-") {
      flushSeg(i);
      pushStatementChunk(state, "\n");
      segStart = len;
      break;
    }

    if (ch === "/" && next === "*") {
      flushSeg(i);
      state.mode = "block_comment";
      i += 2;
      segStart = i;
      continue;
    }

    if ((ch === "E" || ch === "e") && next === "'") {
      state.mode = "e_string";
      i += 2;
      continue;
    }

    if (ch === "'") {
      state.mode = "single_quote";
      i += 1;
      continue;
    }

    if (ch === '"') {
      state.mode = "double_quote";
      i += 1;
      continue;
    }

    if (ch === "$") {
      const tagMatch = lineWithNewline
        .slice(i, Math.min(len, i + 64))
        .match(/^\$([a-zA-Z0-9_]*)\$/);
      if (tagMatch) {
        state.dollarTag = tagMatch[0];
        state.mode = "dollar_quote";
        i += state.dollarTag.length;
        continue;
      }
    }

    if (ch === ";") {
      flushSeg(i);
      const stmt = (
        state.chunks.length <= 1
          ? (state.chunks[0] ?? "")
          : state.chunks.join("")
      ).trim();
      resetIncrementalStatementState(state);
      if (stmt) {
        onStatement(stmt);
      }
      i += 1;
      segStart = i;
      continue;
    }

    i += 1;
  }

  flushSeg(len);
}

function flushIncrementalStatementState(
  state: IncrementalStatementState,
  onStatement: (stmt: string) => void,
): void {
  const tail = (
    state.chunks.length <= 1 ? (state.chunks[0] ?? "") : state.chunks.join("")
  ).trim();
  resetIncrementalStatementState(state);
  if (tail) {
    onStatement(tail);
  }
}

function countInsertTupleRows(valuesClause: string): number {
  let count = 0;
  let i = 0;
  const len = valuesClause.length;
  while (i < len) {
    while (i < len && /[\s,]/.test(valuesClause[i])) i += 1;
    if (i >= len || valuesClause[i] !== "(") break;
    count += 1;
    i += 1;
    let depth = 1;
    while (i < len && depth > 0) {
      const ch = valuesClause[i];
      if (ch === "'") {
        i += 1;
        while (i < len) {
          if (valuesClause[i] === "\\" && i > 0 && (valuesClause[i - 1] === "E" || valuesClause[i - 1] === "e")) {
            i += 2;
            continue;
          }
          const q = valuesClause.indexOf("'", i);
          if (q === -1) {
            i = len;
            break;
          }
          if (q + 1 < len && valuesClause[q + 1] === "'") {
            i = q + 2;
            continue;
          }
          i = q + 1;
          break;
        }
        continue;
      }
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      i += 1;
    }
  }
  return count;
}

type DetectedTextEncoding = {
  encoding: "utf8" | "utf16le" | "utf16be";
  skipBytes: number;
};

async function detectFileTextEncoding(filepath: string): Promise<DetectedTextEncoding> {
  const fileStat = await stat(filepath);
  const fh = await open(filepath, "r");
  try {
    const sample = Buffer.allocUnsafe(64);
    const { bytesRead } = await fh.read(sample, 0, 64, 0);
    const buf = sample.subarray(0, bytesRead);

    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      return { encoding: "utf16le", skipBytes: 2 };
    }
    if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      return { encoding: "utf16be", skipBytes: 2 };
    }
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      return { encoding: "utf8", skipBytes: 3 };
    }
    if (buf.length >= 8 && fileStat.size % 2 === 0) {
      let oddNulls = 0;
      let evenNonNulls = 0;
      for (let i = 0; i < buf.length - (buf.length % 2); i += 2) {
        if (buf[i] !== 0) evenNonNulls += 1;
        if (buf[i + 1] === 0) oddNulls += 1;
      }
      if (evenNonNulls >= buf.length / 4 && oddNulls >= buf.length / 4) {
        return { encoding: "utf16le", skipBytes: 0 };
      }
    }
    return { encoding: "utf8", skipBytes: 0 };
  } finally {
    await fh.close();
  }
}

async function normalizeSqlFileToCleanUtf8(
  sourcePath: string,
  destPath: string,
): Promise<{ path: string; converted: boolean }> {
  const detected = await detectFileTextEncoding(sourcePath);
  if (detected.encoding === "utf8" && detected.skipBytes === 0) {
    return { path: sourcePath, converted: false };
  }

  let isFirstChunk = true;
  let leftoverByte: number | null = null;
  const decoder = new Transform({
    transform(chunk: Buffer, _enc, callback) {
      try {
        if (detected.encoding === "utf8") {
          let str = chunk.toString("utf8");
          if (isFirstChunk) {
            isFirstChunk = false;
            str = str.replace(/^\uFEFF/, "");
          }
          if (str.includes("\0")) {
            callback(new Error("Backup .sql file cannot contain binary null bytes."));
            return;
          }
          callback(null, Buffer.from(str, "utf8"));
          return;
        }

        let buf = chunk;
        if (leftoverByte !== null) {
          buf = Buffer.concat([Buffer.from([leftoverByte]), chunk]);
          leftoverByte = null;
        }
        if (buf.length % 2 === 1) {
          leftoverByte = buf[buf.length - 1];
          buf = buf.subarray(0, buf.length - 1);
        }
        if (buf.length === 0) {
          callback();
          return;
        }

        let work = buf;
        if (detected.encoding === "utf16be") {
          work = Buffer.allocUnsafe(buf.length);
          for (let i = 0; i < buf.length; i += 2) {
            work[i] = buf[i + 1];
            work[i + 1] = buf[i];
          }
        }

        let str = work.toString("utf16le");
        if (isFirstChunk) {
          isFirstChunk = false;
          str = str.replace(/^\uFEFF/, "");
        }
        if (str.includes("\0")) {
          callback(new Error("Backup .sql file cannot contain binary null bytes."));
          return;
        }
        callback(null, Buffer.from(str, "utf8"));
      } catch (err) {
        callback(err instanceof Error ? err : new Error("Failed to decode SQL backup text."));
      }
    },
  });

  await pipeline(
    createReadStream(sourcePath, {
      start: detected.skipBytes,
      highWaterMark: 64 * 1024,
    }),
    decoder,
    createWriteStream(destPath),
  );

  return { path: destPath, converted: true };
}

export async function inspectSqlFileSummaryStream(
  filepath: string,
  options?: {
    sourceOverride?: "generated" | "uploaded";
    notesOverride?: string;
    actorEmail?: string;
    actorName?: string;
  },
): Promise<Omit<BackupSummary, "filename" | "sizeBytes"> & { isAlemSqlHeader: boolean }> {
  const detected = await detectFileTextEncoding(filepath);
  let scanPath = filepath;
  let tempUtf8Path: string | null = null;

  if (detected.encoding !== "utf8" || detected.skipBytes > 0) {
    tempUtf8Path = `${filepath}.${randomUUID()}.utf8.tmp`;
    await normalizeSqlFileToCleanUtf8(filepath, tempUtf8Path);
    scanPath = tempUtf8Path;
  }

  try {
    const hash = createHash("sha256");
    let firstHashChunk = true;
    const stream = createReadStream(scanPath, {
      encoding: "utf8",
      highWaterMark: 64 * 1024,
    });
    stream.on("data", (chunk: string | Buffer) => {
      let text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (firstHashChunk) {
        firstHashChunk = false;
        if (text.charCodeAt(0) === 0xfeff) {
          text = text.slice(1);
        }
      }
      hash.update(text, "utf8");
    });

    const rl = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });

    const headerLines: string[] = [];
    const tableSet = new Set<string>(BACKUP_TABLES);
    const counts: Record<keyof BackupDataTables, number> = {
      catalog_items: 0,
      inventory: 0,
      prescriptions: 0,
      uploaded_prescriptions: 0,
      customer_orders: 0,
      pharmacy_orders: 0,
      completed_sales: 0,
      staff_profiles: 0,
      audit_logs: 0,
    };

    let recognizedTableStatements = 0;
    let inCopyBlock = false;
    let copyTableName: keyof BackupDataTables | null = null;
    const stmtState = createIncrementalStatementState();

    const handleStatement = (stmt: string) => {
      if (!/^INSERT\s+/i.test(stmt)) return;
      const insertMatch = stmt.match(
        /^INSERT\s+INTO\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]+)\))?\s+VALUES\s*([\s\S]+?)(?:\s+ON\s+CONFLICT[\s\S]*)?$/i,
      );
      if (!insertMatch) return;
      const tableName = stripIdentifierQuotes(insertMatch[1]);
      if (!tableSet.has(tableName)) return;
      recognizedTableStatements += 1;
      counts[tableName as keyof BackupDataTables] += countInsertTupleRows(insertMatch[3]);
    };

    let lineIdx = 0;
    for await (const rawLine of rl) {
      if (rawLine.includes("\0")) {
        rl.close();
        stream.destroy();
        throw new Error("Backup .sql file cannot contain binary null bytes.");
      }

      const line =
        lineIdx === 0 && rawLine.charCodeAt(0) === 0xfeff
          ? rawLine.slice(1)
          : rawLine;
      if (lineIdx < 40) {
        headerLines.push(line);
      }
      lineIdx += 1;

      if (inCopyBlock) {
        if (line.trim() === "\\.") {
          inCopyBlock = false;
          copyTableName = null;
        } else if (copyTableName !== null && line !== "") {
          counts[copyTableName] += 1;
        }
        continue;
      }

      if (/^\s*\\(restrict|unrestrict|connect)\b/i.test(line)) {
        continue;
      }

      const copyMatch = line.match(
        /^\s*COPY\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin\s*;\s*$/i,
      );
      if (copyMatch) {
        flushIncrementalStatementState(stmtState, handleStatement);
        const tableName = stripIdentifierQuotes(copyMatch[1]);
        const isSupportedTable = tableSet.has(tableName);
        if (isSupportedTable) {
          recognizedTableStatements += 1;
          copyTableName = tableName as keyof BackupDataTables;
        } else {
          copyTableName = null;
        }
        inCopyBlock = true;
        continue;
      }

      feedSqlLineToStatements(`${line}\n`, stmtState, handleStatement);
    }

    flushIncrementalStatementState(stmtState, handleStatement);

    const headerMeta = extractSqlHeaderMetadataFromLines(headerLines);
    const isAlemSqlHeader = (headerMeta.format ?? "").startsWith(SQL_BACKUP_HEADER);
    const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);

    if (!isAlemSqlHeader && recognizedTableStatements === 0 && totalRecords === 0) {
      throw new Error(
        "SQL file does not contain any recognized Alem Pharmacy table data (INSERT INTO or COPY statements).",
      );
    }

    return {
      isAlemSqlHeader,
      fileFormat: "sql",
      createdAt: headerMeta.createdat || new Date().toISOString(),
      createdBy: {
        id: headerMeta.createdbyid || "sql-import",
        email: options?.actorEmail || headerMeta.createdbyemail || "sql-backup",
        name: options?.actorName || headerMeta.createdbyname || "SQL Backup",
      },
      notes: options?.notesOverride || headerMeta.notes || undefined,
      source:
        options?.sourceOverride ??
        (headerMeta.source === "uploaded"
          ? "uploaded"
          : !isAlemSqlHeader && !headerMeta.createdbyid
            ? "uploaded"
            : "generated"),
      checksum: headerMeta.datachecksum || hash.digest("hex"),
      totalRecords,
      counts,
    };
  } finally {
    if (tempUtf8Path) {
      await unlink(tempUtf8Path).catch(() => {});
    }
  }
}

export function inspectSqlBackupSummary(
  rawSql: string,
  options?: {
    sourceOverride?: "generated" | "uploaded";
    notesOverride?: string;
    actorEmail?: string;
    actorName?: string;
  },
): Omit<BackupSummary, "filename" | "sizeBytes"> {
  if (rawSql.includes("\0")) {
    throw new Error("Backup .sql file cannot contain binary null bytes.");
  }

  let pos = rawSql.charCodeAt(0) === 0xfeff ? 1 : 0;
  const headerMeta = extractSqlHeaderMetadata(
    pos > 0 ? rawSql.slice(pos, Math.min(rawSql.length, 8192)) : rawSql,
  );
  const tableSet = new Set<string>(BACKUP_TABLES);
  const counts: Record<keyof BackupDataTables, number> = {
    catalog_items: 0,
    inventory: 0,
    prescriptions: 0,
    uploaded_prescriptions: 0,
    customer_orders: 0,
    pharmacy_orders: 0,
    completed_sales: 0,
    staff_profiles: 0,
    audit_logs: 0,
  };
  let recognizedTableStatements = 0;

  const stmtState = createIncrementalStatementState();
  const handleStatement = (stmt: string) => {
    if (!/^INSERT\s+/i.test(stmt)) return;
    const insertMatch = stmt.match(
      /^INSERT\s+INTO\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]+)\))?\s+VALUES\s*([\s\S]+?)(?:\s+ON\s+CONFLICT[\s\S]*)?$/i,
    );
    if (!insertMatch) return;
    const tableName = stripIdentifierQuotes(insertMatch[1]);
    if (!tableSet.has(tableName)) return;
    recognizedTableStatements += 1;
    counts[tableName as keyof BackupDataTables] += countInsertTupleRows(insertMatch[3]);
  };

  const len = rawSql.length;
  while (pos < len) {
    const nl = rawSql.indexOf("\n", pos);
    const rawLineEnd = nl === -1 ? len : nl;
    const lineEnd =
      rawLineEnd > pos && rawSql.charCodeAt(rawLineEnd - 1) === 13
        ? rawLineEnd - 1
        : rawLineEnd;
    const line = rawSql.slice(pos, lineEnd);
    pos = nl === -1 ? len : nl + 1;

    if (/^\s*\\(restrict|unrestrict|connect)\b/i.test(line)) {
      continue;
    }

    const copyMatch = line.match(
      /^\s*COPY\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin\s*;\s*$/i,
    );
    if (copyMatch) {
      flushIncrementalStatementState(stmtState, handleStatement);
      const tableName = stripIdentifierQuotes(copyMatch[1]);
      const isSupportedTable = tableSet.has(tableName);
      if (isSupportedTable) recognizedTableStatements += 1;

      while (pos < len) {
        const nextNl = rawSql.indexOf("\n", pos);
        const rawDataEnd = nextNl === -1 ? len : nextNl;
        const dataEnd =
          rawDataEnd > pos && rawSql.charCodeAt(rawDataEnd - 1) === 13
            ? rawDataEnd - 1
            : rawDataEnd;
        const dataLine = rawSql.slice(pos, dataEnd);
        pos = nextNl === -1 ? len : nextNl + 1;
        if (dataLine.trim() === "\\.") break;
        if (isSupportedTable && dataLine !== "") {
          counts[tableName as keyof BackupDataTables] += 1;
        }
      }
      continue;
    }

    feedSqlLineToStatements(`${line}\n`, stmtState, handleStatement);
  }
  flushIncrementalStatementState(stmtState, handleStatement);

  const isAlemSqlHeader = (headerMeta.format ?? "").startsWith(SQL_BACKUP_HEADER);
  const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);

  if (!isAlemSqlHeader && recognizedTableStatements === 0 && totalRecords === 0) {
    throw new Error(
      "SQL file does not contain any recognized Alem Pharmacy table data (INSERT INTO or COPY statements).",
    );
  }

  return {
    fileFormat: "sql",
    createdAt: headerMeta.createdat || new Date().toISOString(),
    createdBy: {
      id: headerMeta.createdbyid || "sql-import",
      email: options?.actorEmail || headerMeta.createdbyemail || "sql-backup",
      name: options?.actorName || headerMeta.createdbyname || "SQL Backup",
    },
    notes: options?.notesOverride || headerMeta.notes || undefined,
    source:
      options?.sourceOverride ??
      (headerMeta.source === "uploaded"
        ? "uploaded"
        : !isAlemSqlHeader && !headerMeta.createdbyid
          ? "uploaded"
          : "generated"),
    checksum: headerMeta.datachecksum || computeTextChecksum(rawSql),
    totalRecords,
    counts,
  };
}

export async function parseSqlBackupFromFile(
  filepath: string,
  options?: { skipChecksum?: boolean },
): Promise<BackupArchive> {
  const detected = await detectFileTextEncoding(filepath);
  let scanPath = filepath;
  let tempUtf8Path: string | null = null;

  if (detected.encoding !== "utf8" || detected.skipBytes > 0) {
    tempUtf8Path = `${filepath}.${randomUUID()}.utf8.tmp`;
    await normalizeSqlFileToCleanUtf8(filepath, tempUtf8Path);
    scanPath = tempUtf8Path;
  }

  try {
    const hash = options?.skipChecksum ? null : createHash("sha256");
    let firstHashChunk = true;
    const stream = createReadStream(scanPath, {
      encoding: "utf8",
      highWaterMark: 64 * 1024,
    });
    if (hash) {
      stream.on("data", (chunk: string | Buffer) => {
        let text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        if (firstHashChunk) {
          firstHashChunk = false;
          if (text.charCodeAt(0) === 0xfeff) {
            text = text.slice(1);
          }
        }
        hash.update(text, "utf8");
      });
    }

    const rl = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });

    const headerLines: string[] = [];
    const data = createEmptyTables();
    const tableSet = new Set<string>(BACKUP_TABLES);
    let recognizedTableStatements = 0;
    let inCopyBlock = false;
    let copyTableName: keyof BackupDataTables | null = null;
    let copyCols: string[] = [];
    const stmtState = createIncrementalStatementState();

    const handleStatement = (stmt: string) => {
      if (!/^INSERT\s+/i.test(stmt)) return;
      const insertMatch = stmt.match(
        /^INSERT\s+INTO\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]+)\))?\s+VALUES\s*([\s\S]+?)(?:\s+ON\s+CONFLICT[\s\S]*)?$/i,
      );
      if (!insertMatch) return;

      const tableName = stripIdentifierQuotes(insertMatch[1]);
      if (!tableSet.has(tableName)) return;

      recognizedTableStatements += 1;
      const typedTable = tableName as keyof BackupDataTables;
      const cols = insertMatch[2]
        ? insertMatch[2].split(",").map(stripIdentifierQuotes)
        : DEFAULT_TABLE_COLUMNS[typedTable];
      const tuples = parseValuesTuples(insertMatch[3]);

      for (const tuple of tuples) {
        const rowObj: Record<string, unknown> = {};
        for (let c = 0; c < cols.length && c < tuple.length; c += 1) {
          rowObj[cols[c]] = tuple[c];
        }
        data[typedTable].push(normalizeRowForTable(typedTable, rowObj));
      }
    };

    let lineIdx = 0;
    for await (const rawLine of rl) {
      if (rawLine.includes("\0")) {
        rl.close();
        stream.destroy();
        throw new Error("Backup .sql file cannot contain binary null bytes.");
      }

      const line =
        lineIdx === 0 && rawLine.charCodeAt(0) === 0xfeff
          ? rawLine.slice(1)
          : rawLine;
      if (lineIdx < 40) {
        headerLines.push(line);
      }
      lineIdx += 1;

      if (inCopyBlock) {
        if (line.trim() === "\\.") {
          inCopyBlock = false;
          copyTableName = null;
          copyCols = [];
        } else if (copyTableName !== null && line !== "") {
          const fields = line.split("\t");
          const rowObj: Record<string, unknown> = {};
          for (let c = 0; c < copyCols.length && c < fields.length; c += 1) {
            rowObj[copyCols[c]] = unescapeCopyField(fields[c]);
          }
          data[copyTableName].push(normalizeRowForTable(copyTableName, rowObj));
        }
        continue;
      }

      if (/^\s*\\(restrict|unrestrict|connect)\b/i.test(line)) {
        continue;
      }

      const copyMatch = line.match(
        /^\s*COPY\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin\s*;\s*$/i,
      );
      if (copyMatch) {
        flushIncrementalStatementState(stmtState, handleStatement);
        const tableName = stripIdentifierQuotes(copyMatch[1]);
        const isSupportedTable = tableSet.has(tableName);
        if (isSupportedTable) {
          recognizedTableStatements += 1;
          copyTableName = tableName as keyof BackupDataTables;
          copyCols = copyMatch[2]
            ? copyMatch[2].split(",").map(stripIdentifierQuotes)
            : DEFAULT_TABLE_COLUMNS[copyTableName];
        } else {
          copyTableName = null;
          copyCols = [];
        }
        inCopyBlock = true;
        continue;
      }

      feedSqlLineToStatements(`${line}\n`, stmtState, handleStatement);
    }

    flushIncrementalStatementState(stmtState, handleStatement);

    const headerMeta = extractSqlHeaderMetadataFromLines(headerLines);
    const isAlemSqlHeader = (headerMeta.format ?? "").startsWith(SQL_BACKUP_HEADER);
    const counts = buildCounts(data);
    const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);

    if (!isAlemSqlHeader && recognizedTableStatements === 0 && totalRecords === 0) {
      throw new Error(
        "SQL file does not contain any recognized Alem Pharmacy table data (INSERT INTO or COPY statements).",
      );
    }

    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt: headerMeta.createdat || new Date().toISOString(),
      createdBy: {
        id: headerMeta.createdbyid || "sql-import",
        email: headerMeta.createdbyemail || "sql-backup",
        name: headerMeta.createdbyname || "SQL Backup",
      },
      notes: headerMeta.notes || undefined,
      source: headerMeta.source === "uploaded" ? "uploaded" : "generated",
      checksum:
        headerMeta.datachecksum || (hash ? hash.digest("hex") : ""),
      counts,
      data,
    };
  } finally {
    if (tempUtf8Path) {
      await unlink(tempUtf8Path).catch(() => {});
    }
  }
}

export function parseSqlBackup(rawSql: string): BackupArchive {
  if (rawSql.includes("\0")) {
    throw new Error("Backup .sql file cannot contain binary null bytes.");
  }

  let pos = rawSql.charCodeAt(0) === 0xfeff ? 1 : 0;
  const headerMeta = extractSqlHeaderMetadata(
    pos > 0 ? rawSql.slice(pos, Math.min(rawSql.length, 8192)) : rawSql,
  );

  const data = createEmptyTables();
  const tableSet = new Set<string>(BACKUP_TABLES);
  let recognizedTableStatements = 0;

  const stmtState = createIncrementalStatementState();
  const handleStatement = (stmt: string) => {
    if (!/^INSERT\s+/i.test(stmt)) return;
    const insertMatch = stmt.match(
      /^INSERT\s+INTO\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]+)\))?\s+VALUES\s*([\s\S]+?)(?:\s+ON\s+CONFLICT[\s\S]*)?$/i,
    );
    if (!insertMatch) return;

    const tableName = stripIdentifierQuotes(insertMatch[1]);
    if (!tableSet.has(tableName)) return;

    recognizedTableStatements += 1;
    const typedTable = tableName as keyof BackupDataTables;
    const cols = insertMatch[2]
      ? insertMatch[2].split(",").map(stripIdentifierQuotes)
      : DEFAULT_TABLE_COLUMNS[typedTable];
    const tuples = parseValuesTuples(insertMatch[3]);

    for (const tuple of tuples) {
      const rowObj: Record<string, unknown> = {};
      for (let c = 0; c < cols.length && c < tuple.length; c += 1) {
        rowObj[cols[c]] = tuple[c];
      }
      data[typedTable].push(normalizeRowForTable(typedTable, rowObj));
    }
  };

  const len = rawSql.length;
  while (pos < len) {
    const nl = rawSql.indexOf("\n", pos);
    const rawLineEnd = nl === -1 ? len : nl;
    const lineEnd =
      rawLineEnd > pos && rawSql.charCodeAt(rawLineEnd - 1) === 13
        ? rawLineEnd - 1
        : rawLineEnd;
    const line = rawSql.slice(pos, lineEnd);
    pos = nl === -1 ? len : nl + 1;

    if (/^\s*\\(restrict|unrestrict|connect)\b/i.test(line)) {
      continue;
    }

    const copyMatch = line.match(
      /^\s*COPY\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin\s*;\s*$/i,
    );
    if (copyMatch) {
      flushIncrementalStatementState(stmtState, handleStatement);
      const tableName = stripIdentifierQuotes(copyMatch[1]);
      const cols = copyMatch[2]
        ? copyMatch[2].split(",").map(stripIdentifierQuotes)
        : (tableSet.has(tableName)
            ? DEFAULT_TABLE_COLUMNS[tableName as keyof BackupDataTables]
            : []);
      const isSupportedTable = tableSet.has(tableName);
      if (isSupportedTable) recognizedTableStatements += 1;

      while (pos < len) {
        const nextNl = rawSql.indexOf("\n", pos);
        const rawDataEnd = nextNl === -1 ? len : nextNl;
        const dataEnd =
          rawDataEnd > pos && rawSql.charCodeAt(rawDataEnd - 1) === 13
            ? rawDataEnd - 1
            : rawDataEnd;
        const dataLine = rawSql.slice(pos, dataEnd);
        pos = nextNl === -1 ? len : nextNl + 1;
        if (dataLine.trim() === "\\.") break;
        if (isSupportedTable && dataLine !== "") {
          const fields = dataLine.split("\t");
          const rowObj: Record<string, unknown> = {};
          for (let c = 0; c < cols.length && c < fields.length; c += 1) {
            rowObj[cols[c]] = unescapeCopyField(fields[c]);
          }
          const typedTable = tableName as keyof BackupDataTables;
          data[typedTable].push(normalizeRowForTable(typedTable, rowObj));
        }
      }
      continue;
    }

    feedSqlLineToStatements(`${line}\n`, stmtState, handleStatement);
  }
  flushIncrementalStatementState(stmtState, handleStatement);

  const isAlemSqlHeader = (headerMeta.format ?? "").startsWith(SQL_BACKUP_HEADER);
  const counts = buildCounts(data);
  const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);

  if (!isAlemSqlHeader && recognizedTableStatements === 0 && totalRecords === 0) {
    throw new Error(
      "SQL file does not contain any recognized Alem Pharmacy table data (INSERT INTO or COPY statements).",
    );
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: headerMeta.createdat || new Date().toISOString(),
    createdBy: {
      id: headerMeta.createdbyid || "sql-import",
      email: headerMeta.createdbyemail || "sql-backup",
      name: headerMeta.createdbyname || "SQL Backup",
    },
    notes: headerMeta.notes || undefined,
    source: headerMeta.source === "uploaded" ? "uploaded" : "generated",
    checksum: headerMeta.datachecksum || computeTextChecksum(rawSql),
    counts,
    data,
  };
}

export function validateBackupArchive(raw: unknown): BackupArchive {
  if (!raw || typeof raw !== "object") {
    throw new Error("Backup file must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== BACKUP_FORMAT || obj.version !== BACKUP_VERSION) {
    throw new Error("Unsupported backup file format or version.");
  }
  if (!obj.data || typeof obj.data !== "object") {
    throw new Error("Backup file is missing data tables.");
  }

  const dataObj = obj.data as Record<string, unknown>;
  for (const table of BACKUP_TABLES) {
    if (!Array.isArray(dataObj[table])) {
      throw new Error(`Backup file is missing valid '${table}' records.`);
    }
  }

  const typedData = dataObj as unknown as BackupDataTables;
  if (typeof obj.checksum === "string" && obj.checksum.length > 0) {
    const expected = computeBackupChecksum(typedData);
    if (obj.checksum !== expected) {
      throw new Error("Backup checksum verification failed; the file may be corrupted.");
    }
  }

  const createdByRaw =
    obj.createdBy && typeof obj.createdBy === "object"
      ? (obj.createdBy as Record<string, unknown>)
      : {};

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt:
      typeof obj.createdAt === "string"
        ? obj.createdAt
        : new Date().toISOString(),
    createdBy: {
      id: typeof createdByRaw.id === "string" ? createdByRaw.id : "unknown",
      email:
        typeof createdByRaw.email === "string" ? createdByRaw.email : "unknown",
      name: typeof createdByRaw.name === "string" ? createdByRaw.name : "Admin",
    },
    notes: typeof obj.notes === "string" ? obj.notes : undefined,
    source: obj.source === "uploaded" ? "uploaded" : "generated",
    checksum:
      typeof obj.checksum === "string" && obj.checksum.length > 0
        ? obj.checksum
        : computeBackupChecksum(typedData),
    counts: buildCounts(typedData),
    data: typedData,
  };
}

function summarizeArchive(
  filename: string,
  fileFormat: BackupFileFormat,
  archive: BackupArchive,
  sizeBytes: number,
  sourceOverride?: "generated" | "uploaded",
): BackupSummary {
  const counts = archive.counts;
  const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return {
    filename,
    fileFormat,
    createdAt: archive.createdAt,
    createdBy: archive.createdBy,
    notes: archive.notes,
    source: sourceOverride ?? archive.source ?? "generated",
    sizeBytes,
    checksum: archive.checksum,
    totalRecords,
    counts,
  };
}

async function writeBackupMetaSidecar(summary: BackupSummary): Promise<void> {
  try {
    const metaPath = getBackupMetaFilePath(summary.filename);
    await writeFile(metaPath, JSON.stringify(summary), { encoding: "utf8" });
  } catch (err) {
    console.warn("Unable to write backup sidecar metadata:", err);
  }
}

export async function listBackupSummaries(): Promise<BackupSummary[]> {
  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const entries = await readdir(dir);
  const summaries: BackupSummary[] = [];

  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const lower = entry.toLowerCase();
    if (lower.endsWith(".meta.json")) continue;
    if (!lower.endsWith(".sql") && !lower.endsWith(".json")) continue;
    try {
      const filepath = getBackupFilePath(entry);
      const fileStat = await stat(filepath);

      const metaPath = getBackupMetaFilePath(entry);
      try {
        const cachedRaw = await readFile(metaPath, "utf8");
        const cached = JSON.parse(cachedRaw) as BackupSummary;
        if (
          cached &&
          cached.filename === entry &&
          cached.sizeBytes === fileStat.size &&
          typeof cached.totalRecords === "number"
        ) {
          summaries.push(cached);
          continue;
        }
      } catch {
        // Sidecar missing or stale — inspect once and regenerate
      }

      const format = getBackupFileFormat(entry);
      let summary: BackupSummary;
      if (format === "sql") {
        const inspected = await inspectSqlFileSummaryStream(filepath);
        const { isAlemSqlHeader: _ignored, ...rest } = inspected;
        summary = {
          ...rest,
          filename: entry,
          sizeBytes: fileStat.size,
        };
      } else {
        const rawText = await readFile(filepath, "utf8");
        const archive = validateBackupArchive(JSON.parse(rawText));
        summary = summarizeArchive(
          entry,
          format,
          archive,
          fileStat.size,
          archive.source,
        );
      }

      summaries.push(summary);
      await writeBackupMetaSidecar(summary);
    } catch {
      // Skip invalid/corrupt non-backup files
    }
  }

  return summaries.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

function serializeJsonCompatibleValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const maybeToJson = value as { toJSON?: () => unknown };
    if (typeof maybeToJson.toJSON === "function") {
      return maybeToJson.toJSON();
    }
    if (Array.isArray(value)) {
      return value.map(serializeJsonCompatibleValue);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = serializeJsonCompatibleValue(v);
      }
    }
    return out;
  }
  return value;
}

function serializeRowForBackup(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v !== undefined) {
      out[k] = serializeJsonCompatibleValue(v);
    }
  }
  return out;
}

async function fetchTableInBatches(
  table: keyof BackupDataTables,
  batchSize: number,
  onBatch: (rows: Record<string, unknown>[]) => Promise<void>,
): Promise<number> {
  let lastId: string | null = null;
  let total = 0;

  while (true) {
    let rows: Record<string, unknown>[] = [];
    const cursor = lastId ? { id: lastId } : undefined;
    const skip = lastId ? 1 : undefined;

    switch (table) {
      case "staff_profiles":
        rows = (await prisma.staff_profiles.findMany({
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            status: true,
            joined_at: true,
            is_verified: true,
            is_active: true,
            avatar_url: true,
          },
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "catalog_items":
        rows = (await prisma.catalog_items.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "inventory":
        rows = (await prisma.inventory.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "prescriptions":
        rows = (await prisma.prescriptions.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "uploaded_prescriptions":
        rows = (await prisma.uploaded_prescriptions.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "customer_orders":
        rows = (await prisma.customer_orders.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "pharmacy_orders":
        rows = (await prisma.pharmacy_orders.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "completed_sales":
        rows = (await prisma.completed_sales.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
      case "audit_logs":
        rows = (await prisma.audit_logs.findMany({
          orderBy: { id: "asc" },
          take: batchSize,
          cursor,
          skip,
        })) as unknown as Record<string, unknown>[];
        break;
    }

    if (rows.length === 0) break;
    const serialized = rows.map(serializeRowForBackup);
    await onBatch(serialized);
    total += rows.length;
    lastId = String(rows[rows.length - 1].id ?? "");
    if (rows.length < batchSize || !lastId) break;
  }

  return total;
}

async function writeUtf8ToFileHandle(
  fh: Awaited<ReturnType<typeof open>>,
  text: string,
  state: { bytesWritten: number },
): Promise<number> {
  const startOffset = state.bytesWritten;
  const buf = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < buf.length) {
    const res = await fh.write(buf, offset, buf.length - offset, state.bytesWritten);
    offset += res.bytesWritten;
    state.bytesWritten += res.bytesWritten;
  }
  return startOffset;
}

export async function createAndSaveBackup(
  actor: { id: string; email: string; name: string; role: string },
  notes?: string,
  fileFormat: BackupFileFormat = "sql",
): Promise<BackupSummary> {
  const createdAt = new Date().toISOString();
  const cleanNotes = notes?.trim() ? notes.trim().slice(0, 200) : undefined;
  const timestampSlug = createdAt.replace(/[:.]/g, "-");
  const shortId = randomUUID().slice(0, 8);
  const ext: BackupFileFormat = fileFormat === "json" ? "json" : "sql";
  const filename = `alem-pharmacy-backup-${timestampSlug}-${shortId}.${ext}`;

  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const filepath = getBackupFilePath(filename);

  const counts: Record<keyof BackupDataTables, number> = {
    catalog_items: 0,
    inventory: 0,
    prescriptions: 0,
    uploaded_prescriptions: 0,
    customer_orders: 0,
    pharmacy_orders: 0,
    completed_sales: 0,
    staff_profiles: 0,
    audit_logs: 0,
  };

  let checksum = "";
  let totalBytes = 0;

  if (ext === "sql") {
    const dataHash = createHash("sha256");
    const writeState = { bytesWritten: 0 };
    const fh = await open(filepath, "wx+");
    try {
      const headerLines = [
        "-- Alem Pharmacy SQL Backup",
        `-- Format: ${SQL_BACKUP_HEADER} v${BACKUP_VERSION}`,
        `-- CreatedAt: ${sanitizeCommentValue(createdAt)}`,
        `-- CreatedById: ${sanitizeCommentValue(actor.id)}`,
        `-- CreatedByEmail: ${sanitizeCommentValue(actor.email)}`,
        `-- CreatedByName: ${sanitizeCommentValue(actor.name)}`,
        "-- Source: generated",
      ];
      if (cleanNotes) {
        headerLines.push(`-- Notes: ${sanitizeCommentValue(cleanNotes)}`);
      }
      await writeUtf8ToFileHandle(fh, `${headerLines.join("\n")}\n-- DataChecksum: `, writeState);
      const placeholder = "0".repeat(64);
      const checksumOffset = await writeUtf8ToFileHandle(fh, placeholder, writeState);
      await writeUtf8ToFileHandle(fh, "\n\nBEGIN;\n\n", writeState);

      dataHash.update("{", "utf8");
      for (let tIdx = 0; tIdx < BACKUP_TABLES.length; tIdx += 1) {
        const table = BACKUP_TABLES[tIdx];
        const cols = DEFAULT_TABLE_COLUMNS[table];
        const quotedCols = cols.map((c) => `"${c}"`).join(", ");
        const updateCols =
          table === "staff_profiles" || table === "audit_logs"
            ? ""
            : cols
                .filter((c) => c !== "id" && c !== "created_at")
                .map((c) => `"${c}" = EXCLUDED."${c}"`)
                .join(", ");

        dataHash.update(`${tIdx === 0 ? "" : ","}${JSON.stringify(table)}:[`, "utf8");
        let isFirstRow = true;

        const rowCount = await fetchTableInBatches(table, 500, async (batchRows) => {
          const chunkLines: string[] = [];
          if (isFirstRow) {
            chunkLines.push(`-- Table: ${table}`);
          }
          for (const row of batchRows) {
            const serializedRow = JSON.stringify(row);
            dataHash.update(`${isFirstRow ? "" : ","}${serializedRow}`, "utf8");
            isFirstRow = false;

            const valuesSql = cols
              .map((col) => formatSqlValue(table, col, row[col]))
              .join(", ");
            if (table === "staff_profiles" || table === "audit_logs") {
              chunkLines.push(
                `INSERT INTO "public"."${table}" (${quotedCols}) VALUES (${valuesSql}) ON CONFLICT ("id") DO NOTHING;`,
              );
            } else {
              chunkLines.push(
                `INSERT INTO "public"."${table}" (${quotedCols}) VALUES (${valuesSql}) ON CONFLICT ("id") DO UPDATE SET ${updateCols};`,
              );
            }
          }
          await writeUtf8ToFileHandle(fh, `${chunkLines.join("\n")}\n`, writeState);
        });

        dataHash.update("]", "utf8");
        counts[table] = rowCount;
        if (rowCount > 0) {
          await writeUtf8ToFileHandle(fh, "\n", writeState);
        }
      }
      dataHash.update("}", "utf8");
      await writeUtf8ToFileHandle(fh, "COMMIT;\n", writeState);

      checksum = dataHash.digest("hex");
      const checksumBuf = Buffer.from(checksum, "utf8");
      await fh.write(checksumBuf, 0, checksumBuf.length, checksumOffset);
      totalBytes = writeState.bytesWritten;
    } catch (err) {
      await fh.close().catch(() => {});
      await unlink(filepath).catch(() => {});
      throw err;
    }
    await fh.close();
  } else {
    // JSON streaming backup: stream data section to a temp file first, compute exact SHA-256 of JSON.stringify(data), then emit final JSON file.
    const tempDataPath = path.join(dir, `.${filename}.${randomUUID()}.data.tmp`);
    const dataHash = createHash("sha256");
    const dataWriteState = { bytesWritten: 0 };
    const dataFh = await open(tempDataPath, "w");
    try {
      await writeUtf8ToFileHandle(dataFh, "{\n", dataWriteState);
      dataHash.update("{", "utf8");

      for (let tIdx = 0; tIdx < BACKUP_TABLES.length; tIdx += 1) {
        const table = BACKUP_TABLES[tIdx];
        dataHash.update(`${tIdx === 0 ? "" : ","}${JSON.stringify(table)}:[`, "utf8");
        await writeUtf8ToFileHandle(dataFh, `    ${JSON.stringify(table)}: [`, dataWriteState);

        let isFirstRow = true;
        const rowCount = await fetchTableInBatches(table, 500, async (batchRows) => {
          const prettyParts: string[] = [];
          for (const row of batchRows) {
            const compactRow = JSON.stringify(row);
            dataHash.update(`${isFirstRow ? "" : ","}${compactRow}`, "utf8");
            const indented = JSON.stringify(row, null, 2)
              .split("\n")
              .map((line) => `      ${line}`)
              .join("\n");
            prettyParts.push(`${isFirstRow ? "\n" : ",\n"}${indented}`);
            isFirstRow = false;
          }
          await writeUtf8ToFileHandle(dataFh, prettyParts.join(""), dataWriteState);
        });

        dataHash.update("]", "utf8");
        counts[table] = rowCount;
        await writeUtf8ToFileHandle(
          dataFh,
          `${rowCount > 0 ? "\n    " : ""}]${tIdx < BACKUP_TABLES.length - 1 ? "," : ""}\n`,
          dataWriteState,
        );
      }

      dataHash.update("}", "utf8");
      await writeUtf8ToFileHandle(dataFh, "  }", dataWriteState);
      await dataFh.close();

      checksum = dataHash.digest("hex");

      const headerMeta = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        createdAt,
        createdBy: {
          id: actor.id,
          email: actor.email,
          name: actor.name,
        },
        ...(cleanNotes ? { notes: cleanNotes } : {}),
        source: "generated",
        checksum,
        counts,
      };
      const metaJson = JSON.stringify(headerMeta, null, 2);
      const prefix = `${metaJson.slice(0, metaJson.lastIndexOf("}")).trimEnd()},\n  "data": `;

      const ws = createWriteStream(filepath, { flags: "wx" });
      await new Promise<void>((resolve, reject) => {
        ws.write(prefix, "utf8", (err) => (err ? reject(err) : resolve()));
      });
      await new Promise<void>((resolve, reject) => {
        const rs = createReadStream(tempDataPath, { highWaterMark: 64 * 1024 });
        rs.on("error", reject);
        ws.on("error", reject);
        ws.on("finish", resolve);
        rs.on("end", () => {
          ws.end("\n}\n");
        });
        rs.pipe(ws, { end: false });
      });

      const finalStat = await stat(filepath);
      totalBytes = finalStat.size;
    } catch (err) {
      await dataFh.close().catch(() => {});
      await unlink(filepath).catch(() => {});
      throw err;
    } finally {
      await unlink(tempDataPath).catch(() => {});
    }
  }

  const totalRecords = Object.values(counts).reduce((s, n) => s + n, 0);
  await prisma.audit_logs
    .create({
      data: {
        action_type: "BACKUP_CREATED",
        user_id: actor.id,
        user_role: actor.role,
        payload_delta: `Created ${ext.toUpperCase()} backup ${filename} (${totalRecords} records)`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    })
    .catch((err) => {
      console.warn("Audit log for backup creation failed:", err);
    });

  const summary: BackupSummary = {
    filename,
    fileFormat: ext,
    createdAt,
    createdBy: {
      id: actor.id,
      email: actor.email,
      name: actor.name,
    },
    ...(cleanNotes ? { notes: cleanNotes } : {}),
    source: "generated",
    sizeBytes: totalBytes,
    checksum,
    totalRecords,
    counts,
  };
  await writeBackupMetaSidecar(summary);
  return summary;
}

function buildUploadedBackupFilename(originalFilename: string, ext: BackupFileFormat): string {
  const baseSlug = originalFilename
    .replace(/\.(sql|json)$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const shortId = randomUUID().slice(0, 8);
  return `${baseSlug || "uploaded-backup"}-${shortId}.${ext}`;
}

async function finalizeUploadedTempFile(
  input: {
    tempPath: string;
    originalFilename: string;
    notes?: string;
  },
  actor: { id: string; email: string; name: string; role: string },
): Promise<BackupSummary> {
  const fileStat = await stat(input.tempPath);
  if (fileStat.size <= 0 || fileStat.size > MAX_BACKUP_UPLOAD_BYTES) {
    throw new Error("Backup file must be between 1 byte and 25 MB.");
  }

  const lowerName = input.originalFilename.toLowerCase();
  const isSql = lowerName.endsWith(".sql");
  const isJson = lowerName.endsWith(".json");
  if (!isSql && !isJson) {
    throw new Error("Only .sql or .json backup files are supported.");
  }

  const cleanNotes = input.notes?.trim() ? input.notes.trim().slice(0, 200) : undefined;
  const ext: BackupFileFormat = isSql ? "sql" : "json";
  const filename = buildUploadedBackupFilename(input.originalFilename, ext);
  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const filepath = getBackupFilePath(filename);

  let summaryWithoutMeta: Omit<BackupSummary, "filename" | "sizeBytes">;
  let bytesWritten = 0;

  if (isSql) {
    const cleanTempPath = `${input.tempPath}.clean.utf8`;
    try {
      const normalized = await normalizeSqlFileToCleanUtf8(input.tempPath, cleanTempPath);
      const sourceUtf8Path = normalized.path;
      const sourceStat = await stat(sourceUtf8Path);
      if (sourceStat.size <= 0 || sourceStat.size > MAX_BACKUP_UPLOAD_BYTES) {
        throw new Error("Backup file must be between 1 byte and 25 MB.");
      }

      const inspected = await inspectSqlFileSummaryStream(sourceUtf8Path, {
        sourceOverride: "uploaded",
        notesOverride: cleanNotes,
        actorEmail: actor.email,
        actorName: actor.name,
      });

      const isAlemHeader = inspected.isAlemSqlHeader;
      const { isAlemSqlHeader: _ignored, ...rest } = inspected;
      summaryWithoutMeta = {
        ...rest,
        createdBy: isAlemHeader
          ? rest.createdBy
          : {
              id: rest.createdBy.id,
              email: actor.email,
              name: actor.name,
            },
      };

      if (!isAlemHeader) {
        const noteLine = cleanNotes
          ? `-- Notes: ${sanitizeCommentValue(cleanNotes)}\n`
          : "";
        const writeHeaderPrefix =
          `-- Source: uploaded\n` +
          `-- CreatedByEmail: ${sanitizeCommentValue(actor.email)}\n` +
          `-- CreatedByName: ${sanitizeCommentValue(actor.name)}\n` +
          noteLine;

        const ws = createWriteStream(filepath, { flags: "wx" });
        try {
          await new Promise<void>((resolve, reject) => {
            ws.write(writeHeaderPrefix, "utf8", (err) =>
              err ? reject(err) : resolve(),
            );
          });
          await pipeline(
            createReadStream(sourceUtf8Path, { highWaterMark: 64 * 1024 }),
            ws,
          );
        } catch (err) {
          ws.destroy();
          await unlink(filepath).catch(() => {});
          throw err;
        }
        bytesWritten = (await stat(filepath)).size;
      } else {
        await rename(sourceUtf8Path, filepath);
        bytesWritten = (await stat(filepath)).size;
      }
    } finally {
      await unlink(cleanTempPath).catch(() => {});
    }
  } else {
    const rawBuffer = await readFile(input.tempPath);
    const rawText = rawBuffer.toString("utf8").replace(/^\uFEFF/, "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error("Uploaded .json file is not valid JSON.");
    }
    const validated = validateBackupArchive(parsed);
    const storedArchive: BackupArchive = {
      ...validated,
      source: "uploaded",
      ...(cleanNotes || validated.notes
        ? { notes: cleanNotes ?? validated.notes }
        : {}),
    };
    const writeBodyText = JSON.stringify(storedArchive, null, 2);
    const totalRecords = Object.values(storedArchive.counts).reduce(
      (s, n) => s + n,
      0,
    );
    summaryWithoutMeta = {
      fileFormat: "json",
      createdAt: storedArchive.createdAt,
      createdBy: storedArchive.createdBy,
      notes: storedArchive.notes,
      source: "uploaded",
      checksum: storedArchive.checksum,
      totalRecords,
      counts: storedArchive.counts,
    };

    const fh = await open(filepath, "wx");
    try {
      const bRes = await fh.write(writeBodyText, undefined, "utf8");
      bytesWritten = bRes.bytesWritten;
    } finally {
      await fh.close();
    }
  }

  const summary: BackupSummary = {
    ...summaryWithoutMeta,
    filename,
    sizeBytes: bytesWritten,
  };
  await writeBackupMetaSidecar(summary);

  await prisma.audit_logs
    .create({
      data: {
        action_type: "BACKUP_UPLOADED",
        user_id: actor.id,
        user_role: actor.role,
        payload_delta: `Added ${ext.toUpperCase()} backup file ${filename} to site (${summary.totalRecords} records)`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    })
    .catch((err) => {
      console.warn("Audit log for backup upload failed:", err);
    });

  return summary;
}

export async function saveUploadedBackupPayload(
  input: {
    filename: string;
    sizeBytes: number;
    buffer: Buffer;
  },
  actor: { id: string; email: string; name: string; role: string },
  notes?: string,
): Promise<BackupSummary> {
  if (input.sizeBytes <= 0 || input.sizeBytes > MAX_BACKUP_UPLOAD_BYTES) {
    throw new Error("Backup file must be between 1 byte and 25 MB.");
  }

  const lowerName = input.filename.toLowerCase();
  if (!lowerName.endsWith(".sql") && !lowerName.endsWith(".json")) {
    throw new Error("Only .sql or .json backup files are supported.");
  }

  const stageDir = path.resolve(getBackupsDirectory(), ".chunks", randomUUID());
  await mkdir(stageDir, { recursive: true });
  const tempPath = path.join(stageDir, "payload.tmp");
  try {
    await writeFile(tempPath, input.buffer);
    return await finalizeUploadedTempFile(
      {
        tempPath,
        originalFilename: input.filename,
        notes,
      },
      actor,
    );
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function saveUploadedBackupFile(
  file: File,
  actor: { id: string; email: string; name: string; role: string },
  notes?: string,
): Promise<BackupSummary> {
  const buffer = Buffer.from(await file.arrayBuffer());
  return saveUploadedBackupPayload(
    {
      filename: file.name,
      sizeBytes: buffer.byteLength || file.size,
      buffer,
    },
    actor,
    notes,
  );
}

const UPLOAD_CHUNK_MAX_BYTES = 768 * 1024;
const UPLOAD_MAX_CHUNKS = 128;

function assertValidUploadId(uploadId: string): string {
  const trimmed = String(uploadId ?? "").trim();
  if (!isUuid(trimmed)) {
    throw new Error("Invalid backup upload session ID.");
  }
  return trimmed.toLowerCase();
}

function getChunkSessionDirectory(uploadId: string): string {
  const safeId = assertValidUploadId(uploadId);
  const chunksRoot = path.resolve(getBackupsDirectory(), ".chunks");
  const sessionDir = path.resolve(chunksRoot, safeId);
  if (!sessionDir.startsWith(`${chunksRoot}${path.sep}`)) {
    throw new Error("Invalid backup upload path.");
  }
  return sessionDir;
}

async function pruneExpiredChunkSessions(chunksRoot: string): Promise<void> {
  try {
    const entries = await readdir(chunksRoot);
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const entry of entries) {
      if (!isUuid(entry)) continue;
      const dirPath = path.join(chunksRoot, entry);
      const st = await stat(dirPath).catch(() => null);
      if (st && st.mtimeMs < cutoff) {
        await rm(dirPath, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // Best-effort cleanup
  }
}

export async function saveBackupUploadChunk(input: {
  uploadId: string;
  chunkIndex: number;
  totalChunks: number;
  buffer: Buffer;
}): Promise<void> {
  if (
    !Number.isInteger(input.totalChunks) ||
    input.totalChunks < 1 ||
    input.totalChunks > UPLOAD_MAX_CHUNKS
  ) {
    throw new Error("Invalid total chunk count for backup upload.");
  }
  if (
    !Number.isInteger(input.chunkIndex) ||
    input.chunkIndex < 0 ||
    input.chunkIndex >= input.totalChunks
  ) {
    throw new Error("Invalid chunk index for backup upload.");
  }
  if (
    input.buffer.byteLength <= 0 ||
    input.buffer.byteLength > UPLOAD_CHUNK_MAX_BYTES
  ) {
    throw new Error("Backup upload chunk size is out of bounds.");
  }

  const chunksRoot = path.resolve(getBackupsDirectory(), ".chunks");
  const sessionDir = getChunkSessionDirectory(input.uploadId);
  await mkdir(sessionDir, { recursive: true });
  if (input.chunkIndex === 0) {
    void pruneExpiredChunkSessions(chunksRoot);
  }
  const chunkFile = path.join(
    sessionDir,
    `chunk-${String(input.chunkIndex).padStart(4, "0")}.part`,
  );
  await writeFile(chunkFile, input.buffer);
}

export async function finalizeChunkedBackupUpload(
  input: {
    uploadId: string;
    filename: string;
    totalChunks: number;
    encoding: "gzip" | "raw";
    notes?: string;
  },
  actor: { id: string; email: string; name: string; role: string },
): Promise<BackupSummary> {
  if (
    !Number.isInteger(input.totalChunks) ||
    input.totalChunks < 1 ||
    input.totalChunks > UPLOAD_MAX_CHUNKS
  ) {
    throw new Error("Invalid total chunk count for backup upload.");
  }

  const sessionDir = getChunkSessionDirectory(input.uploadId);
  try {
    const chunkFiles: string[] = [];
    let totalWireBytes = 0;
    for (let i = 0; i < input.totalChunks; i += 1) {
      const chunkFile = path.join(
        sessionDir,
        `chunk-${String(i).padStart(4, "0")}.part`,
      );
      let chunkStat;
      try {
        chunkStat = await stat(chunkFile);
      } catch {
        throw new Error(`Missing uploaded chunk ${i + 1} of ${input.totalChunks}.`);
      }
      totalWireBytes += chunkStat.size;
      if (totalWireBytes > MAX_BACKUP_UPLOAD_BYTES + 64 * 1024) {
        throw new Error("Backup file must be between 1 byte and 25 MB.");
      }
      chunkFiles.push(chunkFile);
    }

    const assembledPath = path.join(sessionDir, "assembled.tmp");
    const chunkReadable = Readable.from(
      (async function* () {
        for (const chunkFile of chunkFiles) {
          yield await readFile(chunkFile);
        }
      })(),
    );

    let outputBytes = 0;
    const byteLimiter = new Transform({
      transform(chunk: Buffer, _enc, callback) {
        outputBytes += chunk.byteLength;
        if (outputBytes > MAX_BACKUP_UPLOAD_BYTES) {
          callback(new Error("Backup file exceeds the 25 MB limit."));
          return;
        }
        callback(null, chunk);
      },
    });

    if (input.encoding === "gzip") {
      try {
        await pipeline(
          chunkReadable,
          createGunzip(),
          byteLimiter,
          createWriteStream(assembledPath),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("25 MB")) {
          throw new Error("Backup file exceeds the 25 MB limit.");
        }
        throw new Error("Compressed backup payload is invalid or corrupted.");
      }
    } else {
      await pipeline(
        chunkReadable,
        byteLimiter,
        createWriteStream(assembledPath),
      );
    }

    return await finalizeUploadedTempFile(
      {
        tempPath: assembledPath,
        originalFilename: input.filename,
        notes: input.notes,
      },
      actor,
    );
  } finally {
    await rm(sessionDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function openBackupDownloadStream(filename: string): Promise<{
  filepath: string;
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
  fileFormat: BackupFileFormat;
  contentType: string;
}> {
  const filepath = getBackupFilePath(filename);
  const fileStat = await stat(filepath);
  const fileFormat = getBackupFileFormat(filename);
  const nodeStream = createReadStream(filepath, { highWaterMark: 64 * 1024 });
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  return {
    filepath,
    stream: webStream,
    sizeBytes: fileStat.size,
    fileFormat,
    contentType:
      fileFormat === "sql"
        ? "application/sql; charset=utf-8"
        : "application/json; charset=utf-8",
  };
}

export async function readBackupFile(filename: string): Promise<{
  filepath: string;
  content: string;
  archive: BackupArchive;
  fileFormat: BackupFileFormat;
  contentType: string;
}> {
  const filepath = getBackupFilePath(filename);
  const content = await readFile(filepath, "utf8");
  const fileFormat = getBackupFileFormat(filename);
  const archive =
    fileFormat === "sql"
      ? parseSqlBackup(content)
      : validateBackupArchive(JSON.parse(content));
  return {
    filepath,
    content,
    archive,
    fileFormat,
    contentType:
      fileFormat === "sql"
        ? "application/sql; charset=utf-8"
        : "application/json; charset=utf-8",
  };
}

export async function deleteBackupFile(
  filename: string,
  actor: { id: string; role: string },
): Promise<void> {
  const filepath = getBackupFilePath(filename);
  await unlink(filepath);
  await unlink(getBackupMetaFilePath(filename)).catch(() => {});
  await prisma.audit_logs
    .create({
      data: {
        action_type: "BACKUP_DELETED",
        user_id: actor.id,
        user_role: actor.role,
        payload_delta: `Deleted backup file ${assertValidBackupFilename(filename)}`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    })
    .catch((err) => {
      console.warn("Audit log for backup delete failed:", err);
    });
}

async function runInChunks<T>(
  items: T[],
  chunkSize: number,
  fn: (item: T) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    await Promise.all(items.slice(i, i + chunkSize).map(fn));
  }
}

async function createManyInChunks<T>(
  items: T[],
  chunkSize: number,
  fn: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    await fn(items.slice(i, i + chunkSize));
  }
}

export const RESTORE_TABLES = [
  "staff_profiles",
  "catalog_items",
  "inventory",
  "prescriptions",
  "uploaded_prescriptions",
  "customer_orders",
  "pharmacy_orders",
  "completed_sales",
] as const;

export type RestoreTableName = (typeof RESTORE_TABLES)[number];

const RESTORE_TABLE_SET = new Set<string>(RESTORE_TABLES);
const BULK_UPSERT_BATCH_SIZE = 200;

function toFiniteNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toNullableFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function formatSafeIso(date: Date): string | null {
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 1 || year > 9999) return null;
  const iso = date.toISOString();
  return /^\d{4}-\d{2}-\d{2}T/.test(iso) ? iso : null;
}

function toPgDateString(value: unknown, fallback = new Date()): string {
  const fallbackDate = `${String(fallback.getUTCFullYear()).padStart(4, "0")}-${String(
    fallback.getUTCMonth() + 1,
  ).padStart(2, "0")}-${String(fallback.getUTCDate()).padStart(2, "0")}`;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return fallbackDate;
    const year = value.getUTCFullYear();
    if (year < 1 || year > 275760) return fallbackDate;
    const month = String(value.getUTCMonth() + 1).padStart(2, "0");
    const day = String(value.getUTCDate()).padStart(2, "0");
    return `${String(year).padStart(4, "0")}-${month}-${day}`;
  }

  if (value !== null && value !== undefined && value !== "") {
    const raw = String(value).trim();
    const match = raw.match(/^(\d{1,6})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/);
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      if (year >= 1 && year <= 275760 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const probe = new Date(0);
        probe.setUTCFullYear(year, month - 1, day);
        if (
          probe.getUTCFullYear() === year &&
          probe.getUTCMonth() === month - 1 &&
          probe.getUTCDate() === day
        ) {
          return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(
            day,
          ).padStart(2, "0")}`;
        }
      }
    }

    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      const year = parsed.getUTCFullYear();
      if (year >= 1 && year <= 275760) {
        const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
        const day = String(parsed.getUTCDate()).padStart(2, "0");
        return `${String(year).padStart(4, "0")}-${month}-${day}`;
      }
    }
  }

  return fallbackDate;
}

function toValidDateIso(value: unknown, fallback = new Date()): string {
  if (value instanceof Date) {
    const safe = formatSafeIso(value);
    if (safe) return safe;
  } else if (value !== null && value !== undefined && value !== "") {
    const safe = formatSafeIso(new Date(String(value)));
    if (safe) return safe;
  }
  return formatSafeIso(fallback) ?? new Date().toISOString();
}

function toNullableValidDateIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  return formatSafeIso(parsed);
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

function toPgTextArraySql(value: unknown): Prisma.Sql {
  const items = Array.isArray(value) ? value.map(String) : [];
  if (items.length === 0) {
    return Prisma.sql`ARRAY[]::text[]`;
  }
  return Prisma.sql`ARRAY[${Prisma.join(items)}]::text[]`;
}

function toJsonString(value: unknown, fallback: unknown): string {
  try {
    return JSON.stringify(value ?? fallback);
  } catch {
    return JSON.stringify(fallback);
  }
}

function toNullableJsonString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function dedupeRowsById(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const id = String(row.id ?? "").trim();
    if (id) byId.set(id, row);
  }
  return Array.from(byId.values());
}

async function restoreStaffProfileRows(
  rows: Record<string, unknown>[],
  initialMap: Record<string, string>,
): Promise<Record<string, string>> {
  const staffIdMap = new Map<string, string>(Object.entries(initialMap));
  if (rows.length === 0) {
    return Object.fromEntries(staffIdMap);
  }

  const existingStaffRows = await prisma.staff_profiles.findMany({
    select: { id: true, email: true },
  });
  const knownStaffIds = new Set(existingStaffRows.map((s) => s.id));
  const existingStaffByEmail = new Map(
    existingStaffRows.map((s) => [s.email.trim().toLowerCase(), s.id]),
  );

  for (const raw of rows) {
    const id = String(raw.id ?? "").trim();
    const email = String(raw.email ?? "").trim().toLowerCase();
    if (!id || !email) continue;

    const existingById = knownStaffIds.has(id);
    const existingIdForEmail = existingStaffByEmail.get(email);

    if (existingById) {
      await prisma.staff_profiles.update({
        where: { id },
        data: {
          name: String(raw.name ?? "Staff"),
          avatar_url: toNullableString(raw.avatar_url),
        },
      });
      staffIdMap.set(id, id);
    } else if (existingIdForEmail) {
      await prisma.staff_profiles.update({
        where: { id: existingIdForEmail },
        data: {
          name: String(raw.name ?? "Staff"),
          avatar_url: toNullableString(raw.avatar_url),
        },
      });
      staffIdMap.set(id, existingIdForEmail);
    } else {
      await prisma.staff_profiles.create({
        data: {
          id,
          name: String(raw.name ?? "Staff"),
          email,
          role: String(raw.role ?? "customer"),
          status: String(raw.status ?? "active"),
          joined_at: new Date(toValidDateIso(raw.joined_at)),
          is_verified: Boolean(raw.is_verified),
          is_active: raw.is_active !== false,
          avatar_url: toNullableString(raw.avatar_url),
        },
      });
      knownStaffIds.add(id);
      existingStaffByEmail.set(email, id);
      staffIdMap.set(id, id);
    }
  }

  return Object.fromEntries(staffIdMap);
}

async function bulkUpsertTableRows(
  table: Exclude<RestoreTableName, "staff_profiles">,
  rawRows: Record<string, unknown>[],
  staffIdMapObj: Record<string, string>,
): Promise<number> {
  const rows = dedupeRowsById(rawRows);
  if (rows.length === 0) return 0;

  const staffIdMap = new Map<string, string>(Object.entries(staffIdMapObj));
  let knownStaffIds: Set<string> | null = null;
  if (table === "completed_sales") {
    const staffRows = await prisma.staff_profiles.findMany({
      select: { id: true },
    });
    knownStaffIds = new Set(staffRows.map((s) => s.id));
  }

  const resolveStaffFk = (rawStaffId: unknown): string | null => {
    if (!rawStaffId || !knownStaffIds) return null;
    const s = String(rawStaffId);
    const mapped = staffIdMap.get(s) ?? s;
    return knownStaffIds.has(mapped) ? mapped : null;
  };

  for (let i = 0; i < rows.length; i += BULK_UPSERT_BATCH_SIZE) {
    const chunk = rows.slice(i, i + BULK_UPSERT_BATCH_SIZE);

    if (table === "catalog_items") {
      const valueRows = chunk.map((raw) => {
        const id = String(raw.id);
        const purchasePrice = toNullableFiniteNumber(raw.purchase_price);
        return Prisma.sql`(
          ${id},
          ${String(raw.drug_name ?? "")},
          ${String(raw.generic_name ?? "")},
          ${String(raw.dosage ?? "")},
          ${String(raw.category ?? "otc")},
          ${Boolean(raw.is_rx)}::boolean,
          ${toFiniteNumber(raw.unit_price, 0)}::numeric,
          ${purchasePrice}::numeric,
          ${toNullableString(raw.brand_name)},
          ${toNullableString(raw.active_ingredient)},
          ${toNullableString(raw.manufacturer)},
          ${toNullableString(raw.barcode)},
          ${Math.round(toFiniteNumber(raw.quantity, 0))}::integer,
          ${Boolean(raw.in_stock)}::boolean,
          ${toNullableString(raw.image_url)},
          ${toValidDateIso(raw.created_at)}::timestamptz
        )`;
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "public"."catalog_items" (
          "id", "drug_name", "generic_name", "dosage", "category", "is_rx",
          "unit_price", "purchase_price", "brand_name", "active_ingredient",
          "manufacturer", "barcode", "quantity", "in_stock", "image_url", "created_at"
        ) VALUES ${Prisma.join(valueRows)}
        ON CONFLICT ("id") DO UPDATE SET
          "drug_name" = EXCLUDED."drug_name",
          "generic_name" = EXCLUDED."generic_name",
          "dosage" = EXCLUDED."dosage",
          "category" = EXCLUDED."category",
          "is_rx" = EXCLUDED."is_rx",
          "unit_price" = EXCLUDED."unit_price",
          "purchase_price" = EXCLUDED."purchase_price",
          "brand_name" = EXCLUDED."brand_name",
          "active_ingredient" = EXCLUDED."active_ingredient",
          "manufacturer" = EXCLUDED."manufacturer",
          "barcode" = EXCLUDED."barcode",
          "quantity" = EXCLUDED."quantity",
          "in_stock" = EXCLUDED."in_stock",
          "image_url" = EXCLUDED."image_url"
      `);
    } else if (table === "inventory") {
      const valueRows = chunk.map((raw) => {
        const id = String(raw.id);
        const purchasePrice = toNullableFiniteNumber(raw.purchase_price);
        return Prisma.sql`(
          ${id},
          ${String(raw.drug_name ?? "")},
          ${toNullableString(raw.category)},
          ${String(raw.batch_number ?? "")},
          ${toPgDateString(raw.expiry_date)}::date,
          ${Math.round(toFiniteNumber(raw.safety_threshold, 50))}::integer,
          ${toFiniteNumber(raw.unit_price, 0)}::numeric,
          ${purchasePrice}::numeric,
          ${toNullableString(raw.generic_name)},
          ${toNullableString(raw.brand_name)},
          ${toNullableString(raw.strength)},
          ${toNullableString(raw.dosage_form)},
          ${toNullableString(raw.active_ingredient)},
          ${toNullableString(raw.manufacturer)},
          ${toNullableString(raw.barcode)},
          ${Math.round(toFiniteNumber(raw.quantity, 0))}::integer,
          ${Boolean(raw.quarantined)}::boolean,
          ${toValidDateIso(raw.created_at)}::timestamptz
        )`;
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "public"."inventory" (
          "id", "drug_name", "category", "batch_number", "expiry_date",
          "safety_threshold", "unit_price", "purchase_price", "generic_name",
          "brand_name", "strength", "dosage_form", "active_ingredient",
          "manufacturer", "barcode", "quantity", "quarantined", "created_at"
        ) VALUES ${Prisma.join(valueRows)}
        ON CONFLICT ("id") DO UPDATE SET
          "drug_name" = EXCLUDED."drug_name",
          "category" = EXCLUDED."category",
          "batch_number" = EXCLUDED."batch_number",
          "expiry_date" = EXCLUDED."expiry_date",
          "safety_threshold" = EXCLUDED."safety_threshold",
          "unit_price" = EXCLUDED."unit_price",
          "purchase_price" = EXCLUDED."purchase_price",
          "generic_name" = EXCLUDED."generic_name",
          "brand_name" = EXCLUDED."brand_name",
          "strength" = EXCLUDED."strength",
          "dosage_form" = EXCLUDED."dosage_form",
          "active_ingredient" = EXCLUDED."active_ingredient",
          "manufacturer" = EXCLUDED."manufacturer",
          "barcode" = EXCLUDED."barcode",
          "quantity" = EXCLUDED."quantity",
          "quarantined" = EXCLUDED."quarantined"
      `);
    } else if (table === "prescriptions") {
      const valueRows = chunk.map((raw) => {
        const verifiedAt = toNullableValidDateIso(raw.verified_at);
        const rejectedAt = toNullableValidDateIso(raw.rejected_at);
        return Prisma.sql`(
          ${String(raw.id)},
          ${String(raw.patient_name ?? "")},
          ${String(raw.doctor_name ?? "")},
          ${toPgTextArraySql(raw.patient_history)},
          ${String(raw.drug_name ?? "")},
          ${toNullableString(raw.batch_id)},
          ${String(raw.dosage ?? "")},
          ${String(raw.prescription_text ?? "")},
          ${toNullableString(raw.conflict_warning)},
          ${String(raw.status ?? "pending")},
          ${toNullableString(raw.rejection_reason)},
          ${toValidDateIso(raw.created_at)}::timestamptz,
          ${verifiedAt}::timestamptz,
          ${rejectedAt}::timestamptz
        )`;
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "public"."prescriptions" (
          "id", "patient_name", "doctor_name", "patient_history", "drug_name",
          "batch_id", "dosage", "prescription_text", "conflict_warning",
          "status", "rejection_reason", "created_at", "verified_at", "rejected_at"
        ) VALUES ${Prisma.join(valueRows)}
        ON CONFLICT ("id") DO UPDATE SET
          "patient_name" = EXCLUDED."patient_name",
          "doctor_name" = EXCLUDED."doctor_name",
          "patient_history" = EXCLUDED."patient_history",
          "drug_name" = EXCLUDED."drug_name",
          "batch_id" = EXCLUDED."batch_id",
          "dosage" = EXCLUDED."dosage",
          "prescription_text" = EXCLUDED."prescription_text",
          "conflict_warning" = EXCLUDED."conflict_warning",
          "status" = EXCLUDED."status",
          "rejection_reason" = EXCLUDED."rejection_reason",
          "verified_at" = EXCLUDED."verified_at",
          "rejected_at" = EXCLUDED."rejected_at"
      `);
    } else if (table === "uploaded_prescriptions") {
      const valueRows = chunk.map((raw) => {
        const mappedUserId = raw.user_id
          ? staffIdMap.get(String(raw.user_id)) ?? String(raw.user_id)
          : null;
        return Prisma.sql`(
          ${String(raw.id)},
          ${String(raw.file_name ?? "")},
          ${toNullableString(raw.file_url)},
          ${String(raw.doctor_name ?? "")},
          ${toNullableString(raw.target_drug_name)},
          ${toNullableString(raw.patient_notes)},
          ${String(raw.status ?? "pending_review")},
          ${toValidDateIso(raw.uploaded_at)}::timestamptz,
          ${mappedUserId},
          ${Math.round(toFiniteNumber(raw.requested_quantity, 1))}::integer
        )`;
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "public"."uploaded_prescriptions" (
          "id", "file_name", "file_url", "doctor_name", "target_drug_name",
          "patient_notes", "status", "uploaded_at", "user_id", "requested_quantity"
        ) VALUES ${Prisma.join(valueRows)}
        ON CONFLICT ("id") DO UPDATE SET
          "file_name" = EXCLUDED."file_name",
          "file_url" = EXCLUDED."file_url",
          "doctor_name" = EXCLUDED."doctor_name",
          "target_drug_name" = EXCLUDED."target_drug_name",
          "patient_notes" = EXCLUDED."patient_notes",
          "status" = EXCLUDED."status",
          "user_id" = EXCLUDED."user_id",
          "requested_quantity" = EXCLUDED."requested_quantity"
      `);
    } else if (table === "customer_orders") {
      const valueRows = chunk.map((raw) => {
        const mappedUserId = raw.user_id
          ? staffIdMap.get(String(raw.user_id)) ?? String(raw.user_id)
          : null;
        return Prisma.sql`(
          ${String(raw.id)},
          ${String(raw.patient_name ?? "")},
          ${toPgTextArraySql(raw.items)},
          ${Boolean(raw.is_rx)}::boolean,
          ${String(raw.status ?? "placed")},
          ${toValidDateIso(raw.created_at)}::timestamptz,
          ${toValidDateIso(raw.updated_at)}::timestamptz,
          ${Boolean(raw.pickup_ready)}::boolean,
          ${toNullableString(raw.contact_full_name)},
          ${toNullableString(raw.contact_phone)},
          ${toNullableString(raw.contact_email)},
          ${toNullableString(raw.contact_address)},
          ${toNullableString(raw.contact_notes)},
          ${toNullableString(raw.prescription_file_name)},
          ${toNullableString(raw.prescription_notes)},
          ${mappedUserId},
          ${Boolean(raw.pharmacist_viewed)}::boolean
        )`;
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "public"."customer_orders" (
          "id", "patient_name", "items", "is_rx", "status", "created_at",
          "updated_at", "pickup_ready", "contact_full_name", "contact_phone",
          "contact_email", "contact_address", "contact_notes",
          "prescription_file_name", "prescription_notes", "user_id",
          "pharmacist_viewed"
        ) VALUES ${Prisma.join(valueRows)}
        ON CONFLICT ("id") DO UPDATE SET
          "patient_name" = EXCLUDED."patient_name",
          "items" = EXCLUDED."items",
          "is_rx" = EXCLUDED."is_rx",
          "status" = EXCLUDED."status",
          "updated_at" = EXCLUDED."updated_at",
          "pickup_ready" = EXCLUDED."pickup_ready",
          "contact_full_name" = EXCLUDED."contact_full_name",
          "contact_phone" = EXCLUDED."contact_phone",
          "contact_email" = EXCLUDED."contact_email",
          "contact_address" = EXCLUDED."contact_address",
          "contact_notes" = EXCLUDED."contact_notes",
          "prescription_file_name" = EXCLUDED."prescription_file_name",
          "prescription_notes" = EXCLUDED."prescription_notes",
          "user_id" = EXCLUDED."user_id",
          "pharmacist_viewed" = EXCLUDED."pharmacist_viewed"
      `);
    } else if (table === "pharmacy_orders") {
      const valueRows = chunk.map((raw) => {
        const receivedAt = toNullableValidDateIso(raw.received_at);
        const completedAt = toNullableValidDateIso(raw.completed_at);
        return Prisma.sql`(
          ${String(raw.id)},
          ${String(raw.patient_name ?? "")},
          ${toJsonString(raw.items, [])}::jsonb,
          ${toFiniteNumber(raw.subtotal, 0)}::numeric,
          ${toFiniteNumber(raw.tax, 0)}::numeric,
          ${toFiniteNumber(raw.total, 0)}::numeric,
          ${String(raw.status ?? "pending_cashier")},
          ${toNullableString(raw.created_by)},
          ${toValidDateIso(raw.created_at)}::timestamptz,
          ${toNullableString(raw.received_by)},
          ${receivedAt}::timestamptz,
          ${completedAt}::timestamptz,
          ${toNullableString(raw.sale_id)},
          ${Boolean(raw.pharmacist_viewed)}::boolean
        )`;
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "public"."pharmacy_orders" (
          "id", "patient_name", "items", "subtotal", "tax", "total", "status",
          "created_by", "created_at", "received_by", "received_at",
          "completed_at", "sale_id", "pharmacist_viewed"
        ) VALUES ${Prisma.join(valueRows)}
        ON CONFLICT ("id") DO UPDATE SET
          "patient_name" = EXCLUDED."patient_name",
          "items" = EXCLUDED."items",
          "subtotal" = EXCLUDED."subtotal",
          "tax" = EXCLUDED."tax",
          "total" = EXCLUDED."total",
          "status" = EXCLUDED."status",
          "created_by" = EXCLUDED."created_by",
          "received_by" = EXCLUDED."received_by",
          "received_at" = EXCLUDED."received_at",
          "completed_at" = EXCLUDED."completed_at",
          "sale_id" = EXCLUDED."sale_id",
          "pharmacist_viewed" = EXCLUDED."pharmacist_viewed"
      `);
    } else if (table === "completed_sales") {
      const valueRows = chunk.map((raw) => {
        const discountJson = toNullableJsonString(raw.discount);
        return Prisma.sql`(
          ${String(raw.id)},
          ${toJsonString(raw.items, [])}::jsonb,
          ${toFiniteNumber(raw.subtotal, 0)}::numeric,
          ${discountJson}::jsonb,
          ${toFiniteNumber(raw.discount_amount, 0)}::numeric,
          ${toFiniteNumber(raw.tax, 0)}::numeric,
          ${toFiniteNumber(raw.total, 0)}::numeric,
          ${String(raw.payment_method ?? "cash")},
          ${toFiniteNumber(raw.amount_tendered, 0)}::numeric,
          ${toFiniteNumber(raw.change_due, 0)}::numeric,
          ${toValidDateIso(raw.timestamp)}::timestamptz,
          ${resolveStaffFk(raw.salesperson_id)},
          ${resolveStaffFk(raw.cashier_id)}
        )`;
      });
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "public"."completed_sales" (
          "id", "items", "subtotal", "discount", "discount_amount", "tax",
          "total", "payment_method", "amount_tendered", "change_due",
          "timestamp", "salesperson_id", "cashier_id"
        ) VALUES ${Prisma.join(valueRows)}
        ON CONFLICT ("id") DO UPDATE SET
          "items" = EXCLUDED."items",
          "subtotal" = EXCLUDED."subtotal",
          "discount" = EXCLUDED."discount",
          "discount_amount" = EXCLUDED."discount_amount",
          "tax" = EXCLUDED."tax",
          "total" = EXCLUDED."total",
          "payment_method" = EXCLUDED."payment_method",
          "amount_tendered" = EXCLUDED."amount_tendered",
          "change_due" = EXCLUDED."change_due",
          "salesperson_id" = EXCLUDED."salesperson_id",
          "cashier_id" = EXCLUDED."cashier_id"
      `);
    }
  }

  return rows.length;
}

export async function parseSqlSingleTableSliceFromFile(
  filepath: string,
  targetTable: RestoreTableName,
  offset: number,
  limit: number,
): Promise<{ rows: Record<string, unknown>[]; hasMore: boolean }> {
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)));
  const detected = await detectFileTextEncoding(filepath);
  let scanPath = filepath;
  let tempUtf8Path: string | null = null;

  if (detected.encoding !== "utf8" || detected.skipBytes > 0) {
    tempUtf8Path = `${filepath}.${randomUUID()}.utf8.tmp`;
    await normalizeSqlFileToCleanUtf8(filepath, tempUtf8Path);
    scanPath = tempUtf8Path;
  }

  const stream = createReadStream(scanPath, {
    encoding: "utf8",
    highWaterMark: 64 * 1024,
  });
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  try {
    const rows: Record<string, unknown>[] = [];
    let matchedCount = 0;
    let hasMore = false;
    let inCopyBlock = false;
    let isTargetCopy = false;
    let copyCols: string[] = [];
    const stmtState = createIncrementalStatementState();

    const handleStatement = (stmt: string) => {
      if (hasMore) return;
      if (!/^INSERT\s+/i.test(stmt)) return;
      const insertMatch = stmt.match(
        /^INSERT\s+INTO\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]+)\))?\s+VALUES\s*([\s\S]+?)(?:\s+ON\s+CONFLICT[\s\S]*)?$/i,
      );
      if (!insertMatch) return;
      const tableName = stripIdentifierQuotes(insertMatch[1]);
      if (tableName !== targetTable) return;

      const cols = insertMatch[2]
        ? insertMatch[2].split(",").map(stripIdentifierQuotes)
        : DEFAULT_TABLE_COLUMNS[targetTable];
      const tuples = parseValuesTuples(insertMatch[3]);

      for (const tuple of tuples) {
        if (matchedCount >= safeOffset && rows.length < safeLimit) {
          const rowObj: Record<string, unknown> = {};
          for (let c = 0; c < cols.length && c < tuple.length; c += 1) {
            rowObj[cols[c]] = tuple[c];
          }
          rows.push(normalizeRowForTable(targetTable, rowObj));
        } else if (matchedCount >= safeOffset + safeLimit) {
          hasMore = true;
          return;
        }
        matchedCount += 1;
      }
    };

    let lineIdx = 0;
    for await (const rawLine of rl) {
      if (hasMore) break;
      if (rawLine.includes("\0")) {
        throw new Error("Backup .sql file cannot contain binary null bytes.");
      }

      const line =
        lineIdx === 0 && rawLine.charCodeAt(0) === 0xfeff
          ? rawLine.slice(1)
          : rawLine;
      lineIdx += 1;

      if (inCopyBlock) {
        if (line.trim() === "\\.") {
          inCopyBlock = false;
          isTargetCopy = false;
          copyCols = [];
        } else if (isTargetCopy && line !== "") {
          if (matchedCount >= safeOffset && rows.length < safeLimit) {
            const fields = line.split("\t");
            const rowObj: Record<string, unknown> = {};
            for (let c = 0; c < copyCols.length && c < fields.length; c += 1) {
              rowObj[copyCols[c]] = unescapeCopyField(fields[c]);
            }
            rows.push(normalizeRowForTable(targetTable, rowObj));
          } else if (matchedCount >= safeOffset + safeLimit) {
            hasMore = true;
            break;
          }
          matchedCount += 1;
        }
        continue;
      }

      if (/^\s*\\(restrict|unrestrict|connect)\b/i.test(line)) {
        continue;
      }

      const copyMatch = line.match(
        /^\s*COPY\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin\s*;\s*$/i,
      );
      if (copyMatch) {
        flushIncrementalStatementState(stmtState, handleStatement);
        if (hasMore) break;
        const tableName = stripIdentifierQuotes(copyMatch[1]);
        if (tableName === targetTable) {
          isTargetCopy = true;
          copyCols = copyMatch[2]
            ? copyMatch[2].split(",").map(stripIdentifierQuotes)
            : DEFAULT_TABLE_COLUMNS[targetTable];
        } else {
          isTargetCopy = false;
          copyCols = [];
        }
        inCopyBlock = true;
        continue;
      }

      feedSqlLineToStatements(`${line}\n`, stmtState, handleStatement);
    }

    if (!hasMore) {
      flushIncrementalStatementState(stmtState, handleStatement);
    }

    return { rows, hasMore };
  } finally {
    rl.close();
    stream.destroy();
    if (tempUtf8Path) {
      await unlink(tempUtf8Path).catch(() => {});
    }
  }
}

export async function restoreBackupTableBatch(
  filename: string,
  options: {
    table: string;
    offset?: number;
    limit?: number;
    staffIdMap?: Record<string, string>;
  },
): Promise<{
  table: RestoreTableName;
  offset: number;
  processed: number;
  hasMore: boolean;
  nextOffset: number;
  staffIdMap?: Record<string, string>;
}> {
  if (!RESTORE_TABLE_SET.has(options.table)) {
    throw new Error("Unsupported table for backup restore.");
  }
  const table = options.table as RestoreTableName;
  const offset = Math.max(0, Math.floor(Number(options.offset ?? 0)));
  const limit = Math.max(
    1,
    Math.min(1000, Math.floor(Number(options.limit ?? 500))),
  );
  const filepath = getBackupFilePath(filename);
  const fileFormat = getBackupFileFormat(filename);

  let rows: Record<string, unknown>[];
  let hasMore: boolean;
  if (fileFormat === "sql") {
    const slice = await parseSqlSingleTableSliceFromFile(
      filepath,
      table,
      offset,
      limit,
    );
    rows = slice.rows;
    hasMore = slice.hasMore;
  } else {
    const raw = await readFile(filepath, "utf8");
    const archive = validateBackupArchive(JSON.parse(raw));
    const tableRows = archive.data[table] ?? [];
    rows = tableRows.slice(offset, offset + limit);
    hasMore = tableRows.length > offset + limit;
  }

  const incomingStaffMap =
    options.staffIdMap && typeof options.staffIdMap === "object"
      ? options.staffIdMap
      : {};

  if (table === "staff_profiles") {
    const nextStaffMap = await restoreStaffProfileRows(rows, incomingStaffMap);
    return {
      table,
      offset,
      processed: rows.length,
      hasMore,
      nextOffset: offset + rows.length,
      staffIdMap: nextStaffMap,
    };
  }

  const processed = await bulkUpsertTableRows(table, rows, incomingStaffMap);
  return {
    table,
    offset,
    processed,
    hasMore,
    nextOffset: offset + rows.length,
  };
}

export async function finalizeBackupRestoreAuditLog(
  filename: string,
  actor: { id: string; role: string },
): Promise<void> {
  await prisma.audit_logs
    .create({
      data: {
        action_type: "BACKUP_RESTORED",
        user_id: actor.id,
        user_role: actor.role,
        payload_delta: `Restored pharmacy records from ${assertValidBackupFilename(filename)}`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    })
    .catch((err) => {
      console.warn("Audit log for backup restore failed:", err);
    });
}

export async function restoreFromBackupFile(
  filename: string,
  actor: { id: string; role: string },
): Promise<{ restoredCounts: Record<string, number> }> {
  const restoredCounts: Record<string, number> = {};
  let staffIdMap: Record<string, string> = {};

  for (const table of RESTORE_TABLES) {
    let offset = 0;
    let totalForTable = 0;
    while (true) {
      const res = await restoreBackupTableBatch(filename, {
        table,
        offset,
        limit: 500,
        staffIdMap,
      });
      if (res.staffIdMap) {
        staffIdMap = res.staffIdMap;
      }
      totalForTable += res.processed;
      if (!res.hasMore || res.processed === 0) break;
      offset = res.nextOffset;
    }
    restoredCounts[table] = totalForTable;
  }

  await finalizeBackupRestoreAuditLog(filename, actor);
  return { restoredCounts };
}
