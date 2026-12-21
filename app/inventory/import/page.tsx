"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createWorker, PSM } from "tesseract.js";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  FileEdit,
  FileText,
  History,
  Info,
  Loader2,
  PackageCheck,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Logo } from "@/components/ui/Logo";
import { ScannerDraftsPanel } from "@/components/inventory/scanner/ScannerDraftsPanel";
import { ScannerReviewTable } from "@/components/inventory/scanner/ScannerReviewTable";
import {
  analyzeScannerPages,
  commitScannerImport,
  deleteScannerDraft,
  fetchScannerDraftsAndHistory,
  saveScannerDraft,
} from "@/lib/db";
import { parseOCRText } from "@/lib/ocr";
import { processUploadedFileToPages } from "@/lib/pdf-client";
import {
  evaluateScannerRow,
  getCategoryLabel,
  normalizeAndValidateExpiry,
} from "@/lib/scanner-matching";
import { useStore } from "@/lib/store";
import type {
  ScannerCommitSummary,
  ScannerDocumentType,
  ScannerDraftRecord,
  ScannerMedicineRow,
  ScannerSourcePage,
} from "@/lib/types";

type ImportStep = "upload" | "preview" | "processing" | "review" | "approval" | "summary";

function docTypeLabel(docType: ScannerDocumentType): string {
  switch (docType) {
    case "printed_list":
      return "Printed Medicine List";
    case "handwritten":
      return "Handwritten List";
    case "supplier_invoice":
      return "Supplier Invoice";
    case "purchase_receipt":
      return "Purchase Receipt";
    case "mixed":
      return "Mixed Document Formats";
    default:
      return "Auto-Detect Pending";
  }
}

export default function MedicineImportPage() {
  return (
    <AppShell requiredRole="inventory">
      <MedicineImportContent />
    </AppShell>
  );
}

