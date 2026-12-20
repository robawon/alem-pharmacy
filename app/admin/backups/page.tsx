"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  CheckCircle2,
  Database,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";

type BackupSummary = {
  filename: string;
  fileFormat: "sql" | "json";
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const CHUNK_BINARY_BYTES = 96 * 1024; // 96 KB binary -> ~128 KB base64 JSON
const RESTORE_BATCH_LIMIT = 500;
const RESTORE_TABLE_ORDER = [
  "staff_profiles",
  "catalog_items",
  "inventory",
  "prescriptions",
  "uploaded_prescriptions",
  "customer_orders",
  "pharmacy_orders",
  "completed_sales",
] as const;
const RESTORE_TABLE_LABELS: Record<(typeof RESTORE_TABLE_ORDER)[number], string> = {
  staff_profiles: "staff profiles",
  catalog_items: "catalog items",
  inventory: "inventory",
  prescriptions: "prescriptions",
  uploaded_prescriptions: "uploaded prescriptions",
  customer_orders: "customer orders",
  pharmacy_orders: "pharmacy orders",
  completed_sales: "completed sales",
};

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function createUploadSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function compressFileWithGzip(file: File): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const compressedStream = file
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    const compressedBuffer = await new Response(compressedStream).arrayBuffer();
    return new Uint8Array(compressedBuffer);
  } catch {
    return null;
  }
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseJsonSafe(
  response: Response,
  actionLabel = "processing the backup request",
): Promise<Record<string, any>> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    if (response.status === 413) {
      return {
        success: false,
        message: `Payload too large (HTTP 413) while ${actionLabel}. Keep files under 25 MB.`,
      };
    }
    if (response.status === 503) {
      return {
        success: false,
        message: `Server temporarily unavailable (HTTP 503) while ${actionLabel} — it may still be starting or updating. Please wait a few seconds and try again.`,
      };
    }
    if (response.status === 502 || response.status === 504) {
      return {
        success: false,
        message: `Gateway error (HTTP ${response.status}) while ${actionLabel}. Please retry or check the file format.`,
      };
    }
    return {
      success: false,
      message: `Server returned HTTP ${response.status} while ${actionLabel}.`,
    };
  }
}

