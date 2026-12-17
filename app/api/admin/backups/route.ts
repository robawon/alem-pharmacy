import { gunzipSync } from "node:zlib";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  MAX_BACKUP_UPLOAD_BYTES,
  createAndSaveBackup,
  finalizeChunkedBackupUpload,
  listBackupSummaries,
  saveBackupUploadChunk,
  saveUploadedBackupPayload,
} from "@/lib/backups";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isTooLargeDecompressionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: string }).code;
  const msg = error instanceof Error ? error.message.toLowerCase() : "";
  return (
    code === "ERR_BUFFER_TOO_LARGE" ||
    msg.includes("output length") ||
    msg.includes("maxoutputlength") ||
    msg.includes("too large")
  );
}

export async function GET() {
  let session;
  try {
    session = await getSession();
  } catch (error) {
    console.error("Backup GET session error:", error);
    return NextResponse.json(
      { success: false, message: "Authentication service temporarily unavailable." },
      { status: 503 },
    );
  }

  if (!session) {
    return NextResponse.json(
      { success: false, message: "Unauthorized" },
      { status: 401 },
    );
  }
  if (session.role !== "admin") {
    return NextResponse.json(
      { success: false, message: "Forbidden" },
      { status: 403 },
    );
  }

  try {
    const backups = await listBackupSummaries();
    return NextResponse.json({ success: true, data: backups });
  } catch (error) {
    console.error("Failed to list backups:", error);
    return NextResponse.json(
      { success: false, message: "Unable to load saved backups." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  let session;
  try {
    session = await getSession();
  } catch (error) {
    console.error("Backup POST session error:", error);
    return NextResponse.json(
      { success: false, message: "Authentication service temporarily unavailable." },
      { status: 503 },
    );
  }

  if (!session) {
    return NextResponse.json(
      { success: false, message: "Unauthorized" },
      { status: 401 },
    );
  }
  if (session.role !== "admin") {
    return NextResponse.json(
      { success: false, message: "Forbidden" },
      { status: 403 },
    );
  }

  const actor = {
    id: session.id,
    email: session.email,
    name: session.name,
    role: session.role,
  };

  try {
    const contentType = request.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      let form: FormData;
      try {
        form = await request.formData();
      } catch (err) {
        console.error("Multipart formData parse failed:", err);
        return NextResponse.json(
          { success: false, message: "Invalid multipart backup upload payload." },
          { status: 400 },
        );
      }

      const file = form.get("file");
      const notes = form.get("notes");
      const originalFilename = form.get("originalFilename");
      const isGzip = form.get("gzip") === "1";

      if (!(file instanceof Blob)) {
        return NextResponse.json(
          { success: false, message: "Please select a .sql or .json backup file." },
          { status: 400 },
        );
      }

      const filename =
        (typeof originalFilename === "string" && originalFilename.trim()) ||
        (file instanceof File && file.name ? file.name : "uploaded-backup.sql");

      if (file.size > MAX_BACKUP_UPLOAD_BYTES + 64 * 1024) {
        return NextResponse.json(
          { success: false, message: "Backup file must be between 1 byte and 25 MB." },
          { status: 413 },
        );
      }

      const rawBuffer = Buffer.from(await file.arrayBuffer());
      let buffer: Buffer;
      if (isGzip) {
        try {
          buffer = gunzipSync(rawBuffer, {
            maxOutputLength: MAX_BACKUP_UPLOAD_BYTES + 1024,
          });
        } catch (err) {
          if (isTooLargeDecompressionError(err)) {
            return NextResponse.json(
              { success: false, message: "Backup file exceeds the 25 MB limit." },
              { status: 413 },
            );
          }
          return NextResponse.json(
            {
              success: false,
              message: "Compressed backup payload is invalid or corrupted.",
            },
            { status: 400 },
          );
        }
      } else {
        buffer = rawBuffer;
      }

      if (buffer.byteLength > MAX_BACKUP_UPLOAD_BYTES) {
        return NextResponse.json(
          { success: false, message: "Backup file must be between 1 byte and 25 MB." },
          { status: 413 },
        );
      }

      const backup = await saveUploadedBackupPayload(
        {
          filename,
          sizeBytes: buffer.byteLength,
          buffer,
        },
        actor,
        typeof notes === "string" ? notes : undefined,
      );

      return NextResponse.json(
        {
          success: true,
          message: `Backup file "${backup.filename}" added to site.`,
          data: backup,
        },
        { status: 201 },
      );
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === "object") {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      body = {};
    }

    if (body.action === "upload-chunk") {
      const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";
      const chunkIndex = Number(body.chunkIndex);
      const totalChunks = Number(body.totalChunks);
      const data = typeof body.data === "string" ? body.data : "";
      if (!uploadId || !data || data.length > 1024 * 1024) {
        return NextResponse.json(
          { success: false, message: "Invalid backup upload chunk." },
          { status: 400 },
        );
      }
      const buffer = Buffer.from(data, "base64");
      await saveBackupUploadChunk({
        uploadId,
        chunkIndex,
        totalChunks,
        buffer,
      });
      return NextResponse.json({
        success: true,
        chunkIndex,
      });
    }

    if (body.action === "upload-complete") {
      const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";
      const filename =
        typeof body.filename === "string" ? body.filename.trim() : "";
      const totalChunks = Number(body.totalChunks);
      const encoding = body.encoding === "gzip" ? "gzip" : "raw";
      const notes = typeof body.notes === "string" ? body.notes : undefined;

      if (!uploadId || !filename) {
        return NextResponse.json(
          { success: false, message: "Incomplete backup upload metadata." },
          { status: 400 },
        );
      }

      const backup = await finalizeChunkedBackupUpload(
        {
          uploadId,
          filename,
          totalChunks,
          encoding,
          notes,
        },
        actor,
      );

      return NextResponse.json(
        {
          success: true,
          message: `Backup file "${backup.filename}" added to site.`,
          data: backup,
        },
        { status: 201 },
      );
    }

    if (body.action === "upload") {
      const filename =
        typeof body.filename === "string" ? body.filename.trim() : "";
      const content = typeof body.content === "string" ? body.content : "";
      const encoding =
        typeof body.encoding === "string" ? body.encoding : "utf8";
      const notes = typeof body.notes === "string" ? body.notes : undefined;

      if (!filename || !content) {
        return NextResponse.json(
          { success: false, message: "Please select a .sql or .json backup file." },
          { status: 400 },
        );
      }

      if (content.length > 40 * 1024 * 1024) {
        return NextResponse.json(
          { success: false, message: "Backup file must be between 1 byte and 25 MB." },
          { status: 413 },
        );
      }

      let buffer: Buffer;
      if (encoding === "gzip-base64") {
        const compressed = Buffer.from(content, "base64");
        try {
          buffer = gunzipSync(compressed, {
            maxOutputLength: MAX_BACKUP_UPLOAD_BYTES + 1024,
          });
        } catch (err) {
          if (isTooLargeDecompressionError(err)) {
            return NextResponse.json(
              { success: false, message: "Backup file exceeds the 25 MB limit." },
              { status: 413 },
            );
          }
          return NextResponse.json(
            {
              success: false,
              message: "Compressed backup payload is invalid or corrupted.",
            },
            { status: 400 },
          );
        }
      } else if (encoding === "base64") {
        buffer = Buffer.from(content, "base64");
      } else {
        buffer = Buffer.from(content, "utf8");
      }

      if (buffer.byteLength > MAX_BACKUP_UPLOAD_BYTES) {
        return NextResponse.json(
          { success: false, message: "Backup file must be between 1 byte and 25 MB." },
          { status: 413 },
        );
      }

      const backup = await saveUploadedBackupPayload(
        {
          filename,
          sizeBytes: buffer.byteLength,
          buffer,
        },
        actor,
        notes,
      );

      return NextResponse.json(
        {
          success: true,
          message: `Backup file "${backup.filename}" added to site.`,
          data: backup,
        },
        { status: 201 },
      );
    }

    const notes = typeof body.notes === "string" ? body.notes : undefined;
    const format = body.format === "json" ? "json" : "sql";

    const backup = await createAndSaveBackup(actor, notes, format);

    return NextResponse.json(
      {
        success: true,
        message: `Backup "${backup.filename}" created and saved to site.`,
        data: backup,
      },
      { status: 201 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to create or upload backup.";
    const status = message.includes("25 MB") ? 413 : 400;
    console.error("Backup creation/upload failed:", error);
    return NextResponse.json({ success: false, message }, { status });
  }
}
