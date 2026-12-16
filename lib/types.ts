export type Role = "admin" | "pharmacist" | "cashier" | "inventory" | "customer";

export type StaffStatus = "active" | "suspended";

export interface StaffProfile {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: StaffStatus;
  joinedAt: string;
  avatarUrl?: string;
  isOnline?: boolean;
}

export interface CurrentUser {
  id: string;
  name: string;
  email?: string;
  role: Role;
  avatarUrl?: string;
  passwordChangeRequired?: boolean;
  canSwitchAccounts?: boolean;
}

/**
 * Immutable audit log entry. Once appended, entries are never edited or removed
 * from the array — mirrors the append-only design of the PostgreSQL `audit_logs` table,
 * which in production is protected by a Postgres rule / RLS policy disallowing
 * UPDATE and DELETE for every role, including admin.
 */
export interface AuditLogEntry {
  id: string;
  timestamp: string; // ISO string
  action_type: string;
  user_id: string;
  user_role: Role;
  payload_delta: string;
}

export interface StockBatch {
  id: string;
  drugName: string;
  category?: DrugCategory;
  batchNumber: string;
  expiryDate: string; // ISO date
  safetyThreshold: number;
  unitPrice: number;
  purchasePrice?: number;
  genericName?: string;
  brandName?: string;
  strength?: string;
  dosageForm?: string;
  activeIngredient?: string;
  manufacturer?: string;
  barcode?: string;
  quantity: number;
  quarantined: boolean;
}

export type PrescriptionStatus = "pending" | "verified" | "rejected";

export interface Prescription {
  id: string;
  patientName: string;
  doctorName: string;
  patientHistory: string[];
  drugName: string;
  batchId: string;
  dosage: string;
  prescriptionText: string;
  conflictWarning: string | null;
  status: PrescriptionStatus;
  rejectionReason?: string;
  createdAt: string;
  verifiedAt?: string;
  rejectedAt?: string;
}

export interface CartItem {
  batchId: string;
  drugName: string;
  unitPrice: number;
  quantity: number;
}

export interface InPersonOrderItem {
  id: string;
  drugName: string;
  dosage?: string;
  genericName?: string;
  unitPrice: number;
  quantity: number;
}

export type InPersonOrderStatus = "pending_cashier" | "ready_for_checkout" | "completed" | "cancelled";

export interface InPersonOrder {
  id: string;
  patientName: string;
  items: InPersonOrderItem[];
  subtotal: number;
  tax: number;
  total: number;
  status: InPersonOrderStatus;
  createdBy: string; // Pharmacist ID
  createdAt: string;
  receivedBy?: string; // Cashier ID
  receivedAt?: string;
  completedAt?: string;
  saleId?: string;
  pharmacistViewed?: boolean;
}

export interface DiscountInfo {
  percent: number;
  reason: string;
}

export interface SaleRecord {
  id: string;
  items: CartItem[];
  subtotal: number;
  discount: DiscountInfo | null;
  discountAmount: number;
  tax: number;
  total: number;
  paymentMethod: "cash" | "card" | "mobile" | "other";
  amountTendered: number;
  changeDue: number;
  timestamp: string;
  salespersonId?: string;
  pharmacistName?: string;
  cashierId?: string;
  cashierName?: string;
}

export interface ParkedCart {
  id: string;
  label: string;
  items: CartItem[];
  parkedAt: string;
}

export type DrugCategory =
  | "anti_diabetics"
  | "anti_biotic"
  | "anti_pain"
  | "anti_protozal"
  | "cns_drugs"
  | "cv"
  | "dermatology"
  | "eye_ear_nasal"
  | "gi"
  | "hormonal_drug"
  | "medical_equipment"
  | "respiratory_drug"
  | "vitamins_minerals"
  | "cosmetics";

export interface CatalogItem {
  id: string;
  drugName: string;
  genericName: string;
  dosage: string;
  category: DrugCategory;
  isRx: boolean;
  unitPrice: number;
  purchasePrice?: number;
  brandName?: string;
  activeIngredient?: string;
  manufacturer?: string;
  barcode?: string;
  quantity: number;
  inStock: boolean;
  imageUrl?: string;
}

export type OrderStatus = "placed" | "pharmacist_review" | "preparing" | "ready" | "completed" | "cancelled";

