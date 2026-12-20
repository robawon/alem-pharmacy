/**
 * lib/db.ts
 * Database helper functions — API wrappers mapping PostgreSQL rows to app types.
 */
import type {
  AuditLogEntry, CatalogItem, CustomerOrder, Prescription,
  SaleRecord, StaffProfile, StockBatch, CustomerContactInfo,
  InPersonOrder, InPersonOrderStatus,
  ScannerCommitSummary, ScannerDocumentType, ScannerDraftRecord, ScannerDraftStatus,
  ScannerMedicineRow, ScannerSourcePage,
} from "./types";

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!(init?.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    headers,
    cache: "no-store",
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) {
    const err = new Error(result.message || result.error || `Request failed: ${response.status}`) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  return (Object.prototype.hasOwnProperty.call(result, "data") ? result.data : result) as T;
}

// ── Mappers ─────────────────────────────────────────────────────────────────

function toStockBatch(r: any): StockBatch {
  return {
    id: r.id, drugName: r.drug_name, batchNumber: r.batch_number,
    expiryDate: r.expiry_date, safetyThreshold: r.safety_threshold,
    unitPrice: Number(r.unit_price),
    purchasePrice: r.purchase_price !== null && r.purchase_price !== undefined ? Number(r.purchase_price) : undefined,
    genericName: r.generic_name ?? undefined,
    brandName: r.brand_name ?? undefined,
    strength: r.strength ?? undefined,
    dosageForm: r.dosage_form ?? undefined,
    activeIngredient: r.active_ingredient ?? undefined,
    manufacturer: r.manufacturer ?? undefined,
    barcode: r.barcode ?? undefined,
    quantity: r.quantity, quarantined: r.quarantined,
    category: r.category ?? undefined,
  };
}

function toPrescription(r: any): Prescription {
  return {
    id: r.id, patientName: r.patient_name, doctorName: r.doctor_name,
    patientHistory: r.patient_history ?? [], drugName: r.drug_name,
    batchId: r.batch_id, dosage: r.dosage, prescriptionText: r.prescription_text,
    conflictWarning: r.conflict_warning ?? null, status: r.status,
    rejectionReason: r.rejection_reason ?? undefined,
    createdAt: r.created_at, verifiedAt: r.verified_at ?? undefined,
    rejectedAt: r.rejected_at ?? undefined,
  };
}

function toAuditLog(r: any): AuditLogEntry {
  return {
    id: r.id, timestamp: r.timestamp, action_type: r.action_type,
    user_id: r.user_id, user_role: r.user_role, payload_delta: r.payload_delta,
  };
}

function toCatalogItem(r: any): CatalogItem {
  return {
    id: r.id, drugName: r.drug_name, genericName: r.generic_name, dosage: r.dosage,
    category: r.category, isRx: r.is_rx, unitPrice: Number(r.unit_price),
    purchasePrice: r.purchase_price !== null && r.purchase_price !== undefined ? Number(r.purchase_price) : undefined,
    brandName: r.brand_name ?? undefined,
    activeIngredient: r.active_ingredient ?? undefined,
    manufacturer: r.manufacturer ?? undefined,
    barcode: r.barcode ?? undefined,
    quantity: r.quantity, inStock: r.in_stock, imageUrl: r.image_url ?? undefined,
  };
}

function toStaffProfile(r: any): StaffProfile {
  return {
    id: r.id, name: r.name, email: r.email,
    role: r.role, status: r.status, joinedAt: r.joined_at,
    avatarUrl: r.avatar_url ?? undefined,
  };
}

function toCustomerOrder(r: any): CustomerOrder {
  const contactInfo: CustomerContactInfo | undefined =
    r.contact_phone
      ? {
        fullName: r.contact_full_name ?? "",
        phone: r.contact_phone ?? "",
        email: r.contact_email ?? "",
        address: r.contact_address ?? "",
        notes: r.contact_notes ?? "",
      }
      : undefined;
  return {
    id: r.id, patientName: r.patient_name, items: r.items ?? [],
    isRx: r.is_rx, status: r.status, createdAt: r.created_at,
    updatedAt: r.updated_at, pickupReady: r.pickup_ready ?? false,
    contactInfo, prescriptionFileName: r.prescription_file_name ?? undefined,
    prescriptionNotes: r.prescription_notes ?? undefined,
    pharmacistViewed: r.pharmacist_viewed ?? false,
  };
}

