import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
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
    "quantity",
    "in_stock",
    "image_url",
    "created_at",
  ],
  inventory: [
    "id",
    "drug_name",
    "batch_number",
    "expiry_date",
    "safety_threshold",
    "unit_price",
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
  let current = "";
  let i = 0;
  const len = sqlWithoutCopyBlocks.length;

  while (i < len) {
    const ch = sqlWithoutCopyBlocks[i];
    const next = i + 1 < len ? sqlWithoutCopyBlocks[i + 1] : "";

    // Line comment
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < len && sqlWithoutCopyBlocks[i] !== "\n") i += 1;
      current += " ";
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (
        i + 1 < len &&
        !(sqlWithoutCopyBlocks[i] === "*" && sqlWithoutCopyBlocks[i + 1] === "/")
      ) {
        i += 1;
      }
      i += 2;
      current += " ";
      continue;
    }

    // E'...' or '...'
    if (
      (ch === "E" || ch === "e") &&
      next === "'"
    ) {
      current += ch + next;
      i += 2;
      while (i < len) {
        const c = sqlWithoutCopyBlocks[i];
        current += c;
        if (c === "\\" && i + 1 < len) {
          current += sqlWithoutCopyBlocks[i + 1];
          i += 2;
          continue;
        }
        if (c === "'") {
          if (i + 1 < len && sqlWithoutCopyBlocks[i + 1] === "'") {
            current += "'";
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

    if (ch === "'") {
      current += ch;
      i += 1;
      while (i < len) {
        const c = sqlWithoutCopyBlocks[i];
        current += c;
        if (c === "'") {
          if (i + 1 < len && sqlWithoutCopyBlocks[i + 1] === "'") {
            current += "'";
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

    if (ch === '"') {
      current += ch;
      i += 1;
      while (i < len) {
        const c = sqlWithoutCopyBlocks[i];
        current += c;
        if (c === '"') {
          if (i + 1 < len && sqlWithoutCopyBlocks[i + 1] === '"') {
            current += '"';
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

    // Dollar-quoted string $tag$...$tag$
    if (ch === "$") {
      const tagMatch = sqlWithoutCopyBlocks
        .slice(i)
        .match(/^\$([a-zA-Z0-9_]*)\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        const endIdx = sqlWithoutCopyBlocks.indexOf(tag, i + tag.length);
        if (endIdx !== -1) {
          current += sqlWithoutCopyBlocks.slice(i, endIdx + tag.length);
          i = endIdx + tag.length;
          continue;
        }
      }
    }

    if (ch === ";") {
      const trimmed = current.trim();
      if (trimmed) {
        statements.push(trimmed);
      }
      current = "";
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  const tail = current.trim();
  if (tail) {
    statements.push(tail);
  }
  return statements;
}

function parseSqlValueExpression(
  input: string,
  startIndex: number,
): { value: unknown; nextIndex: number } {
  const len = input.length;
  let i = startIndex;
  while (i < len && /\s/.test(input[i])) i += 1;

  const skipTypeCast = (idx: number): number => {
    let k = idx;
    while (k < len && /\s/.test(input[k])) k += 1;
    if (k + 1 < len && input[k] === ":" && input[k + 1] === ":") {
      k += 2;
      while (k < len && !/[,)]/.test(input[k])) {
        if (input[k] === "(") {
          while (k < len && input[k] !== ")") k += 1;
        }
        k += 1;
      }
    }
    return k;
  };

  if (i >= len) {
    return { value: null, nextIndex: i };
  }

  // E'...'
  if ((input[i] === "E" || input[i] === "e") && input[i + 1] === "'") {
    i += 2;
    let str = "";
    while (i < len) {
      const c = input[i];
      if (c === "\\" && i + 1 < len) {
        const next = input[i + 1];
        i += 2;
        switch (next) {
          case "n":
            str += "\n";
            break;
          case "r":
            str += "\r";
            break;
          case "t":
            str += "\t";
            break;
          case "b":
            str += "\b";
            break;
          case "f":
            str += "\f";
            break;
          default:
            str += next;
        }
        continue;
      }
      if (c === "'") {
        if (i + 1 < len && input[i + 1] === "'") {
          str += "'";
          i += 2;
          continue;
        }
        i += 1;
        break;
      }
      str += c;
      i += 1;
    }
    return { value: str, nextIndex: skipTypeCast(i) };
  }

  // '...'
  if (input[i] === "'") {
    i += 1;
    let str = "";
    while (i < len) {
      const c = input[i];
      if (c === "'") {
        if (i + 1 < len && input[i + 1] === "'") {
          str += "'";
          i += 2;
          continue;
        }
        i += 1;
        break;
      }
      str += c;
      i += 1;
    }
    return { value: str, nextIndex: skipTypeCast(i) };
  }

  // $tag$...$tag$
  if (input[i] === "$") {
    const tagMatch = input.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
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
  if (/^ARRAY\s*\[/i.test(input.slice(i))) {
    const bracketPos = input.indexOf("[", i);
    let k = bracketPos + 1;
    const arr: unknown[] = [];
    while (k < len) {
      while (k < len && /\s/.test(input[k])) k += 1;
      if (input[k] === "]") {
        k += 1;
        break;
      }
      const parsed = parseSqlValueExpression(input, k);
      arr.push(parsed.value);
      k = parsed.nextIndex;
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

  // Bare token (NULL, TRUE, FALSE, number, etc.)
  const tokenStart = i;
  while (i < len && !/[,)]/.test(input[i])) {
    if (input[i] === ":" && input[i + 1] === ":") break;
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
      if (valuesClause[i] === ")") {
        i += 1;
        break;
      }
      const parsed = parseSqlValueExpression(valuesClause, i);
      tuple.push(parsed.value);
      i = parsed.nextIndex;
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

export function parseSqlBackup(rawSql: string): BackupArchive {
  if (rawSql.includes("\0")) {
    throw new Error("Backup .sql file cannot contain binary null bytes.");
  }

  const normalized = rawSql.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const headerMeta: Record<string, string> = {};
  for (const line of normalized.split("\n").slice(0, 40)) {
    const match = line.match(/^--\s*([A-Za-z0-9_]+):\s*(.*)$/);
    if (match) {
      headerMeta[match[1].toLowerCase()] = match[2].trim();
    }
  }

  const data = createEmptyTables();
  const tableSet = new Set<string>(BACKUP_TABLES);
  let recognizedTableStatements = 0;

  // 1. Extract COPY ... FROM stdin; blocks first before stripping comments
  const lines = normalized.split("\n");
  const nonCopyLines: string[] = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const copyMatch = line.match(
      /^\s*COPY\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]*)\))?\s+FROM\s+stdin\s*;\s*$/i,
    );
    if (copyMatch) {
      const tableName = stripIdentifierQuotes(copyMatch[1]);
      const cols = copyMatch[2]
        ? copyMatch[2].split(",").map(stripIdentifierQuotes)
        : (tableSet.has(tableName)
            ? DEFAULT_TABLE_COLUMNS[tableName as keyof BackupDataTables]
            : []);
      const isSupportedTable = tableSet.has(tableName);
      if (isSupportedTable) recognizedTableStatements += 1;

      idx += 1;
      while (idx < lines.length && lines[idx] !== "\\.") {
        const dataLine = lines[idx];
        if (isSupportedTable && dataLine !== "") {
          const fields = dataLine.split("\t");
          const rowObj: Record<string, unknown> = {};
          for (let c = 0; c < cols.length && c < fields.length; c += 1) {
            rowObj[cols[c]] = unescapeCopyField(fields[c]);
          }
          const typedTable = tableName as keyof BackupDataTables;
          data[typedTable].push(normalizeRowForTable(typedTable, rowObj));
        }
        idx += 1;
      }
      continue;
    }
    nonCopyLines.push(line);
  }

  // 2. Parse INSERT INTO statements
  const statements = splitSqlStatements(nonCopyLines.join("\n"));
  for (const stmt of statements) {
    const insertMatch = stmt.match(
      /^INSERT\s+INTO\s+(?:(?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"?)\s*(?:\(([^)]+)\))?\s+VALUES\s*([\s\S]+?)(?:\s+ON\s+CONFLICT[\s\S]*)?$/i,
    );
    if (!insertMatch) continue;

    const tableName = stripIdentifierQuotes(insertMatch[1]);
    if (!tableSet.has(tableName)) continue;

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
  }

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

export async function listBackupSummaries(): Promise<BackupSummary[]> {
  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const entries = await readdir(dir);
  const summaries: BackupSummary[] = [];

  for (const entry of entries) {
    const lower = entry.toLowerCase();
    if (!lower.endsWith(".sql") && !lower.endsWith(".json")) continue;
    try {
      const filepath = getBackupFilePath(entry);
      const [fileStat, rawText] = await Promise.all([
        stat(filepath),
        readFile(filepath, "utf8"),
      ]);
      const format = getBackupFileFormat(entry);
      const archive =
        format === "sql"
          ? parseSqlBackup(rawText)
          : validateBackupArchive(JSON.parse(rawText));
      summaries.push(
        summarizeArchive(
          entry,
          format,
          archive,
          fileStat.size,
          archive.source ?? (format === "sql" && archive.createdBy.id === "sql-import" ? "uploaded" : undefined),
        ),
      );
    } catch {
      // Skip invalid/corrupt non-backup files
    }
  }

  return summaries.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export async function createAndSaveBackup(
  actor: { id: string; email: string; name: string; role: string },
  notes?: string,
  fileFormat: BackupFileFormat = "sql",
): Promise<BackupSummary> {
  const [
    catalogItems,
    inventoryRows,
    prescriptions,
    uploadedPrescriptions,
    customerOrders,
    pharmacyOrders,
    completedSales,
    staffProfiles,
    auditLogs,
  ] = await Promise.all([
    prisma.catalog_items.findMany({ orderBy: { created_at: "asc" } }),
    prisma.inventory.findMany({ orderBy: { created_at: "asc" } }),
    prisma.prescriptions.findMany({ orderBy: { created_at: "asc" } }),
    prisma.uploaded_prescriptions.findMany({ orderBy: { uploaded_at: "asc" } }),
    prisma.customer_orders.findMany({ orderBy: { created_at: "asc" } }),
    prisma.pharmacy_orders.findMany({ orderBy: { created_at: "asc" } }),
    prisma.completed_sales.findMany({ orderBy: { timestamp: "asc" } }),
    prisma.staff_profiles.findMany({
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
      orderBy: { joined_at: "asc" },
    }),
    prisma.audit_logs.findMany({ orderBy: { timestamp: "asc" } }),
  ]);

  const data: BackupDataTables = toSerializable({
    catalog_items: catalogItems,
    inventory: inventoryRows,
    prescriptions,
    uploaded_prescriptions: uploadedPrescriptions,
    customer_orders: customerOrders,
    pharmacy_orders: pharmacyOrders,
    completed_sales: completedSales,
    staff_profiles: staffProfiles,
    audit_logs: auditLogs,
  });

  const createdAt = new Date().toISOString();
  const cleanNotes = notes?.trim() ? notes.trim().slice(0, 200) : undefined;
  const archive: BackupArchive = {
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
    checksum: computeBackupChecksum(data),
    counts: buildCounts(data),
    data,
  };

  const timestampSlug = createdAt.replace(/[:.]/g, "-");
  const shortId = randomUUID().slice(0, 8);
  const ext = fileFormat === "json" ? "json" : "sql";
  const filename = `alem-pharmacy-backup-${timestampSlug}-${shortId}.${ext}`;

  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const filepath = getBackupFilePath(filename);
  const serialized =
    ext === "sql" ? renderSqlBackup(archive) : JSON.stringify(archive, null, 2);
  await writeFile(filepath, serialized, { encoding: "utf8", flag: "wx" });

  const totalRecords = Object.values(archive.counts).reduce((s, n) => s + n, 0);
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

  return summarizeArchive(
    filename,
    ext,
    archive,
    Buffer.byteLength(serialized, "utf8"),
  );
}

export async function saveUploadedBackupFile(
  file: File,
  actor: { id: string; email: string; name: string; role: string },
  notes?: string,
): Promise<BackupSummary> {
  if (file.size <= 0 || file.size > MAX_BACKUP_UPLOAD_BYTES) {
    throw new Error("Backup file must be between 1 byte and 25 MB.");
  }

  const lowerName = file.name.toLowerCase();
  const isSql = lowerName.endsWith(".sql");
  const isJson = lowerName.endsWith(".json");
  if (!isSql && !isJson) {
    throw new Error("Only .sql or .json backup files are supported.");
  }

  const rawText = await file.text();
  const cleanNotes = notes?.trim() ? notes.trim().slice(0, 200) : undefined;
  let storedArchive: BackupArchive;
  let serialized: string;

  if (isSql) {
    const parsedSql = parseSqlBackup(rawText);
    storedArchive = {
      ...parsedSql,
      source: "uploaded",
      ...(cleanNotes ? { notes: cleanNotes } : {}),
    };
    const isAlemHeader = rawText.includes(SQL_BACKUP_HEADER);
    if (isAlemHeader) {
      serialized = rawText;
    } else {
      const noteLine = cleanNotes
        ? `-- Notes: ${sanitizeCommentValue(cleanNotes)}\n`
        : "";
      serialized =
        `-- Source: uploaded\n` +
        `-- CreatedByEmail: ${sanitizeCommentValue(actor.email)}\n` +
        `-- CreatedByName: ${sanitizeCommentValue(actor.name)}\n` +
        noteLine +
        rawText;
    }
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error("Uploaded .json file is not valid JSON.");
    }
    const validated = validateBackupArchive(parsed);
    storedArchive = {
      ...validated,
      source: "uploaded",
      ...(cleanNotes || validated.notes
        ? { notes: cleanNotes ?? validated.notes }
        : {}),
    };
    serialized = JSON.stringify(storedArchive, null, 2);
  }

  const ext: BackupFileFormat = isSql ? "sql" : "json";
  const baseSlug = file.name
    .replace(/\.(sql|json)$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const shortId = randomUUID().slice(0, 8);
  const filename = `${baseSlug || "uploaded-backup"}-${shortId}.${ext}`;

  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const filepath = getBackupFilePath(filename);
  await writeFile(filepath, serialized, { encoding: "utf8", flag: "wx" });

  const totalRecords = Object.values(storedArchive.counts).reduce(
    (s, n) => s + n,
    0,
  );
  await prisma.audit_logs
    .create({
      data: {
        action_type: "BACKUP_UPLOADED",
        user_id: actor.id,
        user_role: actor.role,
        payload_delta: `Added ${ext.toUpperCase()} backup file ${filename} to site (${totalRecords} records)`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    })
    .catch((err) => {
      console.warn("Audit log for backup upload failed:", err);
    });

  return summarizeArchive(
    filename,
    ext,
    storedArchive,
    Buffer.byteLength(serialized, "utf8"),
    "uploaded",
  );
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

export async function restoreFromBackupFile(
  filename: string,
  actor: { id: string; role: string },
): Promise<{ restoredCounts: Record<string, number> }> {
  const { archive } = await readBackupFile(filename);
  const { data } = archive;

  await prisma.$transaction(async (tx) => {
    const staffIdMap = new Map<string, string>();
    const existingStaffRows = await tx.staff_profiles.findMany({
      select: { id: true, email: true },
    });
    const knownStaffIds = new Set(existingStaffRows.map((s) => s.id));
    const existingStaffByEmail = new Map(
      existingStaffRows.map((s) => [s.email.trim().toLowerCase(), s.id]),
    );

    for (const raw of data.staff_profiles) {
      const id = String(raw.id ?? "").trim();
      const email = String(raw.email ?? "").trim().toLowerCase();
      if (!id || !email) continue;

      const existingById = knownStaffIds.has(id);
      const existingIdForEmail = existingStaffByEmail.get(email);

      if (existingById) {
        await tx.staff_profiles.update({
          where: { id },
          data: {
            name: String(raw.name ?? "Staff"),
            avatar_url: raw.avatar_url ? String(raw.avatar_url) : null,
          },
        });
        staffIdMap.set(id, id);
      } else if (existingIdForEmail) {
        await tx.staff_profiles.update({
          where: { id: existingIdForEmail },
          data: {
            name: String(raw.name ?? "Staff"),
            avatar_url: raw.avatar_url ? String(raw.avatar_url) : null,
          },
        });
        staffIdMap.set(id, existingIdForEmail);
      } else {
        await tx.staff_profiles.create({
          data: {
            id,
            name: String(raw.name ?? "Staff"),
            email,
            role: String(raw.role ?? "customer"),
            status: String(raw.status ?? "active"),
            joined_at: raw.joined_at ? new Date(String(raw.joined_at)) : new Date(),
            is_verified: Boolean(raw.is_verified),
            is_active: raw.is_active !== false,
            avatar_url: raw.avatar_url ? String(raw.avatar_url) : null,
          },
        });
        knownStaffIds.add(id);
        existingStaffByEmail.set(email, id);
        staffIdMap.set(id, id);
      }
    }

    for (const raw of data.catalog_items) {
      const id = String(raw.id ?? "");
      if (!id) continue;
      await tx.catalog_items.upsert({
        where: { id },
        create: {
          id,
          drug_name: String(raw.drug_name ?? ""),
          generic_name: String(raw.generic_name ?? ""),
          dosage: String(raw.dosage ?? ""),
          category: String(raw.category ?? "otc"),
          is_rx: Boolean(raw.is_rx),
          unit_price: Number(raw.unit_price ?? 0),
          quantity: Number(raw.quantity ?? 0),
          in_stock: Boolean(raw.in_stock),
          image_url: raw.image_url ? String(raw.image_url) : null,
          created_at: raw.created_at ? new Date(String(raw.created_at)) : new Date(),
        },
        update: {
          drug_name: String(raw.drug_name ?? ""),
          generic_name: String(raw.generic_name ?? ""),
          dosage: String(raw.dosage ?? ""),
          category: String(raw.category ?? "otc"),
          is_rx: Boolean(raw.is_rx),
          unit_price: Number(raw.unit_price ?? 0),
          quantity: Number(raw.quantity ?? 0),
          in_stock: Boolean(raw.in_stock),
          image_url: raw.image_url ? String(raw.image_url) : null,
        },
      });
    }

    for (const raw of data.inventory) {
      const id = String(raw.id ?? "");
      if (!id) continue;
      await tx.inventory.upsert({
        where: { id },
        create: {
          id,
          drug_name: String(raw.drug_name ?? ""),
          batch_number: String(raw.batch_number ?? ""),
          expiry_date: raw.expiry_date ? new Date(String(raw.expiry_date)) : new Date(),
          safety_threshold: Number(raw.safety_threshold ?? 50),
          unit_price: Number(raw.unit_price ?? 0),
          quantity: Number(raw.quantity ?? 0),
          quarantined: Boolean(raw.quarantined),
          created_at: raw.created_at ? new Date(String(raw.created_at)) : new Date(),
        },
        update: {
          drug_name: String(raw.drug_name ?? ""),
          batch_number: String(raw.batch_number ?? ""),
          expiry_date: raw.expiry_date ? new Date(String(raw.expiry_date)) : new Date(),
          safety_threshold: Number(raw.safety_threshold ?? 50),
          unit_price: Number(raw.unit_price ?? 0),
          quantity: Number(raw.quantity ?? 0),
          quarantined: Boolean(raw.quarantined),
        },
      });
    }

    for (const raw of data.prescriptions) {
      const id = String(raw.id ?? "");
      if (!id) continue;
      await tx.prescriptions.upsert({
        where: { id },
        create: {
          id,
          patient_name: String(raw.patient_name ?? ""),
          doctor_name: String(raw.doctor_name ?? ""),
          patient_history: Array.isArray(raw.patient_history)
            ? raw.patient_history.map(String)
            : [],
          drug_name: String(raw.drug_name ?? ""),
          batch_id: raw.batch_id ? String(raw.batch_id) : null,
          dosage: String(raw.dosage ?? ""),
          prescription_text: String(raw.prescription_text ?? ""),
          conflict_warning: raw.conflict_warning ? String(raw.conflict_warning) : null,
          status: String(raw.status ?? "pending"),
          rejection_reason: raw.rejection_reason ? String(raw.rejection_reason) : null,
          created_at: raw.created_at ? new Date(String(raw.created_at)) : new Date(),
          verified_at: raw.verified_at ? new Date(String(raw.verified_at)) : null,
          rejected_at: raw.rejected_at ? new Date(String(raw.rejected_at)) : null,
        },
        update: {
          patient_name: String(raw.patient_name ?? ""),
          doctor_name: String(raw.doctor_name ?? ""),
          patient_history: Array.isArray(raw.patient_history)
            ? raw.patient_history.map(String)
            : [],
          drug_name: String(raw.drug_name ?? ""),
          batch_id: raw.batch_id ? String(raw.batch_id) : null,
          dosage: String(raw.dosage ?? ""),
          prescription_text: String(raw.prescription_text ?? ""),
          conflict_warning: raw.conflict_warning ? String(raw.conflict_warning) : null,
          status: String(raw.status ?? "pending"),
          rejection_reason: raw.rejection_reason ? String(raw.rejection_reason) : null,
          verified_at: raw.verified_at ? new Date(String(raw.verified_at)) : null,
          rejected_at: raw.rejected_at ? new Date(String(raw.rejected_at)) : null,
        },
      });
    }

    for (const raw of data.uploaded_prescriptions) {
      const id = String(raw.id ?? "");
      if (!id) continue;
      const mappedUserId = raw.user_id
        ? staffIdMap.get(String(raw.user_id)) ?? String(raw.user_id)
        : null;
      await tx.uploaded_prescriptions.upsert({
        where: { id },
        create: {
          id,
          file_name: String(raw.file_name ?? ""),
          file_url: raw.file_url ? String(raw.file_url) : null,
          doctor_name: String(raw.doctor_name ?? ""),
          target_drug_name: raw.target_drug_name ? String(raw.target_drug_name) : null,
          patient_notes: raw.patient_notes ? String(raw.patient_notes) : null,
          status: String(raw.status ?? "pending_review"),
          uploaded_at: raw.uploaded_at ? new Date(String(raw.uploaded_at)) : new Date(),
          user_id: mappedUserId,
          requested_quantity: Number(raw.requested_quantity ?? 1),
        },
        update: {
          file_name: String(raw.file_name ?? ""),
          file_url: raw.file_url ? String(raw.file_url) : null,
          doctor_name: String(raw.doctor_name ?? ""),
          target_drug_name: raw.target_drug_name ? String(raw.target_drug_name) : null,
          patient_notes: raw.patient_notes ? String(raw.patient_notes) : null,
          status: String(raw.status ?? "pending_review"),
          user_id: mappedUserId,
          requested_quantity: Number(raw.requested_quantity ?? 1),
        },
      });
    }

    for (const raw of data.customer_orders) {
      const id = String(raw.id ?? "");
      if (!id) continue;
      const mappedUserId = raw.user_id
        ? staffIdMap.get(String(raw.user_id)) ?? String(raw.user_id)
        : null;
      await tx.customer_orders.upsert({
        where: { id },
        create: {
          id,
          patient_name: String(raw.patient_name ?? ""),
          items: Array.isArray(raw.items) ? raw.items.map(String) : [],
          is_rx: Boolean(raw.is_rx),
          status: String(raw.status ?? "placed"),
          created_at: raw.created_at ? new Date(String(raw.created_at)) : new Date(),
          updated_at: raw.updated_at ? new Date(String(raw.updated_at)) : new Date(),
          pickup_ready: Boolean(raw.pickup_ready),
          contact_full_name: raw.contact_full_name ? String(raw.contact_full_name) : null,
          contact_phone: raw.contact_phone ? String(raw.contact_phone) : null,
          contact_email: raw.contact_email ? String(raw.contact_email) : null,
          contact_address: raw.contact_address ? String(raw.contact_address) : null,
          contact_notes: raw.contact_notes ? String(raw.contact_notes) : null,
          prescription_file_name: raw.prescription_file_name
            ? String(raw.prescription_file_name)
            : null,
          prescription_notes: raw.prescription_notes
            ? String(raw.prescription_notes)
            : null,
          user_id: mappedUserId,
          pharmacist_viewed: Boolean(raw.pharmacist_viewed),
        },
        update: {
          patient_name: String(raw.patient_name ?? ""),
          items: Array.isArray(raw.items) ? raw.items.map(String) : [],
          is_rx: Boolean(raw.is_rx),
          status: String(raw.status ?? "placed"),
          updated_at: raw.updated_at ? new Date(String(raw.updated_at)) : new Date(),
          pickup_ready: Boolean(raw.pickup_ready),
          contact_full_name: raw.contact_full_name ? String(raw.contact_full_name) : null,
          contact_phone: raw.contact_phone ? String(raw.contact_phone) : null,
          contact_email: raw.contact_email ? String(raw.contact_email) : null,
          contact_address: raw.contact_address ? String(raw.contact_address) : null,
          contact_notes: raw.contact_notes ? String(raw.contact_notes) : null,
          prescription_file_name: raw.prescription_file_name
            ? String(raw.prescription_file_name)
            : null,
          prescription_notes: raw.prescription_notes
            ? String(raw.prescription_notes)
            : null,
          user_id: mappedUserId,
          pharmacist_viewed: Boolean(raw.pharmacist_viewed),
        },
      });
    }

    for (const raw of data.pharmacy_orders) {
      const id = String(raw.id ?? "");
      if (!id) continue;
      await tx.pharmacy_orders.upsert({
        where: { id },
        create: {
          id,
          patient_name: String(raw.patient_name ?? ""),
          items: (raw.items ?? []) as any,
          subtotal: Number(raw.subtotal ?? 0),
          tax: Number(raw.tax ?? 0),
          total: Number(raw.total ?? 0),
          status: String(raw.status ?? "pending_cashier"),
          created_by: raw.created_by ? String(raw.created_by) : null,
          created_at: raw.created_at ? new Date(String(raw.created_at)) : new Date(),
          received_by: raw.received_by ? String(raw.received_by) : null,
          received_at: raw.received_at ? new Date(String(raw.received_at)) : null,
          completed_at: raw.completed_at ? new Date(String(raw.completed_at)) : null,
          sale_id: raw.sale_id ? String(raw.sale_id) : null,
          pharmacist_viewed: Boolean(raw.pharmacist_viewed),
        },
        update: {
          patient_name: String(raw.patient_name ?? ""),
          items: (raw.items ?? []) as any,
          subtotal: Number(raw.subtotal ?? 0),
          tax: Number(raw.tax ?? 0),
          total: Number(raw.total ?? 0),
          status: String(raw.status ?? "pending_cashier"),
          created_by: raw.created_by ? String(raw.created_by) : null,
          received_by: raw.received_by ? String(raw.received_by) : null,
          received_at: raw.received_at ? new Date(String(raw.received_at)) : null,
          completed_at: raw.completed_at ? new Date(String(raw.completed_at)) : null,
          sale_id: raw.sale_id ? String(raw.sale_id) : null,
          pharmacist_viewed: Boolean(raw.pharmacist_viewed),
        },
      });
    }

    for (const raw of data.completed_sales) {
      const id = String(raw.id ?? "");
      if (!id) continue;
      const resolveStaffFk = (rawStaffId: unknown): string | null => {
        if (!rawStaffId) return null;
        const s = String(rawStaffId);
        const mapped = staffIdMap.get(s) ?? s;
        return knownStaffIds.has(mapped) ? mapped : null;
      };
      const salespersonId = resolveStaffFk(raw.salesperson_id);
      const cashierId = resolveStaffFk(raw.cashier_id);

      await tx.completed_sales.upsert({
        where: { id },
        create: {
          id,
          items: (raw.items ?? []) as any,
          subtotal: Number(raw.subtotal ?? 0),
          discount: (raw.discount ?? null) as any,
          discount_amount: Number(raw.discount_amount ?? 0),
          tax: Number(raw.tax ?? 0),
          total: Number(raw.total ?? 0),
          payment_method: String(raw.payment_method ?? "cash"),
          amount_tendered: Number(raw.amount_tendered ?? 0),
          change_due: Number(raw.change_due ?? 0),
          timestamp: raw.timestamp ? new Date(String(raw.timestamp)) : new Date(),
          salesperson_id: salespersonId,
          cashier_id: cashierId,
        },
        update: {
          items: (raw.items ?? []) as any,
          subtotal: Number(raw.subtotal ?? 0),
          discount: (raw.discount ?? null) as any,
          discount_amount: Number(raw.discount_amount ?? 0),
          tax: Number(raw.tax ?? 0),
          total: Number(raw.total ?? 0),
          payment_method: String(raw.payment_method ?? "cash"),
          amount_tendered: Number(raw.amount_tendered ?? 0),
          change_due: Number(raw.change_due ?? 0),
          salesperson_id: salespersonId,
          cashier_id: cashierId,
        },
      });
    }

    await tx.audit_logs.create({
      data: {
        action_type: "BACKUP_RESTORED",
        user_id: actor.id,
        user_role: actor.role,
        payload_delta: `Restored pharmacy records from ${assertValidBackupFilename(filename)}`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    });
  });

  return { restoredCounts: archive.counts };
}
