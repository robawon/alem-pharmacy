import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  assertValidBackupFilename,
  restoreFromBackupFile,
} from "@/lib/backups";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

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