export function toSaleRecord(r: any): SaleRecord {
  const pharmacistName =
    r.pharmacist?.full_name ||
    r.pharmacist?.name ||
    r.salesperson?.full_name ||
    r.salesperson?.name ||
    r.staff_profiles?.full_name ||
    r.staff_profiles?.name ||
    r.pharmacist_name ||
    undefined;

  const cashierName =
    r.cashier?.full_name ||
    r.cashier?.name ||
    r.cashier_staff?.full_name ||
    r.cashier_staff?.name ||
    r.cashier_name ||
    undefined;

  return {
    id: r.id,
    items: Array.isArray(r.items) ? r.items : (typeof r.items === "string" ? JSON.parse(r.items) : []),
    subtotal: Number(r.subtotal || 0),
    discount: r.discount ?? null,
    discountAmount: Number(r.discount_amount || 0),
    tax: Number(r.tax || 0),
    total: Number(r.total || 0),
    paymentMethod: r.payment_method || "cash",
    amountTendered: Number(r.amount_tendered || 0),
    changeDue: Number(r.change_due || 0),
    timestamp: r.timestamp || new Date().toISOString(),
    salespersonId: r.salesperson_id || r.pharmacist_id || r.user_id || undefined,
    pharmacistName,
    cashierId: r.cashier_id || undefined,
    cashierName,
  };
}

// ── Fetch functions ─────────────────────────────────────────────────────────

export async function fetchInventory(): Promise<StockBatch[]> {
  const data = await apiRequest<any[]>("/api/inventory");
  return data.map(toStockBatch);
}

export async function fetchPrescriptions(): Promise<Prescription[]> {
  const data = await apiRequest<any[]>("/api/prescriptions");
  return data.map(toPrescription);
}

export async function fetchAuditLogs(): Promise<AuditLogEntry[]> {
  const data = await apiRequest<any[]>("/api/audit-logs");
  return data.map(toAuditLog);
}

export async function fetchCatalog(): Promise<CatalogItem[]> {
  const data = await apiRequest<any[]>("/api/catalog");
  return data.map(toCatalogItem);
}

export async function fetchCustomerOrders(): Promise<CustomerOrder[]> {
  const data = await apiRequest<any[]>("/api/customer-orders");
  return data.map(toCustomerOrder);
}

// ── Pharmacy Orders (Pharmacist → Cashier in-person orders) ──────────────────
// Uses the dedicated pharmacy_orders table with its own status check constraint.
// The old customer_orders + prescription_file_name="IN_PERSON_ORDER" hack has been
// removed because its CHECK CONSTRAINT rejected 'pending_cashier' and
// 'ready_for_checkout', silently dropping every INSERT.

export function toInPersonOrder(r: any): InPersonOrder {
  return {
    id: r.id,
    patientName: r.patient_name,
    // Items are stored as JSONB and Prisma returns them as parsed values.
    items: Array.isArray(r.items) ? r.items : [],
    subtotal: Number(r.subtotal),
    tax: Number(r.tax),
    total: Number(r.total),
    status: r.status as InPersonOrderStatus,
    createdBy: r.created_by ?? "",
    createdAt: r.created_at,
    receivedBy: r.received_by ?? undefined,
    receivedAt: r.received_at ?? undefined,
    completedAt: r.completed_at ?? undefined,
    saleId: r.sale_id ?? undefined,
    pharmacistViewed: r.pharmacist_viewed ?? false,
  };
}

export async function fetchPharmacyOrders(): Promise<InPersonOrder[]> {
  const data = await apiRequest<any[]>("/api/pharmacy-orders");
  return data.map(toInPersonOrder);
}

export async function fetchPharmacyOrderById(orderId: string): Promise<InPersonOrder | null> {
  const data = await apiRequest<any>(`/api/pharmacy-orders?id=${encodeURIComponent(orderId)}`);
  return data ? toInPersonOrder(data) : null;
}

export async function insertPharmacyOrder(order: InPersonOrder): Promise<{ error: string | null; created_at?: string }> {
  try {
    const data = await apiRequest<any>("/api/pharmacy-orders", {
      method: "POST",
      body: JSON.stringify({
        id: order.id,
        patient_name: order.patientName,
        items: order.items,
        subtotal: order.subtotal,
        tax: order.tax,
        total: order.total,
        status: order.status,
        created_by: order.createdBy,
        created_at: order.createdAt,
        pharmacist_viewed: order.pharmacistViewed ?? false,
      }),
    });
    return { error: null, created_at: data?.created_at };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to create pharmacy order" };
  }
}

