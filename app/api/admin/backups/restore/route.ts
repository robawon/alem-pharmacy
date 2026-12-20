import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  assertValidBackupFilename,
  finalizeBackupRestoreAuditLog,
  restoreBackupTableBatch,
  restoreFromBackupFile,
} from "@/lib/backups";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function sanitizeStaffIdMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 500) break;
    if (typeof k === "string" && typeof v === "string" && k.length <= 128 && v.length <= 128) {
      result[k] = v;
      count += 1;
    }
  }
  return result;
}

export async function POST(request: Request) {
  let session;
  try {
    session = await getSession();
  } catch (error) {
    console.error("Backup restore session error:", error);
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
    const body = await request.json();
    const filename = assertValidBackupFilename(String(body?.filename ?? ""));

    if (body?.action === "finalize") {
      await finalizeBackupRestoreAuditLog(filename, {
        id: session.id,
        role: session.role,
      });
      return NextResponse.json({
        success: true,
        message: `Database restored from "${filename}".`,
      });
    }

    if (typeof body?.table === "string" && body.table.trim().length > 0) {
      const batchResult = await restoreBackupTableBatch(filename, {
        table: body.table.trim(),
        offset: Number(body.offset ?? 0),
        limit: Number(body.limit ?? 500),
        staffIdMap: sanitizeStaffIdMap(body.staffIdMap),
      });
      return NextResponse.json({
        success: true,
        data: batchResult,
      });
    }

    const result = await restoreFromBackupFile(filename, {
      id: session.id,
      role: session.role,
    });

    return NextResponse.json({
      success: true,
      message: `Database restored from "${filename}".`,
      data: result,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to restore backup.";
    console.error("Backup restore failed:", error);
    return NextResponse.json(
      { success: false, message },
      { status: 400 },
    );
  }
}