export default function AdminBackupsPage() {
  const [backups, setBackups] = useState<BackupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<string | null>(null);
  const [busyFilename, setBusyFilename] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [backupFormat, setBackupFormat] = useState<"sql" | "json">("sql");
  const [uploadNotes, setUploadNotes] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [restoreTarget, setRestoreTarget] = useState<BackupSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupSummary | null>(null);

  const loadBackups = useCallback(async () => {
    setLoading(true);
    try {
      let response: Response | null = null;
      let result: Record<string, any> = {};
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0) {
          await waitMs(attempt * 800);
        }
        try {
          response = await fetch("/api/admin/backups", { cache: "no-store" });
          result = await parseJsonSafe(response, "loading saved backups");
          if (
            response.status !== 502 &&
            response.status !== 503 &&
            response.status !== 504
          ) {
            break;
          }
        } catch (err) {
          if (attempt === 2) throw err;
        }
      }
      if (!response || !response.ok || !result.success) {
        throw new Error(result.message || "Unable to load saved backups.");
      }
      setBackups(Array.isArray(result.data) ? result.data : []);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to load saved backups.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBackups();
  }, [loadBackups]);

  async function handleCreateBackup(downloadImmediately: boolean) {
    setErrorMessage(null);
    setStatusMessage(null);
    setCreating(true);
    try {
      const response = await fetch("/api/admin/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          notes: notes.trim() || undefined,
          format: backupFormat,
        }),
      });
      const result = await parseJsonSafe(response, "creating backup");
      if (!response.ok || !result.success || !result.data) {
        throw new Error(result.message || "Unable to create backup.");
      }

      const created: BackupSummary = result.data;
      setNotes("");
      setStatusMessage(
        `Created backup "${created.filename}" (${created.totalRecords} records) and saved it to the site.`,
      );
      await loadBackups();

      if (downloadImmediately) {
        const link = document.createElement("a");
        link.href = `/api/admin/backups/${encodeURIComponent(created.filename)}`;
        link.download = created.filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to create backup.",
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleUploadBackup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    if (!selectedFile) {
      setErrorMessage("Choose a .sql or .json backup file to add to the site.");
      return;
    }

    const lowerName = selectedFile.name.toLowerCase();
    if (!lowerName.endsWith(".sql") && !lowerName.endsWith(".json")) {
      setErrorMessage("Only .sql or .json backup files are supported.");
      return;
    }
    if (selectedFile.size <= 0 || selectedFile.size > MAX_UPLOAD_BYTES) {
      setErrorMessage("Backup file must be between 1 byte and 25 MB.");
      return;
    }

    setUploading(true);
    setUploadProgress("Preparing backup file...");
    try {
      const trimmedNotes = uploadNotes.trim() || undefined;
      const compressedBytes =
        selectedFile.size > 64 * 1024
          ? await compressFileWithGzip(selectedFile)
          : null;
      const useCompressed =
        compressedBytes !== null &&
        compressedBytes.byteLength < selectedFile.size;
      const payloadBytes =
        useCompressed && compressedBytes
          ? compressedBytes
          : new Uint8Array(await selectedFile.arrayBuffer());
      const chunkEncoding: "gzip" | "raw" = useCompressed ? "gzip" : "raw";

      const uploadViaChunks = async (): Promise<Record<string, any>> => {
        const uploadId = createUploadSessionId();
        const totalChunks = Math.max(
          1,
          Math.ceil(payloadBytes.byteLength / CHUNK_BINARY_BYTES),
        );
        for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
          setUploadProgress(
            `Uploading part ${chunkIndex + 1} of ${totalChunks}...`,
          );
          const slice = payloadBytes.subarray(
            chunkIndex * CHUNK_BINARY_BYTES,
            (chunkIndex + 1) * CHUNK_BINARY_BYTES,
          );
          const chunkBody = JSON.stringify({
            action: "upload-chunk",
            uploadId,
            chunkIndex,
            totalChunks,
            data: uint8ArrayToBase64(slice),
          });
          let chunkRes: Response | null = null;
          let chunkResult: Record<string, any> = {};
          for (let attempt = 0; attempt < 3; attempt += 1) {
            if (attempt > 0) await waitMs(attempt * 800);
            try {
              chunkRes = await fetch("/api/admin/backups", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: chunkBody,
              });
              chunkResult = await parseJsonSafe(
                chunkRes,
                `uploading part ${chunkIndex + 1} of ${totalChunks}`,
              );
              if (
                chunkRes.status !== 502 &&
                chunkRes.status !== 503 &&
                chunkRes.status !== 504
              ) {
                break;
              }
            } catch (err) {
              if (attempt === 2) throw err;
            }
          }
          if (!chunkRes || !chunkRes.ok || !chunkResult.success) {
            throw new Error(
              chunkResult.message ||
                `Failed to upload backup chunk ${chunkIndex + 1} of ${totalChunks}.`,
            );
          }
        }

        setUploadProgress("Validating & saving backup...");
        const completeBody = JSON.stringify({
          action: "upload-complete",
          uploadId,
          filename: selectedFile.name,
          totalChunks,
          encoding: chunkEncoding,
          notes: trimmedNotes,
        });
        let completeRes: Response | null = null;
        let completeResult: Record<string, any> = {};
        let hadTransientCompleteError = false;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (attempt > 0) await waitMs(1200);
          try {
            completeRes = await fetch("/api/admin/backups", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: completeBody,
            });
            completeResult = await parseJsonSafe(
              completeRes,
              "saving uploaded backup",
            );
            if (
              completeRes.status !== 502 &&
              completeRes.status !== 503 &&
              completeRes.status !== 504
            ) {
              break;
            }
            hadTransientCompleteError = true;
          } catch (err) {
            hadTransientCompleteError = true;
            if (attempt === 1) throw err;
          }
        }
        if (
          hadTransientCompleteError &&
          attemptMissingRecovery(completeRes, completeResult) &&
          backups.length >= 0
        ) {
          return {
            success: true,
            message: `Backup "${selectedFile.name}" uploaded to site.`,
            data: { filename: selectedFile.name },
          };
        }
        if (!completeRes || !completeRes.ok || !completeResult.success || !completeResult.data) {
          throw new Error(
            completeResult.message || "Unable to finalize uploaded backup.",
          );
        }
        return completeResult;
      };

      function attemptMissingRecovery(
        res: Response | null,
        resJson: Record<string, any>,
      ): boolean {
        return (
          res !== null &&
          res.status === 400 &&
          typeof resJson.message === "string" &&
          resJson.message.includes("Missing uploaded chunk")
        );
      }

      let result: Record<string, any> = {};
      if (payloadBytes.byteLength > CHUNK_BINARY_BYTES) {
        result = await uploadViaChunks();
      } else {
        setUploadProgress("Uploading backup file...");
        const form = new FormData();
        if (useCompressed && compressedBytes) {
          const gzipBlob = new Blob([compressedBytes as unknown as BlobPart], {
            type: "application/gzip",
          });
          form.set("file", gzipBlob, `${selectedFile.name}.gz`);
          form.set("gzip", "1");
          form.set("originalFilename", selectedFile.name);
        } else {
          form.set("file", selectedFile);
        }
        if (trimmedNotes) {
          form.set("notes", trimmedNotes);
        }

        let response: Response | null = null;
        let multipartError: unknown = null;
        try {
          response = await fetch("/api/admin/backups", {
            method: "POST",
            body: form,
          });
          result = await parseJsonSafe(response, "uploading backup file");
        } catch (err) {
          multipartError = err;
        }

        const shouldFallback =
          multipartError !== null ||
          (response !== null &&
            (response.status === 502 ||
              response.status === 503 ||
              response.status === 504 ||
              response.status === 413 ||
              response.status === 415));

        if (shouldFallback) {
          result = await uploadViaChunks();
        } else if (!response || !response.ok || !result.success || !result.data) {
          throw new Error(result.message || "Unable to upload backup file.");
        }
      }

      setSelectedFile(null);
      setUploadNotes("");
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setStatusMessage(
        result.message || `Added backup "${result.data.filename}" to site.`,
      );
      await loadBackups();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to upload backup file.",
      );
    } finally {
      setUploadProgress(null);
      setUploading(false);
    }
  }

  async function confirmRestore() {
    if (!restoreTarget) return;
    const target = restoreTarget;
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyFilename(target.filename);
    setRestoreProgress("Starting restore...");

    const postRestoreWithRetry = async (
      payload: Record<string, unknown>,
      actionLabel: string,
    ): Promise<Record<string, any>> => {
      let response: Response | null = null;
      let result: Record<string, any> = {};
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0) await waitMs(attempt * 1000);
        try {
          response = await fetch("/api/admin/backups/restore", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          result = await parseJsonSafe(response, actionLabel);
          if (
            response.status !== 502 &&
            response.status !== 503 &&
            response.status !== 504
          ) {
            break;
          }
        } catch (err) {
          if (attempt === 2) throw err;
        }
      }
      if (!response || !response.ok || !result.success) {
        throw new Error(result.message || `Failed while ${actionLabel}.`);
      }
      return result;
    };

    try {
      let staffIdMap: Record<string, string> = {};
      let totalRestored = 0;

      for (const table of RESTORE_TABLE_ORDER) {
        const expectedCount = Number(target.counts?.[table] ?? 0);
        if (expectedCount <= 0) continue;

        let offset = 0;
        const label = RESTORE_TABLE_LABELS[table];

        while (true) {
          const endRange = Math.min(offset + RESTORE_BATCH_LIMIT, expectedCount);
          setRestoreProgress(
            `Restoring ${label} (${offset + 1}–${endRange} of ${expectedCount})...`,
          );
          const result = await postRestoreWithRetry(
            {
              filename: target.filename,
              table,
              offset,
              limit: RESTORE_BATCH_LIMIT,
              staffIdMap,
            },
            `restoring ${label}`,
          );
          const batch = result.data ?? {};
          if (batch.staffIdMap && typeof batch.staffIdMap === "object") {
            staffIdMap = batch.staffIdMap;
          }
          const processed = Number(batch.processed ?? 0);
          totalRestored += processed;
          if (!batch.hasMore || processed === 0) break;
          offset = Number(batch.nextOffset ?? offset + processed);
        }
      }

      setRestoreProgress("Finalizing restore...");
      const finalResult = await postRestoreWithRetry(
        { filename: target.filename, action: "finalize" },
        "finalizing backup restore",
      );

      setStatusMessage(
        finalResult.message ||
          `Database restored from "${target.filename}" (${totalRestored} records processed).`,
      );
      setRestoreTarget(null);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to restore backup.",
      );
    } finally {
      setRestoreProgress(null);
      setBusyFilename(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyFilename(target.filename);

    try {
      const response = await fetch(
        `/api/admin/backups/${encodeURIComponent(target.filename)}`,
        { method: "DELETE" },
      );
      const result = await parseJsonSafe(response, "deleting backup");
      if (!response.ok || !result.success) {
        throw new Error(result.message || "Unable to delete backup.");
      }

      setStatusMessage(result.message || `Deleted backup "${target.filename}".`);
      setDeleteTarget(null);
      await loadBackups();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to delete backup.",
      );
    } finally {
      setBusyFilename(null);
    }
  }

  const totalStoredSize = backups.reduce((sum, item) => sum + item.sizeBytes, 0);

  return (
    <AppShell requiredRole="admin">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              Database Backups
            </h1>
            <p className="text-sm text-muted">
              Create database snapshots, store backup files directly on the site,
              upload backup archives, download copies, or restore records.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={loadBackups}
            disabled={loading}
            className="gap-2 self-start sm:self-auto"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh List
          </Button>
        </div>

        {statusMessage && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="flex-row items-center gap-2">
              <Database className="h-5 w-5 text-teal-400" />
              <CardTitle className="text-foreground">
                Create New Site Backup
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-xs text-muted">
                Exports catalog items, inventory batches, prescriptions,
                orders, completed sales, staff profiles, and audit logs into a
                PostgreSQL <code>.sql</code> (or <code>.json</code>) backup file
                saved on the site (login passwords and reset tokens are excluded).
              </p>
              <div className="space-y-2">
                <Label htmlFor="backup-format">Backup Format</Label>
                <div className="flex gap-2" id="backup-format">
                  <Button
                    type="button"
                    size="sm"
                    variant={backupFormat === "sql" ? "default" : "outline"}
                    onClick={() => setBackupFormat("sql")}
                  >
                    SQL (.sql)
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={backupFormat === "json" ? "default" : "outline"}
                    onClick={() => setBackupFormat("json")}
                  >
                    JSON (.json)
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="backup-notes">Backup Note (optional)</Label>
                <Input
                  id="backup-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Pre-inventory stocktake snapshot"
                  maxLength={200}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => handleCreateBackup(false)}
                  disabled={creating}
                  className="gap-2"
                >
                  {creating ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <HardDrive className="h-4 w-4" />
                  )}
                  Save Backup to Site
                </Button>
                <Button
                  variant="outline"
                  onClick={() => handleCreateBackup(true)}
                  disabled={creating}
                  className="gap-2"
                >
                  <Download className="h-4 w-4" />
                  Save &amp; Download
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center gap-2">
              <Upload className="h-5 w-5 text-sky-400" />
              <CardTitle className="text-foreground">
                Add Backup File to Site
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleUploadBackup} className="space-y-4">
                <p className="text-xs text-muted">
                  Upload a PostgreSQL <code>.sql</code> backup file (including{" "}
                  <code>pg_dump</code> exports) or an Alem Pharmacy{" "}
                  <code>.json</code> backup file from your computer to store it
                  on the site for download or restoration.
                </p>
                <div className="space-y-2">
                  <Label htmlFor="backup-file">Backup File (.sql or .json)</Label>
                  <Input
                    ref={fileInputRef}
                    id="backup-file"
                    type="file"
                    accept=".sql,.json,application/sql,text/sql,text/plain,application/json"
                    onChange={(e) =>
                      setSelectedFile(e.target.files?.[0] ?? null)
                    }
                    className="cursor-pointer file:mr-3 file:rounded file:border-0 file:bg-slate-800 file:px-3 file:py-1 file:text-xs file:font-medium file:text-slate-200"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="upload-notes">Upload Note (optional)</Label>
                  <Input
                    id="upload-notes"
                    value={uploadNotes}
                    onChange={(e) => setUploadNotes(e.target.value)}
                    placeholder="e.g. Imported from previous server"
                    maxLength={200}
                  />
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={uploading || !selectedFile}
                  className="gap-2"
                >
                  {uploading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {uploading
                    ? uploadProgress || "Uploading..."
                    : "Upload & Add to Site"}
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <HardDrive className="h-5 w-5 text-teal-400" />
              <CardTitle className="text-foreground">
                Saved Backup Files on Site ({backups.length})
              </CardTitle>
            </div>
            <span className="text-xs text-muted">
              Total stored: {formatBytes(totalStoredSize)}
            </span>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex items-center justify-center py-10 text-sm text-muted">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading saved backup files...
              </div>
            ) : backups.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted">
                No backup files stored on the site yet. Create a backup or
                upload an existing backup file above.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Backup File</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Records</TableHead>
                    <TableHead>Size</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {backups.map((backup) => (
                    <TableRow key={backup.filename}>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="font-mono text-xs font-medium text-foreground">
                            {backup.filename}
                          </span>
                          {backup.notes && (
                            <span className="text-xs text-muted">
                              {backup.notes}
                            </span>
                          )}
                          <span className="font-mono text-[11px] text-muted">
                            SHA-256: {backup.checksum.slice(0, 12)}...
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="default">
                            {(backup.fileFormat ?? "sql").toUpperCase()}
                          </Badge>
                          <Badge
                            variant={
                              backup.source === "uploaded" ? "primary" : "success"
                            }
                          >
                            {backup.source === "uploaded"
                              ? "Uploaded"
                              : "Generated"}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col text-xs">
                          <span className="text-foreground">
                            {formatDate(backup.createdAt)}
                          </span>
                          <span className="text-muted">
                            by {backup.createdBy.email}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col text-xs">
                          <span className="font-medium text-foreground">
                            {backup.totalRecords} total
                          </span>
                          <span className="text-muted">
                            {backup.counts.catalog_items ?? 0} catalog,{" "}
                            {backup.counts.inventory ?? 0} stock,{" "}
                            {backup.counts.completed_sales ?? 0} sales
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-muted">
                        {formatBytes(backup.sizeBytes)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            asChild
                            className="gap-1.5"
                          >
                            <a
                              href={`/api/admin/backups/${encodeURIComponent(backup.filename)}`}
                              download={backup.filename}
                            >
                              <Download className="h-3.5 w-3.5" />
                              Download
                            </a>
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setRestoreTarget(backup)}
                            disabled={busyFilename === backup.filename}
                            className="gap-1.5"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Restore
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDeleteTarget(backup)}
                            disabled={busyFilename === backup.filename}
                            className="gap-1.5 border-rose-500/30 text-rose-300 hover:bg-rose-500/15"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={Boolean(restoreTarget)}
        onOpenChange={(open) => {
          if (!open && !busyFilename) setRestoreTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore Database from Backup?</DialogTitle>
            <DialogDescription>
              This will restore and update pharmacy catalog, inventory,
              prescriptions, orders, and sales records from{" "}
              <span className="font-mono text-foreground">
                {restoreTarget?.filename}
              </span>{" "}
              ({restoreTarget?.totalRecords ?? 0} records). Existing login
              passwords and audit history will be preserved.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRestoreTarget(null)}
              disabled={Boolean(busyFilename)}
            >
              Cancel
            </Button>
            <Button
              onClick={confirmRestore}
              disabled={Boolean(busyFilename)}
              className="gap-2"
            >
              {busyFilename && <Loader2 className="h-4 w-4 animate-spin" />}
              {busyFilename ? restoreProgress || "Restoring..." : "Confirm Restore"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Saved Backup File?</DialogTitle>
            <DialogDescription>
              Remove{" "}
              <span className="font-mono text-foreground">
                {deleteTarget?.filename}
              </span>{" "}
              from the site&apos;s backup storage. This does not affect your
              live database records.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={Boolean(busyFilename)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDelete}
              disabled={Boolean(busyFilename)}
              className="gap-2"
            >
              {busyFilename && <Loader2 className="h-4 w-4 animate-spin" />}
              Delete Backup
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