export async function updatePharmacyOrder(
  orderId: string,
  patch: Partial<{
    status: InPersonOrderStatus;
    receivedBy: string | null;
    receivedAt: string | null;
    completedAt: string | null;
    saleId: string | null;
    pharmacistViewed: boolean;
  }>
): Promise<{ error: string | null }> {
  try {
    await apiRequest<any>("/api/pharmacy-orders", {
      method: "PATCH",
      body: JSON.stringify({
        id: orderId,
        status: patch.status,
        received_by: patch.receivedBy,
        received_at: patch.receivedAt,
        completed_at: patch.completedAt,
        sale_id: patch.saleId,
        pharmacist_viewed: patch.pharmacistViewed,
      }),
    });
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to update pharmacy order" };
  }
}

export async function updatePharmacyOrderViewed(orderId: string, viewed: boolean = true): Promise<{ error: string | null }> {
  return updatePharmacyOrder(orderId, { pharmacistViewed: viewed });
}

export async function updateCustomerOrderViewed(orderId: string, viewed: boolean = true): Promise<{ error: string | null }> {
  try {
    await apiRequest<any>("/api/customer-orders", {
      method: "PATCH",
      body: JSON.stringify({ id: orderId, pharmacist_viewed: viewed }),
    });
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Unable to update order" };
  }
}

export async function updatePharmacyOrderStatus(
  orderId: string,
  status: InPersonOrderStatus,
  extra?: {
    receivedBy?: string | null;
    receivedAt?: string | null;
    completedAt?: string | null;
    saleId?: string | null;
  }
): Promise<{ error: string | null }> {
  return updatePharmacyOrder(orderId, { status, ...extra });
}

export async function getPharmacyOrderSaleId(orderId: string): Promise<string | null> {
  const order = await fetchPharmacyOrderById(orderId);
  return order?.saleId ?? null;
}

export async function claimPharmacyOrder(orderId: string, saleId: string): Promise<{ claimed: boolean; error: string | null }> {
  try {
    const result = await apiRequest<{ claimed: boolean; message?: string }>("/api/pharmacy-orders", {
      method: "PATCH",
      body: JSON.stringify({ id: orderId, claimSaleId: saleId }),
    });
    return { claimed: result.claimed, error: result.claimed ? null : (result.message || null) };
  } catch (error) {
    return { claimed: false, error: error instanceof Error ? error.message : "Unable to claim order" };
  }
}

export async function releasePharmacyOrderSaleClaim(orderId: string, saleId: string): Promise<void> {
  const result = await apiRequest<{ released: boolean }>("/api/pharmacy-orders", {
    method: "PATCH",
    body: JSON.stringify({ id: orderId, releaseSaleId: saleId }),
  });
  if (!result.released) throw new Error("Unable to release pharmacy order checkout claim.");
}

export async function fetchCompletedSales(): Promise<SaleRecord[]> {
  const data = await apiRequest<any[]>("/api/sales");
  return data.map(toSaleRecord);
}
export async function fetchStaffProfiles(): Promise<StaffProfile[]> {
  const data = await apiRequest<any[]>("/api/staff");
  return data.map(toStaffProfile);
}
// ── Write functions ──────────────────────────────────────────────────────────

export async function fetchInventoryBatchById(batchId: string): Promise<StockBatch | null> {
  const batches = await fetchInventory();
  return batches.find((batch) => batch.id === batchId) ?? null;
}

export async function insertInventoryBatch(batch: StockBatch): Promise<StockBatch> {
  // Idempotency check: if batch with this ID already exists, return confirmed record
  const existing = await fetchInventoryBatchById(batch.id);
  if (existing) {
    console.log("[insertInventoryBatch] Batch already committed in DB:", batch.id);
    return existing;
  }

  const data = await apiRequest<any>("/api/inventory", {
    method: "POST",
    body: JSON.stringify({
      id: batch.id,
      drug_name: batch.drugName,
      batch_number: batch.batchNumber,
      expiry_date: batch.expiryDate,
      safety_threshold: batch.safetyThreshold,
      unit_price: batch.unitPrice,
      quantity: batch.quantity,
      quarantined: batch.quarantined,
    }),
  });
  return toStockBatch(data);
}