export interface CustomerContactInfo {
  fullName: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
}

export interface CustomerOrder {
  id: string;
  patientName: string;
  items: string[];
  isRx: boolean;
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
  pickupReady?: boolean;
  contactInfo?: CustomerContactInfo;
  prescriptionFileName?: string;
  prescriptionNotes?: string;
  pharmacistViewed?: boolean;
}

export type ScannerDocumentType =
  | "printed_list"
  | "handwritten"
  | "supplier_invoice"
  | "purchase_receipt"
  | "mixed"
  | "unknown";

export type ConfidenceLevel = "high" | "medium" | "low";

export type ScannerRowAction =
  | "create_new"
  | "add_to_batch"
  | "new_batch"
  | "replace_batch"
  | "skip";

export type ScannerDraftStatus =
  | "draft_incomplete"
  | "ready"
  | "approved"
  | "archived";

export interface ScannerCandidateMatch {
  batchId?: string;
  catalogId?: string;
  drugName: string;
  genericName?: string;
  brandName?: string;
  strength?: string;
  dosageForm?: string;
  batchNumber?: string;
  expiryDate?: string;
  quantity: number;
  unitPrice: number;
  purchasePrice?: number;
  category?: DrugCategory;
  score: number; // 0-100
  reasons: string[];
}

export interface ScannerSourcePage {
  id: string;
  fileName: string;
  mimeType: string;
  pageNumber: number;
  sourceKind: "image" | "camera" | "pdf_page";
  detectedDocType?: ScannerDocumentType;
  previewDataUrl?: string;
  embeddedText?: string;
}

export interface ScannerFieldConfidence {
  name: ConfidenceLevel;
  category: ConfidenceLevel;
  quantity: ConfidenceLevel;
  price: ConfidenceLevel;
  batchNumber: ConfidenceLevel;
  expiryDate: ConfidenceLevel;
}

export interface ScannerMedicineRow {
  tempId: string;
  sourcePageIndex: number;
  sourceLabel?: string;
  rawExtractedName: string;
  drugName: string;
  brandName: string;
  genericName: string;
  strength: string;
  dosageForm: string;
  activeIngredient: string;
  manufacturer: string;
  barcode: string;
  category: DrugCategory | "";
  categoryLabel: string;
  suggestedCategory?: DrugCategory;
  categorySuggestionReason?: string;
  purchasePrice: number | "";
  sellingPrice: number | "";
  totalLinePrice: number | "";
  unitPriceCalculated?: boolean;
  quantity: number | "";
  batchNumber: string;
  expiryDate: string; // YYYY-MM or YYYY-MM-DD
  safetyThreshold: number | "";
  overallConfidence: ConfidenceLevel;
  fieldConfidence: ScannerFieldConfidence;
  missingFields: string[];
  warnings: string[];
  needsReview: boolean;
  reviewReasons: string[];
  action: ScannerRowAction;
  selectedBatchId?: string;
  selectedCatalogId?: string;
  candidateMatches: ScannerCandidateMatch[];
  confirmBatchReplace?: boolean;
  confirmPriceChange?: boolean;
  notes?: string;
}

export interface ScannerDraftRecord {
  id: string;
  title: string;
  documentType: ScannerDocumentType;
  status: ScannerDraftStatus;
  ocrEngine: "gemini_hybrid" | "local_ocr";
  pageCount: number;
  sources: Omit<ScannerSourcePage, "previewDataUrl">[];
  items: ScannerMedicineRow[];
  missingCount: number;
  createdBy?: string;
  creatorName?: string;
  approvedBy?: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
}

export interface ScannerCommitRowDetail {
  tempId: string;
  name: string;
  action: ScannerRowAction;
  status: "success" | "skipped" | "failed";
  batchId?: string;
  catalogId?: string;
  previousQty?: number;
  newQty?: number;
  reason?: string;
}

export interface ScannerCommitSummary {
  idempotencyKey: string;
  draftId?: string;
  addedCount: number;
  updatedCount: number;
  replacedCount: number;
  skippedCount: number;
  failedCount: number;
  committedAt: string;
  committedByName: string;
  committedByRole: string;
  details: ScannerCommitRowDetail[];
}
