import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/prisma";

export const BACKUP_FORMAT = "alem-pharmacy-backup" as const;
export const BACKUP_VERSION = 1 as const;
export const MAX_BACKUP_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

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

export function getBackupsDirectory(): string {
  return path.join(
    process.env.DATA_DIR || path.join(process.cwd(), "data", "uploads"),
    "backups",
  );
}

export function assertValidBackupFilename(filename: string): string {
  const base = path.basename(filename);
  if (
    base !== filename ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,160}\.json$/i.test(base)
  ) {
    throw new Error("Invalid backup filename.");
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

function toSerializable<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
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
  const requiredTables: (keyof BackupDataTables)[] = [
    "catalog_items",
    "inventory",
    "prescriptions",
    "uploaded_prescriptions",
    "customer_orders",
    "pharmacy_orders",
    "completed_sales",
    "staff_profiles",
    "audit_logs",
  ];

  for (const table of requiredTables) {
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
    counts: {
      catalog_items: typedData.catalog_items.length,
      inventory: typedData.inventory.length,
      prescriptions: typedData.prescriptions.length,
      uploaded_prescriptions: typedData.uploaded_prescriptions.length,
      customer_orders: typedData.customer_orders.length,
      pharmacy_orders: typedData.pharmacy_orders.length,
      completed_sales: typedData.completed_sales.length,
      staff_profiles: typedData.staff_profiles.length,
      audit_logs: typedData.audit_logs.length,
    },
    data: typedData,
  };
}

function summarizeArchive(
  filename: string,
  archive: BackupArchive,
  sizeBytes: number,
): BackupSummary {
  const counts = archive.counts;
  const totalRecords = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return {
    filename,
    createdAt: archive.createdAt,
    createdBy: archive.createdBy,
    notes: archive.notes,
    source: archive.source ?? "generated",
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
    if (!entry.toLowerCase().endsWith(".json")) continue;
    try {
      const filepath = getBackupFilePath(entry);
      const [fileStat, rawText] = await Promise.all([
        stat(filepath),
        readFile(filepath, "utf8"),
      ]);
      const archive = validateBackupArchive(JSON.parse(rawText));
      summaries.push(summarizeArchive(entry, archive, fileStat.size));
    } catch {
      // Skip invalid/corrupt non-backup JSON files
    }
  }

  return summaries.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export async function createAndSaveBackup(
  actor: { id: string; email: string; name: string; role: string },
  notes?: string,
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
    counts: {
      catalog_items: data.catalog_items.length,
      inventory: data.inventory.length,
      prescriptions: data.prescriptions.length,
      uploaded_prescriptions: data.uploaded_prescriptions.length,
      customer_orders: data.customer_orders.length,
      pharmacy_orders: data.pharmacy_orders.length,
      completed_sales: data.completed_sales.length,
      staff_profiles: data.staff_profiles.length,
      audit_logs: data.audit_logs.length,
    },
    data,
  };

  const timestampSlug = createdAt.replace(/[:.]/g, "-");
  const shortId = randomUUID().slice(0, 8);
  const filename = `alem-pharmacy-backup-${timestampSlug}-${shortId}.json`;

  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const filepath = getBackupFilePath(filename);
  const serialized = JSON.stringify(archive, null, 2);
  await writeFile(filepath, serialized, { encoding: "utf8", flag: "wx" });

  const totalRecords = Object.values(archive.counts).reduce((s, n) => s + n, 0);
  await prisma.audit_logs
    .create({
      data: {
        action_type: "BACKUP_CREATED",
        user_id: actor.id,
        user_role: actor.role,
        payload_delta: `Created backup ${filename} (${totalRecords} records)`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    })
    .catch((err) => {
      console.warn("Audit log for backup creation failed:", err);
    });

  return summarizeArchive(filename, archive, Buffer.byteLength(serialized, "utf8"));
}

export async function saveUploadedBackupFile(
  file: File,
  actor: { id: string; email: string; name: string; role: string },
  notes?: string,
): Promise<BackupSummary> {
  if (file.size <= 0 || file.size > MAX_BACKUP_UPLOAD_BYTES) {
    throw new Error("Backup file must be between 1 byte and 25 MB.");
  }
  if (!file.name.toLowerCase().endsWith(".json")) {
    throw new Error("Only .json Alem Pharmacy backup files are supported.");
  }

  const rawText = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Uploaded file is not valid JSON.");
  }

  const validated = validateBackupArchive(parsed);
  const cleanNotes = notes?.trim()
    ? notes.trim().slice(0, 200)
    : validated.notes;

  const storedArchive: BackupArchive = {
    ...validated,
    source: "uploaded",
    ...(cleanNotes ? { notes: cleanNotes } : {}),
  };

  const baseSlug = file.name
    .replace(/\.json$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const shortId = randomUUID().slice(0, 8);
  const filename = `${baseSlug || "uploaded-backup"}-${shortId}.json`;

  const dir = getBackupsDirectory();
  await mkdir(dir, { recursive: true });
  const filepath = getBackupFilePath(filename);
  const serialized = JSON.stringify(storedArchive, null, 2);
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
        payload_delta: `Added backup file ${filename} to site (${totalRecords} records)`,
        performed_by: isUuid(actor.id) ? actor.id : null,
        table_name: "backups",
      },
    })
    .catch((err) => {
      console.warn("Audit log for backup upload failed:", err);
    });

  return summarizeArchive(
    filename,
    storedArchive,
    Buffer.byteLength(serialized, "utf8"),
  );
}

export async function readBackupFile(filename: string): Promise<{
  filepath: string;
  content: string;
  archive: BackupArchive;
}> {
  const filepath = getBackupFilePath(filename);
  const content = await readFile(filepath, "utf8");
  const archive = validateBackupArchive(JSON.parse(content));
  return { filepath, content, archive };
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
    for (const raw of data.staff_profiles) {
      const id = String(raw.id ?? "");
      const email = String(raw.email ?? "").trim().toLowerCase();
      if (!id || !email) continue;
      await tx.staff_profiles.upsert({
        where: { id },
        create: {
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
        update: {
          name: String(raw.name ?? "Staff"),
          avatar_url: raw.avatar_url ? String(raw.avatar_url) : null,
        },
      });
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
          user_id: raw.user_id ? String(raw.user_id) : null,
          requested_quantity: Number(raw.requested_quantity ?? 1),
        },
        update: {
          file_name: String(raw.file_name ?? ""),
          file_url: raw.file_url ? String(raw.file_url) : null,
          doctor_name: String(raw.doctor_name ?? ""),
          target_drug_name: raw.target_drug_name ? String(raw.target_drug_name) : null,
          patient_notes: raw.patient_notes ? String(raw.patient_notes) : null,
          status: String(raw.status ?? "pending_review"),
          user_id: raw.user_id ? String(raw.user_id) : null,
          requested_quantity: Number(raw.requested_quantity ?? 1),
        },
      });
    }

    for (const raw of data.customer_orders) {
      const id = String(raw.id ?? "");
      if (!id) continue;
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
          user_id: raw.user_id ? String(raw.user_id) : null,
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
          user_id: raw.user_id ? String(raw.user_id) : null,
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
          salesperson_id: raw.salesperson_id ? String(raw.salesperson_id) : null,
          cashier_id: raw.cashier_id ? String(raw.cashier_id) : null,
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
          salesperson_id: raw.salesperson_id ? String(raw.salesperson_id) : null,
          cashier_id: raw.cashier_id ? String(raw.cashier_id) : null,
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