export async function updateCatalogItem(
  catalogId: string,
  patch: Partial<{ category: string; unitPrice: number; quantity: number; inStock: boolean; drugName: string }>
) {
  await apiRequest<any>("/api/catalog", {
    method: "PATCH",
    body: JSON.stringify({
      id: catalogId,
      category: patch.category,
      unit_price: patch.unitPrice,
      quantity: patch.quantity,
      in_stock: patch.inStock,
      drug_name: patch.drugName,
    }),
  });
}

export async function updateInventoryBatch(id: string, patch: Partial<{ quantity: number; quarantined: boolean }>) {
  await apiRequest<any>("/api/inventory", {
    method: "PATCH",
    body: JSON.stringify({ id, ...patch }),
  });
}

export async function restoreInventoryStock(batchId: string, amount: number) {
  await apiRequest<any>("/api/inventory", {
    method: "PATCH",
    body: JSON.stringify({ id: batchId, delta: amount }),
  });
}

export async function restoreCatalogStock(catalogId: string, amount: number) {
  await apiRequest<any>("/api/catalog", {
    method: "PATCH",
    body: JSON.stringify({ id: catalogId, delta: amount }),
  });
}

export async function deductInventoryStock(batchId: string, amount: number): Promise<{ success: boolean; newQuantity?: number; error?: string }> {
  try {
    const batch = await apiRequest<any>("/api/inventory", {
      method: "PATCH",
      body: JSON.stringify({ id: batchId, delta: -amount }),
    });
    return { success: true, newQuantity: batch?.quantity };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Unable to deduct stock" };
  }
}

export async function deductCatalogStock(catalogId: string, amount: number): Promise<{ success: boolean; newQuantity?: number }> {
  try {
    const item = await apiRequest<any>("/api/catalog", {
      method: "PATCH",
      body: JSON.stringify({ id: catalogId, delta: -amount }),
    });
    return { success: true, newQuantity: item?.quantity };
  } catch {
    return { success: false };
  }
}