function MedicineImportContent() {
  const { inventory, catalog, refreshDashboardData } = useStore();

  const [activeTab, setActiveTab] = useState<"import" | "drafts" | "history">("import");
  const [step, setStep] = useState<ImportStep>("upload");
  const [banner, setBanner] = useState<{ type: "error" | "warning" | "info" | "success"; text: string } | null>(null);

  // Multi-file / multi-page queue
  const [pages, setPages] = useState<ScannerSourcePage[]>([]);
  const [scanTitle, setScanTitle] = useState<string>("");
  const [ocrMode, setOcrMode] = useState<"hybrid" | "local">("hybrid");
  const [usedEngine, setUsedEngine] = useState<"gemini_hybrid" | "local_ocr">("gemini_hybrid");
  const [detectedDocType, setDetectedDocType] = useState<ScannerDocumentType>("unknown");

  // Camera
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Processing state
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrStatusText, setOcrStatusText] = useState("");

  // Extracted rows & draft/commit state
  const [extractedItems, setExtractedItems] = useState<ScannerMedicineRow[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | undefined>(undefined);
  const [savingDraft, setSavingDraft] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [allowExpiredConfirmed, setAllowExpiredConfirmed] = useState(false);
  const [commitIdempotencyKey, setCommitIdempotencyKey] = useState<string>("");
  const [summaryData, setSummaryData] = useState<ScannerCommitSummary | null>(null);

  // Persisted drafts & history
  const [drafts, setDrafts] = useState<ScannerDraftRecord[]>([]);
  const [history, setHistory] = useState<ScannerCommitSummary[]>([]);
  const [loadingDrafts, setLoadingDrafts] = useState(false);

  const loadDraftsAndHistory = useCallback(async () => {
    setLoadingDrafts(true);
    try {
      const res = await fetchScannerDraftsAndHistory();
      setDrafts(res.drafts);
      setHistory(res.history);
    } catch (err: any) {
      console.error("Failed to fetch scanner drafts/history:", err);
    } finally {
      setLoadingDrafts(false);
    }
  }, []);

  useEffect(() => {
    void loadDraftsAndHistory();
  }, [loadDraftsAndHistory]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // ── 1. MULTI-FILE, PDF & CAMERA HANDLERS ─────────────────────────────────

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    setBanner(null);

    try {
      const collected: ScannerSourcePage[] = [];
      for (const file of files) {
        const filePages = await processUploadedFileToPages(file);
        collected.push(...filePages);
      }
      setPages((prev) => [...prev, ...collected]);
      if (!scanTitle) {
        setScanTitle(files[0].name.replace(/\.[^.]+$/, ""));
      }
      setStep("preview");
    } catch (err: any) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to read selected document(s).",
      });
    } finally {
      e.target.value = "";
    }
  };

  const startCamera = async () => {
    setBanner(null);
    try {
      setCameraActive(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch (err) {
      console.error("Camera access error:", err);
      setBanner({
        type: "error",
        text: "Could not access camera. Check browser permissions or upload images/PDFs instead.",
      });
      setCameraActive(false);
    }
  };

  const captureCameraPhoto = () => {
    if (!videoRef.current) return;
    const canvas = document.createElement("canvas");
    canvas.width = videoRef.current.videoWidth || 1280;
    canvas.height = videoRef.current.videoHeight || 720;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
      const newPage: ScannerSourcePage = {
        id: `cam-${Date.now()}-${pages.length + 1}`,
        fileName: `camera-page-${pages.length + 1}.jpg`,
        mimeType: "image/jpeg",
        pageNumber: pages.length + 1,
        sourceKind: "camera",
        previewDataUrl: dataUrl,
      };
      setPages((prev) => [...prev, newPage]);
      if (!scanTitle) {
        setScanTitle(`Camera Scan (${new Date().toLocaleDateString()})`);
      }
      setStep("preview");
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  const removePage = (id: string) => {
    setPages((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (next.length === 0) setStep("upload");
      return next;
    });
  };

  const handleResetScan = () => {
    stopCamera();
    setPages([]);
    setScanTitle("");
    setExtractedItems([]);
    setActiveDraftId(undefined);
    setDetectedDocType("unknown");
    setAllowExpiredConfirmed(false);
    setCommitIdempotencyKey("");
    setBanner(null);
    setStep("upload");
  };

  // ── 2. HYBRID VISION AI + LOCAL OCR EXECUTION ────────────────────────────

  const preprocessImageForOCR = async (dataUrl: string): Promise<string> => {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = (e) => reject(e);
        el.src = dataUrl;
      });

      const maxDim = 2200;
      const minWidth = 1400;
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      if (!srcW || !srcH) return dataUrl;

      let scale = 1;
      const longest = Math.max(srcW, srcH);
      if (longest > maxDim) {
        scale = maxDim / longest;
      } else if (srcW < minWidth) {
        scale = Math.min(2.2, minWidth / srcW);
      }

      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return dataUrl;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const imageData = ctx.getImageData(0, 0, w, h);
      const data = imageData.data;
      const lum = new Uint8Array(w * h);

      for (let idx = 0, p = 0; idx < data.length; idx += 4, p++) {
        // Weighted luminance gives crisp dark printed ink strong separation from light colored stamps
        lum[p] = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
      }

      // Coarse local illumination estimation to flatten phone shadows and wash out light watermarks
      const cell = 64;
      const cols = Math.ceil(w / cell);
      const rows = Math.ceil(h / cell);
      const rawBg = new Float32Array(cols * rows);

      for (let ry = 0; ry < rows; ry++) {
        const y0 = ry * cell;
        const y1 = Math.min(h, y0 + cell);
        for (let cx = 0; cx < cols; cx++) {
          const x0 = cx * cell;
          const x1 = Math.min(w, x0 + cell);
          const hist = new Uint32Array(256);
          let count = 0;
          // Sample every 4th pixel for fast background estimation
          for (let y = y0; y < y1; y += 2) {
            const rowOff = y * w;
            for (let x = x0; x < x1; x += 2) {
              hist[lum[rowOff + x]]++;
              count++;
            }
          }
          // Pick ~80th percentile brightness as local paper white level
          const target = Math.floor(count * 0.8);
          let acc = 0;
          let p80 = 220;
          for (let v = 0; v < 256; v++) {
            acc += hist[v];
            if (acc >= target) {
              p80 = v;
              break;
            }
          }
          rawBg[ry * cols + cx] = Math.max(80, p80);
        }
      }

      // 3x3 smooth across background grid
      const bg = new Float32Array(cols * rows);
      for (let ry = 0; ry < rows; ry++) {
        for (let cx = 0; cx < cols; cx++) {
          let sum = 0;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const ny = ry + dy;
              const nx = cx + dx;
              if (ny >= 0 && ny < rows && nx >= 0 && nx < cols) {
                sum += rawBg[ny * cols + nx];
                cnt++;
              }
            }
          }
          bg[ry * cols + cx] = sum / cnt;
        }
      }

      // Normalize luminance: keep crisp dark ink black, wash mid/light watermarks & shadows to white
      const lowCut = 0.42;
      const highCut = 0.76;
      const invSpan = 1 / (highCut - lowCut);

      for (let y = 0; y < h; y++) {
        const ry = Math.min(rows - 1, (y / cell) | 0);
        const rowOff = y * w;
        const bgRow = ry * cols;
        for (let x = 0; x < w; x++) {
          const cx = Math.min(cols - 1, (x / cell) | 0);
          const p = rowOff + x;
          const norm = lum[p] / bg[bgRow + cx];
          const out =
            norm >= highCut
              ? 255
              : norm <= lowCut
              ? 0
              : Math.round((norm - lowCut) * invSpan * 255);
          const idx = p << 2;
          data[idx] = out;
          data[idx + 1] = out;
          data[idx + 2] = out;
          data[idx + 3] = 255;
        }
      }

      ctx.putImageData(imageData, 0, 0);
      return canvas.toDataURL("image/png");
    } catch {
      return dataUrl;
    }
  };

  const runLocalBrowserOCR = async (targetPages: ScannerSourcePage[]) => {
    setOcrStatusText("Running Local OCR (pdfjs-dist + Tesseract) across pages...");
    const worker = await createWorker("eng");
    try {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: "1",
      });
    } catch {
      // Proceed with default Tesseract parameters if unsupported
    }
    const combinedItems: ScannerMedicineRow[] = [];
    const docTypes: ScannerDocumentType[] = [];

    try {
      for (let i = 0; i < targetPages.length; i++) {
        const page = targetPages[i];
        setOcrProgress(Math.round(25 + ((i + 0.5) / targetPages.length) * 65));
        setOcrStatusText(`Scanning page ${i + 1} of ${targetPages.length}: ${page.fileName}...`);

        let rawText = page.embeddedText?.trim() || "";
        if (rawText.length < 40 && page.previewDataUrl) {
          const ocrInput = await preprocessImageForOCR(page.previewDataUrl);
          const ret = await worker.recognize(ocrInput);
          rawText = [rawText, ret.data.text].filter(Boolean).join("\n");
        }

        const parsed = parseOCRText(rawText, {
          inventory,
          catalog,
          sourcePageIndex: i,
          sourceLabel: `${page.fileName} (p.${page.pageNumber})`,
        });

        docTypes.push(parsed.documentType);
        combinedItems.push(...parsed.items);
      }
    } finally {
      await worker.terminate();
    }

    const distinct = Array.from(new Set(docTypes.filter((d) => d !== "unknown")));
    const finalDocType: ScannerDocumentType =
      distinct.length === 0 ? "unknown" : distinct.length === 1 ? distinct[0] : "mixed";

    return { documentType: finalDocType, items: combinedItems };
  };

  const runScan = async () => {
    if (pages.length === 0) return;
    stopCamera();
    setBanner(null);
    setStep("processing");
    setOcrProgress(12);
    setCommitIdempotencyKey("");

    try {
      if (ocrMode === "hybrid") {
        setOcrStatusText(`Analyzing ${pages.length} page(s) with Hybrid Vision AI...`);
        setOcrProgress(35);
        const aiResult = await analyzeScannerPages(pages);

        if (aiResult.engine === "gemini_hybrid" && Array.isArray(aiResult.items)) {
          setOcrProgress(100);
          setUsedEngine("gemini_hybrid");
          setDetectedDocType(aiResult.documentType || "unknown");
          setExtractedItems(aiResult.items);
          setStep("review");
          return;
        }

        // Transparently fall back to local OCR when GEMINI_API_KEY isn't set or Vision AI fails
        if (aiResult.message) {
          setBanner({ type: "info", text: aiResult.message });
        }
      }

      const localRes = await runLocalBrowserOCR(pages);
      setOcrProgress(100);
      setUsedEngine("local_ocr");
      setDetectedDocType(localRes.documentType);
      setExtractedItems(localRes.items);
      setStep("review");
    } catch (err: any) {
      console.error("Scanner error:", err);
      setBanner({
        type: "error",
        text: `Failed to scan documents: ${err instanceof Error ? err.message : String(err)}`,
      });
      setStep("preview");
    }
  };

  // ── 3. REVIEW TABLE MUTATIONS ────────────────────────────────────────────

  const handleUpdateRow = (tempId: string, patch: Partial<ScannerMedicineRow>) => {
    const recheckMatches =
      patch.drugName !== undefined ||
      patch.genericName !== undefined ||
      patch.brandName !== undefined ||
      patch.batchNumber !== undefined ||
      patch.strength !== undefined ||
      patch.dosageForm !== undefined ||
      patch.barcode !== undefined;

    setExtractedItems((prev) =>
      prev.map((row) => {
        if (row.tempId !== tempId) return row;
        const merged: ScannerMedicineRow = { ...row, ...patch };
        return evaluateScannerRow(merged, inventory, catalog, { recheckMatches });
      })
    );
  };

  const handleAddBlankRow = () => {
    const blank = evaluateScannerRow(
      {
        tempId: `manual-${Date.now()}`,
        sourcePageIndex: 0,
        sourceLabel: "Manual entry",
        rawExtractedName: "",
        drugName: "",
        brandName: "",
        genericName: "",
        strength: "",
        dosageForm: "",
        activeIngredient: "",
        manufacturer: "",
        barcode: "",
        category: "",
        categoryLabel: "Unassigned",
        purchasePrice: "",
        sellingPrice: "",
        totalLinePrice: "",
        quantity: "",
        batchNumber: "",
        expiryDate: "",
        safetyThreshold: 10,
        overallConfidence: "high",
        fieldConfidence: {
          name: "high",
          category: "high",
          quantity: "high",
          price: "high",
          batchNumber: "high",
          expiryDate: "high",
        },
        missingFields: [],
        warnings: [],
        needsReview: true,
        reviewReasons: [],
        action: "create_new",
        candidateMatches: [],
      },
      inventory,
      catalog
    );
    setExtractedItems((prev) => [...prev, blank]);
  };

  const handleDuplicateRow = (row: ScannerMedicineRow) => {
    const dup = evaluateScannerRow(
      {
        ...row,
        tempId: `dup-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        batchNumber: row.batchNumber ? `${row.batchNumber}-2` : "",
        action: "new_batch",
        selectedBatchId: undefined,
      },
      inventory,
      catalog
    );
    setExtractedItems((prev) => [...prev, dup]);
  };

  const handleDeleteRow = (tempId: string) => {
    setExtractedItems((prev) => prev.filter((r) => r.tempId !== tempId));
  };

  // ── 4. STATS & PRE-APPROVAL CHECKS ───────────────────────────────────────

  const stats = useMemo(() => {
    const active = extractedItems.filter((i) => i.action !== "skip");
    const ready = active.filter((i) => !i.needsReview).length;
    const reviewNeeded = active.filter((i) => i.needsReview).length;
    const matched = active.filter((i) => i.candidateMatches.length > 0).length;
    const expiredRows = active.filter(
      (i) => i.expiryDate && normalizeAndValidateExpiry(i.expiryDate).isExpired
    );
    const unconfirmedReplace = active.filter(
      (i) => i.action === "replace_batch" && !i.confirmBatchReplace
    );
    const unconfirmedPrice = active.filter((i) => {
      if (i.action !== "add_to_batch" && i.action !== "replace_batch") return false;
      const cand =
        i.candidateMatches.find((c) => c.batchId === i.selectedBatchId) || i.candidateMatches[0];
      return (
        Boolean(cand) &&
        i.sellingPrice !== "" &&
        cand.unitPrice > 0 &&
        Math.abs(Number(i.sellingPrice) - cand.unitPrice) > 0.01 &&
        !i.confirmPriceChange
      );
    });
    return {
      total: extractedItems.length,
      activeCount: active.length,
      ready,
      reviewNeeded,
      matched,
      expiredCount: expiredRows.length,
      unconfirmedReplaceCount: unconfirmedReplace.length,
      unconfirmedPriceCount: unconfirmedPrice.length,
    };
  }, [extractedItems]);

  // ── 5. SAVE DRAFT (ISOLATED FROM LIVE STOCK) & FINAL ATOMIC COMMIT ───────

  const handleSaveDraft = async () => {
    if (extractedItems.length === 0) {
      setBanner({ type: "warning", text: "Add or scan at least one medicine row before saving a draft." });
      return;
    }
    setSavingDraft(true);
    setBanner(null);
    try {
      const saved = await saveScannerDraft({
        id: activeDraftId,
        title: scanTitle.trim() || `Medicine Scan (${new Date().toLocaleDateString()})`,
        documentType: detectedDocType,
        status: stats.reviewNeeded > 0 ? "draft_incomplete" : "ready",
        ocrEngine: usedEngine,
        pageCount: Math.max(1, pages.length),
        sources: pages,
        items: extractedItems,
      });
      setActiveDraftId(saved.id);
      await loadDraftsAndHistory();
      setBanner({
        type: "success",
        text: `Saved as "${saved.status === "draft_incomplete" ? "Draft – Incomplete" : "Ready"}". Inventory, POS, and Customer Portal remain untouched until final approval.`,
      });
    } catch (err: any) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save draft.",
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const handleOpenDraft = (draft: ScannerDraftRecord) => {
    setBanner(null);
    setActiveDraftId(draft.id);
    setScanTitle(draft.title);
    setDetectedDocType(draft.documentType);
    setUsedEngine(draft.ocrEngine);
    setPages(draft.sources.map((s) => ({ ...s })));
    setExtractedItems(
      draft.items.map((r) => evaluateScannerRow(r, inventory, catalog))
    );
    setCommitIdempotencyKey("");
    setActiveTab("import");
    setStep("review");
  };

  const handleDeleteDraft = async (id: string) => {
    try {
      await deleteScannerDraft(id);
      if (activeDraftId === id) setActiveDraftId(undefined);
      await loadDraftsAndHistory();
    } catch (err: any) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Unable to delete draft.",
      });
    }
  };

  const proceedToApproval = () => {
    setBanner(null);
    if (!commitIdempotencyKey) {
      setCommitIdempotencyKey(`scan_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
    }
    setStep("approval");
  };

  const handleFinalCommit = async () => {
    setBanner(null);
    if (stats.activeCount === 0) {
      setBanner({ type: "warning", text: "No active rows selected to commit." });
      return;
    }
    if (stats.reviewNeeded > 0) {
      setBanner({
        type: "error",
        text: `${stats.reviewNeeded} row(s) still have missing required fields or low-confidence errors. Fix them or save as Draft – Incomplete.`,
      });
      setStep("review");
      return;
    }
    if (stats.unconfirmedReplaceCount > 0 || stats.unconfirmedPriceCount > 0) {
      setBanner({
        type: "error",
        text: "Please check all required batch replacement or selling-price change confirmations in the Review table.",
      });
      setStep("review");
      return;
    }
    if (stats.expiredCount > 0 && !allowExpiredConfirmed) {
      setBanner({
        type: "warning",
        text: "Expired medicine date detected. Check the confirmation box below before committing, or correct the date in Review.",
      });
      return;
    }

    const key =
      commitIdempotencyKey || `scan_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    if (!commitIdempotencyKey) setCommitIdempotencyKey(key);

    setCommitting(true);
    try {
      const { summary } = await commitScannerImport({
        idempotencyKey: key,
        draftId: activeDraftId,
        items: extractedItems,
        allowExpiredConfirmed,
      });

      setSummaryData(summary);
      setActiveDraftId(undefined);
      setCommitIdempotencyKey("");
      await Promise.all([refreshDashboardData(), loadDraftsAndHistory()]);
      setStep("summary");
    } catch (err: any) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to commit scanner import.",
      });
    } finally {
      setCommitting(false);
    }
  };

  const unapprovedDraftCount = drafts.filter((d) => d.status !== "approved").length;

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto pb-12">
      {/* Header & Navigation Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/inventory"
            className="group flex items-center gap-2.5 rounded-xl border border-teal-500/30 bg-teal-500/10 px-3.5 py-2 text-xs font-semibold text-teal-300 transition-all hover:bg-teal-500/20 hover:border-teal-500/50 shadow-sm shrink-0"
          >
            <Logo size={24} />
            <span className="flex items-center gap-1">
              <ArrowLeft className="h-3.5 w-3.5 transition-transform group-hover:-translate-x-0.5" />
              Stock Inventory
            </span>
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <Sparkles className="h-6 w-6 text-teal-400" />
              Smart Medicine Scanner 2.0
            </h1>
            <p className="text-sm text-muted">
              Scan printed lists, handwritten sheets, supplier invoices, receipts, or multi-page PDFs into structured stock updates.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 bg-slate-900 border border-slate-800 p-1 rounded-xl shrink-0">
          <Button
            size="sm"
            variant={activeTab === "import" ? "default" : "ghost"}
            className={activeTab === "import" ? "bg-teal-600 hover:bg-teal-700 text-white font-semibold" : "text-slate-400"}
            onClick={() => setActiveTab("import")}
          >
            <Upload className="mr-1.5 h-4 w-4" />
            Scanner Workflow
          </Button>
          <Button
            size="sm"
            variant={activeTab === "drafts" ? "default" : "ghost"}
            className={activeTab === "drafts" ? "bg-teal-600 hover:bg-teal-700 text-white font-semibold" : "text-slate-400"}
            onClick={() => setActiveTab("drafts")}
          >
            <FileEdit className="mr-1.5 h-4 w-4" />
            Drafts ({unapprovedDraftCount})
          </Button>
          <Button
            size="sm"
            variant={activeTab === "history" ? "default" : "ghost"}
            className={activeTab === "history" ? "bg-teal-600 hover:bg-teal-700 text-white font-semibold" : "text-slate-400"}
            onClick={() => setActiveTab("history")}
          >
            <History className="mr-1.5 h-4 w-4" />
            Import History ({history.length})
          </Button>
        </div>
      </div>

      {/* Inline Status / Error Banner (no window.alert) */}
      {banner && (
        <div
          className={`flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3 rounded-xl border p-3.5 text-sm overflow-hidden ${
            banner.type === "error"
              ? "border-red-500/40 bg-red-500/10 text-red-200"
              : banner.type === "warning"
              ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
              : banner.type === "success"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-blue-500/40 bg-blue-500/10 text-blue-200"
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <Info className="h-4 w-4 mt-0.5 shrink-0" />
            <span className="min-w-0 break-words leading-relaxed">{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="self-end sm:self-start text-xs font-medium opacity-80 hover:opacity-100 shrink-0 whitespace-nowrap"
          >
            Dismiss
          </button>
        </div>
      )}

      {activeTab !== "import" ? (
        <ScannerDraftsPanel
          mode={activeTab}
          drafts={drafts}
          history={history}
          loading={loadingDrafts}
          onOpenDraft={handleOpenDraft}
          onDeleteDraft={handleDeleteDraft}
        />
      ) : (
        <div className="space-y-6">
          {/* Stepper */}
          <div className="flex items-center justify-between gap-2 overflow-x-auto pb-2 border-b border-slate-800 text-xs sm:text-sm font-medium">
            {(
              [
                { key: "upload", label: "1. Capture / Upload" },
                { key: "preview", label: "2. Page Queue" },
                { key: "processing", label: "3. Extraction" },
                { key: "review", label: "4. Review & Match" },
                { key: "approval", label: "5. Final Approval" },
              ] as const
            ).map((item, idx, arr) => (
              <div key={item.key} className="contents">
                <div
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg whitespace-nowrap ${
                    step === item.key
                      ? "bg-teal-500/20 text-teal-300 font-bold border border-teal-500/40"
                      : "text-slate-400"
                  }`}
                >
                  <span>{item.label}</span>
                </div>
                {idx < arr.length - 1 && (
                  <ArrowRight className="h-4 w-4 text-slate-600 shrink-0" />
                )}
              </div>
            ))}
          </div>

          {/* STEP 1: CAPTURE / UPLOAD */}
          {step === "upload" && (
            <Card className="border-slate-800 bg-slate-900/70 p-6 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Multi-file Images + PDF Upload */}
                <div className="flex flex-col items-center justify-center p-8 rounded-2xl border-2 border-dashed border-slate-700 bg-slate-950/60 hover:border-teal-500/50 hover:bg-slate-900/80 transition-all text-center">
                  <div className="h-14 w-14 rounded-full bg-teal-500/10 flex items-center justify-center text-teal-400 mb-4 border border-teal-500/30">
                    <Upload className="h-7 w-7" />
                  </div>
                  <h3 className="text-lg font-bold text-white mb-1">
                    Upload Images or PDFs
                  </h3>
                  <p className="text-xs text-slate-400 mb-6 max-w-sm">
                    Select one or multiple photos (JPEG, PNG, WEBP) or multi-page PDF documents (printed lists, handwritten notes, invoices, receipts).
                  </p>
                  <input
                    type="file"
                    ref={fileInputRef}
                    accept="image/*,.pdf,application/pdf"
                    multiple
                    onChange={handleFilesSelected}
                    className="hidden"
                  />
                  <Button
                    onClick={() => fileInputRef.current?.click()}
                    className="bg-teal-600 hover:bg-teal-500 text-white font-semibold gap-2"
                  >
                    <FileText className="h-4 w-4" />
                    Select Images or PDF
                  </Button>
                </div>

                {/* Live Multi-Page Camera */}
                <div className="flex flex-col items-center justify-center p-8 rounded-2xl border-2 border-dashed border-slate-700 bg-slate-950/60 hover:border-teal-500/50 hover:bg-slate-900/80 transition-all text-center">
                  <div className="h-14 w-14 rounded-full bg-amber-500/10 flex items-center justify-center text-amber-400 mb-4 border border-amber-500/30">
                    <Camera className="h-7 w-7" />
                  </div>
                  <h3 className="text-lg font-bold text-white mb-1">Multi-Page Live Camera</h3>
                  <p className="text-xs text-slate-400 mb-6 max-w-sm">
                    Snap multiple pages of supplier invoices, handwritten medicine sheets, or box labels in sequence.
                  </p>
                  {!cameraActive ? (
                    <Button
                      onClick={startCamera}
                      variant="outline"
                      className="border-amber-500/40 text-amber-300 hover:bg-amber-500/10 font-semibold gap-2"
                    >
                      <Camera className="h-4 w-4" />
                      Open Camera
                    </Button>
                  ) : (
                    <div className="w-full flex flex-col items-center gap-3">
                      <div className="relative w-full max-w-sm rounded-xl overflow-hidden border-2 border-teal-500">
                        <video ref={videoRef} autoPlay playsInline className="w-full h-48 object-cover" />
                      </div>
                      <div className="flex gap-2">
                        <Button onClick={captureCameraPhoto} className="bg-emerald-600 hover:bg-emerald-500 text-white font-semibold">
                          Snap Page
                        </Button>
                        <Button onClick={stopCamera} variant="ghost" className="text-slate-400">
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-teal-500/20 bg-teal-500/5 p-4 text-xs text-slate-300 space-y-1.5">
                <p className="font-semibold text-teal-300 flex items-center gap-1.5">
                  <Info className="h-4 w-4" />
                  Smart Medicine Scanner 2.0 Guarantees
                </p>
                <ul className="list-disc list-inside space-y-1 text-slate-400">
                  <li>Extracted names are preserved verbatim and never silently overwritten with guessed matches.</li>
                  <li>Matching existing batches add quantities (<strong className="text-slate-200">existing + scanned</strong>) instead of overwriting stock.</li>
                  <li>Incomplete scans can be saved as <strong className="text-slate-200">Draft – Incomplete</strong> without affecting live POS, Pharmacist, or Portal stock.</li>
                </ul>
              </div>
            </Card>
          )}

          {/* STEP 2: MULTI-PAGE PREVIEW & OCR ENGINE SELECTION */}
          {step === "preview" && pages.length > 0 && (
            <Card className="border-slate-800 bg-slate-900/70 p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h2 className="text-xl font-bold text-white">
                    Document Queue ({pages.length} page{pages.length > 1 ? "s" : ""})
                  </h2>
                  <p className="text-xs text-slate-400">
                    Add additional pages/files, verify readability, and choose extraction strategy.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="file"
                    ref={fileInputRef}
                    accept="image/*,.pdf,application/pdf"
                    multiple
                    onChange={handleFilesSelected}
                    className="hidden"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    className="border-teal-500/40 text-teal-300 hover:bg-teal-500/10"
                  >
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Add More Files / PDFs
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={cameraActive ? captureCameraPhoto : startCamera}
                    className="border-amber-500/40 text-amber-300 hover:bg-amber-500/10"
                  >
                    <Camera className="mr-1.5 h-3.5 w-3.5" />
                    {cameraActive ? "Snap Another Page" : "Snap More Pages"}
                  </Button>
                </div>
              </div>

              {cameraActive && (
                <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4">
                  <video ref={videoRef} autoPlay playsInline className="max-h-56 rounded-lg border border-teal-500" />
                  <div className="flex gap-2">
                    <Button size="sm" onClick={captureCameraPhoto} className="bg-emerald-600 hover:bg-emerald-500 text-white">
                      Capture Page
                    </Button>
                    <Button size="sm" variant="ghost" onClick={stopCamera} className="text-slate-400">
                      Close Camera
                    </Button>
                  </div>
                </div>
              )}

              {/* Page Thumbnails Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {pages.map((p, idx) => (
                  <div
                    key={p.id}
                    className="rounded-xl border border-slate-800 bg-slate-950 overflow-hidden flex flex-col"
                  >
                    <div className="h-44 bg-black flex items-center justify-center p-2">
                      {p.previewDataUrl ? (
                        <img
                          src={p.previewDataUrl}
                          alt={`${p.fileName} page ${p.pageNumber}`}
                          className="max-h-40 object-contain rounded"
                        />
                      ) : (
                        <FileText className="h-10 w-10 text-slate-500" />
                      )}
                    </div>
                    <div className="p-3 flex items-center justify-between gap-2 border-t border-slate-800 text-xs">
                      <div className="min-w-0">
                        <p className="font-medium text-white truncate">
                          {idx + 1}. {p.fileName}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          Page {p.pageNumber} · {p.sourceKind.replace("_", " ")}
                        </p>
                      </div>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => removePage(p.id)}
                        className="h-7 w-7 text-red-400 hover:bg-red-500/20 shrink-0"
                        title="Remove page"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Scan Title & Extraction Strategy */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-300">Scan Session Title</label>
                  <Input
                    value={scanTitle}
                    onChange={(e) => setScanTitle(e.target.value)}
                    placeholder="e.g. Supplier Invoice #1042"
                    className="h-9 text-sm border-slate-700 bg-slate-900"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-300">OCR Extraction Engine</label>
                  <select
                    value={ocrMode}
                    onChange={(e) => setOcrMode(e.target.value as "hybrid" | "local")}
                    className="w-full h-9 rounded-md border border-slate-700 bg-slate-900 px-3 text-xs text-slate-100"
                  >
                    <option value="hybrid">
                      Hybrid Gemini Vision AI + Local Fallback (Recommended for invoices &amp; handwriting)
                    </option>
                    <option value="local">
                      Local Browser OCR Only (pdfjs-dist + Tesseract, $0 external cost)
                    </option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap gap-3">
                <Button
                  onClick={runScan}
                  className="bg-teal-600 hover:bg-teal-500 text-white font-semibold gap-2 flex-1 sm:flex-initial"
                >
                  <Sparkles className="h-4 w-4" />
                  Analyze &amp; Extract {pages.length} Page{pages.length > 1 ? "s" : ""}
                </Button>
                <Button
                  onClick={handleResetScan}
                  variant="outline"
                  className="border-slate-700 text-slate-300 hover:bg-slate-800"
                >
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  Reset Queue
                </Button>
              </div>
            </Card>
          )}

          {/* STEP 3: PROCESSING */}
          {step === "processing" && (
            <Card className="border-slate-800 bg-slate-900/70 p-12 text-center">
              <div className="mx-auto mb-6 h-16 w-16 rounded-full bg-teal-500/20 text-teal-400 flex items-center justify-center border border-teal-500/40">
                <Loader2 className="h-8 w-8 animate-spin" />
              </div>
              <h2 className="text-2xl font-bold text-white mb-2">
                Extracting &amp; Cross-Checking Medicines
              </h2>
              <p className="text-sm text-slate-400 mb-6">{ocrStatusText}</p>
              <div className="w-full max-w-md mx-auto bg-slate-950 h-3 rounded-full overflow-hidden border border-slate-800">
                <div
                  className="bg-teal-500 h-full transition-all duration-300"
                  style={{ width: `${ocrProgress}%` }}
                />
              </div>
            </Card>
          )}

          {/* STEP 4: STRUCTURED REVIEW, MATCHING & DRAFT MODE */}
          {step === "review" && (
            <div className="space-y-5">
              {/* Metadata & KPI Summary */}
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-900/80">
                  <p className="text-[11px] font-semibold text-slate-400">Detected Format</p>
                  <p className="text-sm font-bold text-white mt-1">{docTypeLabel(detectedDocType)}</p>
                  <p className="text-[11px] text-slate-500">
                    {usedEngine === "gemini_hybrid" ? "Vision AI Engine" : "Local Browser OCR"}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-900/80">
                  <p className="text-[11px] font-semibold text-slate-400">Active Rows</p>
                  <p className="text-2xl font-bold text-white tabular-nums">{stats.activeCount}</p>
                </div>
                <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10">
                  <p className="text-[11px] font-semibold text-emerald-300">Ready</p>
                  <p className="text-2xl font-bold text-emerald-400 tabular-nums">{stats.ready}</p>
                </div>
                <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10">
                  <p className="text-[11px] font-semibold text-amber-300">Needs Review</p>
                  <p className="text-2xl font-bold text-amber-400 tabular-nums">{stats.reviewNeeded}</p>
                </div>
                <div className="p-3.5 rounded-xl border border-blue-500/30 bg-blue-500/10">
                  <p className="text-[11px] font-semibold text-blue-300">Catalog Matches</p>
                  <p className="text-2xl font-bold text-blue-400 tabular-nums">{stats.matched}</p>
                </div>
              </div>

              {/* Action Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/90 border border-slate-800 p-4 rounded-xl">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    onClick={handleAddBlankRow}
                    variant="outline"
                    size="sm"
                    className="border-teal-500/40 text-teal-300 hover:bg-teal-500/10"
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Add Missing Row
                  </Button>
                  <Button
                    type="button"
                    onClick={handleSaveDraft}
                    disabled={savingDraft || extractedItems.length === 0}
                    variant="outline"
                    size="sm"
                    className="border-amber-500/40 text-amber-300 hover:bg-amber-500/10"
                  >
                    <Save className="mr-1.5 h-4 w-4" />
                    {savingDraft ? "Saving Draft..." : "Save as Draft – Incomplete"}
                  </Button>
                  <Button
                    type="button"
                    onClick={handleResetScan}
                    variant="ghost"
                    size="sm"
                    className="text-slate-400"
                  >
                    <RotateCcw className="mr-1.5 h-4 w-4" />
                    New Scan
                  </Button>
                </div>

                <Button
                  type="button"
                  onClick={proceedToApproval}
                  disabled={stats.activeCount === 0}
                  className="bg-teal-600 hover:bg-teal-500 text-white font-semibold gap-2"
                >
                  Proceed to Final Approval ({stats.activeCount})
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>

              <ScannerReviewTable
                items={extractedItems}
                onUpdateRow={handleUpdateRow}
                onDuplicateRow={handleDuplicateRow}
                onDeleteRow={handleDeleteRow}
              />
            </div>
          )}

          {/* STEP 5: FINAL APPROVAL */}
          {step === "approval" && (
            <Card className="border-slate-800 bg-slate-900/70 p-6 space-y-6">
              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h2 className="text-2xl font-bold text-white flex items-center gap-2">
                    <ShieldAlert className="h-6 w-6 text-teal-400" />
                    Review &amp; Approve Stock Commit
                  </h2>
                  <p className="text-sm text-slate-400">
                    Transactional commit updates inventory, catalog, and immutable audit logs atomically.
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => setStep("review")}
                    variant="outline"
                    disabled={committing}
                    className="border-slate-700 text-slate-300"
                  >
                    Back to Review
                  </Button>
                  <Button
                    onClick={handleFinalCommit}
                    disabled={
                      committing ||
                      stats.reviewNeeded > 0 ||
                      stats.unconfirmedReplaceCount > 0 ||
                      stats.unconfirmedPriceCount > 0
                    }
                    className="bg-emerald-600 hover:bg-emerald-500 text-white font-semibold gap-2"
                  >
                    {committing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <PackageCheck className="h-4 w-4" />
                    )}
                    {committing ? "Committing Transaction..." : "Approve & Update Inventory"}
                  </Button>
                </div>
              </div>

              {(stats.reviewNeeded > 0 ||
                stats.unconfirmedReplaceCount > 0 ||
                stats.unconfirmedPriceCount > 0) && (
                <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 flex items-start gap-3 text-sm text-amber-200">
                  <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    {stats.reviewNeeded > 0 && (
                      <p>
                        <strong>{stats.reviewNeeded} item(s)</strong> still have missing required fields or low-confidence flags. Return to Review to complete them or save as <strong>Draft – Incomplete</strong>.
                      </p>
                    )}
                    {stats.unconfirmedReplaceCount > 0 && (
                      <p>
                        <strong>{stats.unconfirmedReplaceCount} batch replacement(s)</strong> require your explicit confirmation checkbox in Review.
                      </p>
                    )}
                    {stats.unconfirmedPriceCount > 0 && (
                      <p>
                        <strong>{stats.unconfirmedPriceCount} selling price change(s)</strong> require confirmation in Review.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {stats.expiredCount > 0 && (
                <label className="flex items-start gap-2.5 p-4 rounded-xl border border-red-500/40 bg-red-500/10 text-sm text-red-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowExpiredConfirmed}
                    onChange={(e) => setAllowExpiredConfirmed(e.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    <strong>Warning:</strong> {stats.expiredCount} item(s) have an expired expiry date. Check this box to confirm you still intend to record them, or go back to Review to correct the dates.
                  </span>
                </label>
              )}

              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {extractedItems
                  .filter((i) => i.action !== "skip")
                  .map((item, idx) => {
                    const matched =
                      item.candidateMatches.find((c) => c.batchId === item.selectedBatchId) ||
                      item.candidateMatches[0];
                    return (
                      <div
                        key={item.tempId}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-lg border border-slate-800 bg-slate-950 text-xs"
                      >
                        <div>
                          <span className="font-bold text-white text-sm">
                            {idx + 1}. {item.drugName}
                          </span>
                          <div className="text-slate-400 mt-0.5 flex flex-wrap gap-x-4 gap-y-1">
                            <span>
                              Category:{" "}
                              <strong className="text-slate-200">
                                {getCategoryLabel(item.category)}
                              </strong>
                            </span>
                            <span>
                              Batch: <strong className="text-slate-200">{item.batchNumber || "—"}</strong>
                            </span>
                            <span>
                              Expiry: <strong className="text-slate-200">{item.expiryDate || "—"}</strong>
                            </span>
                            {item.purchasePrice !== "" && (
                              <span>
                                Buy: <strong className="text-slate-200">{item.purchasePrice} ETB</strong>
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          <span className="text-slate-300 tabular-nums">
                            {item.action === "add_to_batch" && matched ? (
                              <>
                                Stock: {matched.quantity} + {item.quantity} ={" "}
                                <strong className="text-blue-300">
                                  {matched.quantity + Number(item.quantity)}
                                </strong>
                              </>
                            ) : (
                              <>
                                Qty: <strong>{item.quantity}</strong>
                              </>
                            )}
                          </span>
                          <span className="text-slate-300 tabular-nums">
                            Sell: <strong>{item.sellingPrice} ETB</strong>
                          </span>
                          <Badge className="bg-teal-500/15 text-teal-300 border-teal-500/30">
                            {item.action.replace(/_/g, " ")}
                          </Badge>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </Card>
          )}

          {/* STEP 6: SUMMARY */}
          {step === "summary" && summaryData && (
            <Card className="border-slate-800 bg-slate-900/70 p-8 text-center space-y-6">
              <div className="mx-auto h-16 w-16 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center border border-emerald-500/40">
                <CheckCircle2 className="h-8 w-8" />
              </div>

              <div>
                <h2 className="text-2xl font-bold text-white">Import Committed Atomically</h2>
                <p className="text-sm text-slate-400 mt-1">
                  Inventory, catalog, and audit logs have been updated in PostgreSQL.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 max-w-2xl mx-auto text-left">
                <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10">
                  <p className="text-xs text-emerald-300 font-medium">New Batches / Items</p>
                  <p className="text-xl font-bold text-emerald-400 tabular-nums">
                    {summaryData.addedCount}
                  </p>
                </div>
                <div className="p-3 rounded-lg border border-blue-500/30 bg-blue-500/10">
                  <p className="text-xs text-blue-300 font-medium">Stock Incremented</p>
                  <p className="text-xl font-bold text-blue-400 tabular-nums">
                    {summaryData.updatedCount}
                  </p>
                </div>
                <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10">
                  <p className="text-xs text-amber-300 font-medium">Batches Replaced</p>
                  <p className="text-xl font-bold text-amber-400 tabular-nums">
                    {summaryData.replacedCount}
                  </p>
                </div>
                <div className="p-3 rounded-lg border border-slate-700 bg-slate-950">
                  <p className="text-xs text-slate-400 font-medium">Skipped</p>
                  <p className="text-xl font-bold text-slate-300 tabular-nums">
                    {summaryData.skippedCount}
                  </p>
                </div>
              </div>

              <div className="pt-4 flex justify-center gap-3">
                <Button
                  onClick={handleResetScan}
                  className="bg-teal-600 hover:bg-teal-500 text-white font-semibold"
                >
                  Start Another Scan
                </Button>
                <Link href="/inventory">
                  <Button variant="outline" className="border-slate-700 text-slate-300">
                    Return to Inventory
                  </Button>
                </Link>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
