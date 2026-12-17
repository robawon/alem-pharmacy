import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  assertValidBackupFilename,
  deleteBackupFile,
  openBackupDownloadStream,
} from "@/lib/backups";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(
  _request: Request,
  context: { params: { filename: string } },
) {
  let session;
  try {
    session = await getSession();
  } catch (error) {
    console.error("Backup download session error:", error);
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
    const filename = assertValidBackupFilename(context.params.filename);
    const { stream, sizeBytes, contentType } =
      await openBackupDownloadStream(filename);

    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(sizeBytes),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const isMissing =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT";
    return NextResponse.json(
      {
        success: false,
        message: isMissing ? "Backup file not found." : "Unable to download backup file.",
      },
      { status: isMissing ? 404 : 400 },
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: { filename: string } },
) {
  let session;
  try {
    session = await getSession();
  } catch (error) {
    console.error("Backup delete session error:", error);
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
    const filename = assertValidBackupFilename(context.params.filename);
    await deleteBackupFile(filename, { id: session.id, role: session.role });
    return NextResponse.json({
      success: true,
      message: `Backup "${filename}" deleted.`,
    });
  } catch (error) {
    const isMissing =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT";
    return NextResponse.json(
      {
        success: false,
        message: isMissing ? "Backup file not found." : "Unable to delete backup file.",
      },
      { status: isMissing ? 404 : 400 },
    );
  }
}