export async function deleteInventoryBatch(id: string) {
  await apiRequest<any>(`/api/inventory?id=${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function insertStaffProfile(profile: StaffProfile) {
  await apiRequest<any>("/api/staff", {
    method: "POST",
    body: JSON.stringify({
      id: profile.id,
      name: profile.name,
      email: profile.email,
      role: profile.role,
      status: profile.status,
      joined_at: profile.joinedAt,
    }),
  });
}

export async function updateStaffRole(id: string, role: string) {
  await apiRequest<any>("/api/staff", { method: "PATCH", body: JSON.stringify({ id, role }) });
}

export async function updateStaffStatus(id: string, status: string) {
  await apiRequest<any>("/api/staff", { method: "PATCH", body: JSON.stringify({ id, status }) });
}

export async function updateStaffProfile(
  id: string,
  patch: { name?: string; phone?: string; address?: string; avatar_url?: string }
) {
  await apiRequest<any>("/api/staff", {
    method: "PATCH",
    body: JSON.stringify({ id, name: patch.name, avatar_url: patch.avatar_url }),
  });
}

export async function deleteStaffProfile(id: string) {
  await apiRequest<any>(`/api/staff?id=${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function updateMedicineRecord(
  batchId: string,
  patch: {
    drugName?: string;
    genericName?: string;
    dosage?: string;
    category?: string;
    isRx?: boolean;
    unitPrice?: number;
    quantity?: number;
    batchNumber?: string;
    expiryDate?: string;
    safetyThreshold?: number;
  }
) {
  const inventoryPatch = {
    drug_name: patch.drugName,
    batch_number: patch.batchNumber,
    expiry_date: patch.expiryDate,
    safety_threshold: patch.safetyThreshold,
    unit_price: patch.unitPrice,
    quantity: patch.quantity,
  };
  if (Object.values(inventoryPatch).some((value) => value !== undefined)) {
    await apiRequest<any>("/api/inventory", {
      method: "PATCH",
      body: JSON.stringify({ id: batchId, ...inventoryPatch }),
    });
  }

  const catalogPatch = {
    drug_name: patch.drugName,
    generic_name: patch.genericName,
    dosage: patch.dosage,
    category: patch.category,
    is_rx: patch.isRx,
    unit_price: patch.unitPrice,
    quantity: patch.quantity,
    in_stock: patch.quantity === undefined ? undefined : patch.quantity > 0,
  };
  if (Object.values(catalogPatch).some((value) => value !== undefined)) {
    try {
      await apiRequest<any>("/api/catalog", {
        method: "PATCH",
        body: JSON.stringify({ id: batchId, ...catalogPatch }),
      });
    } catch (error) {
      console.warn("Catalog record was not updated for inventory batch:", error);
    }
  }
}


export async function updatePrescriptionStatus(
  id: string,
  status: string,
  extra?: { rejection_reason?: string; verified_at?: string; rejected_at?: string }
) {
  await apiRequest<any>("/api/prescriptions", {
    method: "PATCH",
    body: JSON.stringify({ id, status, ...extra }),
  });
}

export async function appendAuditLog(log: AuditLogEntry) {
  await apiRequest<any>("/api/audit-logs", {
    method: "POST",
    body: JSON.stringify({
      id: log.id,
      action_type: log.action_type,
      user_id: log.user_id,
      user_role: log.user_role,
      payload_delta: log.payload_delta,
    }),
  });
}

export async function insertCatalogItem(item: CatalogItem) {
  // Keep the existing catalog category normalization.
  const validCategories = ["otc", "prescription", "vitamins", "first_aid"];
  let safeCategory = "prescription";
  if (validCategories.includes(item.category)) {
    safeCategory = item.category;
  } else if (item.category === "vitamins_minerals") {
    safeCategory = "vitamins";
  } else if (!item.isRx || item.category === "cosmetics") {
    safeCategory = "otc";
  }

  await apiRequest<any>("/api/catalog", {
    method: "POST",
    body: JSON.stringify({
      id: item.id,
      drug_name: item.drugName,
      generic_name: item.genericName,
      dosage: item.dosage,
      category: safeCategory,
      is_rx: item.isRx,
      unit_price: item.unitPrice,
      quantity: item.quantity,
      in_stock: item.inStock,
      image_url: item.imageUrl ?? null,
    }),
  });
}

export async function insertCustomerOrder(order: CustomerOrder) {
  await apiRequest<any>("/api/customer-orders", {
    method: "POST",
    body: JSON.stringify({
      id: order.id,
      patient_name: order.patientName,
      items: order.items,
      is_rx: order.isRx,
      status: order.status,
      created_at: order.createdAt,
      updated_at: order.updatedAt,
      pickup_ready: order.pickupReady ?? false,
      contact_full_name: order.contactInfo?.fullName ?? null,
      contact_phone: order.contactInfo?.phone ?? null,
      contact_email: order.contactInfo?.email ?? null,
      contact_address: order.contactInfo?.address ?? null,
      contact_notes: order.contactInfo?.notes ?? null,
      prescription_file_name: order.prescriptionFileName ?? null,
      prescription_notes: order.prescriptionNotes ?? null,
    }),
  });
}

export async function updateCustomerOrderStatus(id: string, status: string) {
  await apiRequest<any>("/api/customer-orders", {
    method: "PATCH",
    body: JSON.stringify({ id, status, updated_at: new Date().toISOString() }),
  });
}

export async function fetchCompletedSaleById(saleId: string): Promise<SaleRecord | null> {
  const data = await apiRequest<any>(`/api/sales?id=${encodeURIComponent(saleId)}`);
  return data ? toSaleRecord(data) : null;
}

export async function insertCompletedSale(sale: SaleRecord) {
  const existingSale = await fetchCompletedSaleById(sale.id);
  if (existingSale) {
    console.log("[insertCompletedSale] Sale already committed in DB:", sale.id);
    return existingSale;
  }
  const data = await apiRequest<any>("/api/sales", {
    method: "POST",
    body: JSON.stringify({
      id: sale.id,
      items: sale.items,
      subtotal: sale.subtotal,
      discount: sale.discount,
      discount_amount: sale.discountAmount,
      tax: sale.tax,
      total: sale.total,
      payment_method: sale.paymentMethod,
      amount_tendered: sale.amountTendered,
      change_due: sale.changeDue,
      timestamp: sale.timestamp,
      salesperson_id: sale.salespersonId,
      cashier_id: sale.cashierId,
    }),
  });
  return toSaleRecord(data);
}



export async function fetchUploadedPrescriptions() {
  const data = await apiRequest<any[]>("/api/uploaded-prescriptions");
  return data.map((r: any) => ({
    id: r.id,
    fileName: r.file_name,
    fileUrl: r.file_url ?? undefined,
    doctorName: r.doctor_name,
    targetDrugName: r.target_drug_name ?? undefined,
    patientNotes: r.patient_notes ?? undefined,
    status: r.status,
    uploadedAt: r.uploaded_at,
    userId: r.user_id ?? undefined,
    requestedQuantity: r.requested_quantity ?? 1,
  }));
}

export async function updateUploadedPrescriptionStatus(
  id: string,
  status: "pending_review" | "approved" | "rejected",
  reason?: string
) {
  await apiRequest<any>("/api/uploaded-prescriptions", {
    method: "PATCH",
    body: JSON.stringify({ id, status, reason }),
  });
}

export async function uploadPrescriptionImage(
  file: File,
  metadata: { doctorName: string; targetDrugName?: string; patientNotes?: string; requestedQuantity?: number },
) {
  const form = new FormData();
  form.set("file", file);
  form.set("doctorName", metadata.doctorName);
  form.set("targetDrugName", metadata.targetDrugName ?? "");
  form.set("patientNotes", metadata.patientNotes ?? "");
  form.set("requestedQuantity", String(metadata.requestedQuantity ?? 1));
  const upload = await apiRequest<any>("/api/uploaded-prescriptions", { method: "POST", body: form });
  return {
    id: upload.id as string,
    fileUrl: upload.file_url as string,
    uploadedAt: upload.uploaded_at as string,
  };
}

// ── Smart Medicine Scanner 2.0 ──────────────────────────────────────────────

export async function analyzeScannerPages(pages: ScannerSourcePage[]): Promise<{
  engine: "gemini_hybrid" | "local_fallback_required";
  fallbackRecommended: boolean;
  documentType?: ScannerDocumentType;
  notes?: string[];
  items?: ScannerMedicineRow[];
  message?: string;
}> {
  const response = await fetch("/api/inventory/scanner/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({
      pages: pages.map((p) => ({
        fileName: p.fileName,
        pageNumber: p.pageNumber,
        imageDataUrl: p.previewDataUrl,
        embeddedText: p.embeddedText,
      })),
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    return {
      engine: "local_fallback_required",
      fallbackRecommended: Boolean(payload.fallbackRecommended ?? true),
      message: payload.message || `Vision OCR error (${response.status})`,
    };
  }
  return payload;
}

export async function fetchScannerDraftsAndHistory(): Promise<{
  drafts: ScannerDraftRecord[];
  history: ScannerCommitSummary[];
}> {
  return apiRequest<{ drafts: ScannerDraftRecord[]; history: ScannerCommitSummary[] }>(
    "/api/inventory/scanner/drafts"
  );
}

export async function saveScannerDraft(input: {
  id?: string;
  title: string;
  documentType: ScannerDocumentType;
  status?: ScannerDraftStatus;
  ocrEngine: "gemini_hybrid" | "local_ocr";
  pageCount: number;
  sources: ScannerSourcePage[];
  items: ScannerMedicineRow[];
}): Promise<ScannerDraftRecord> {
  return apiRequest<ScannerDraftRecord>("/api/inventory/scanner/drafts", {
    method: "POST",
    body: JSON.stringify({
      ...input,
      sources: input.sources.map(({ previewDataUrl: _omit, ...rest }) => rest),
    }),
  });
}

export async function deleteScannerDraft(id: string): Promise<void> {
  await apiRequest<any>(`/api/inventory/scanner/drafts?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function commitScannerImport(input: {
  idempotencyKey: string;
  draftId?: string;
  items: ScannerMedicineRow[];
  allowExpiredConfirmed?: boolean;
}): Promise<{ alreadyCommitted: boolean; summary: ScannerCommitSummary }> {
  const response = await fetch("/api/inventory/scanner/commit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify(input),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) {
    throw new Error(result.message || `Commit failed: ${response.status}`);
  }
  return {
    alreadyCommitted: Boolean(result.alreadyCommitted),
    summary: result.data as ScannerCommitSummary,
  };
}
