import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
  createAndSaveBackup,
  listBackupSummaries,
  saveUploadedBackupFile,
} from "@/lib/backups";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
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
  const session = await getSession();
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
    const contentType = request.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      const notes = form.get("notes");
      if (!(file instanceof File)) {
        return NextResponse.json(
          { success: false, message: "Please select a .sql or .json backup file." },
          { status: 400 },
        );
      }

      const backup = await saveUploadedBackupFile(
        file,
        {
          id: session.id,
          email: session.email,
          name: session.name,
          role: session.role,
        },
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

    const body = await request.json().catch(() => ({}));
    const notes = typeof body?.notes === "string" ? body.notes : undefined;
    const format = body?.format === "json" ? "json" : "sql";

    const backup = await createAndSaveBackup(
      {
        id: session.id,
        email: session.email,
        name: session.name,
        role: session.role,
      },
      notes,
      format,
    );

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
    console.error("Backup creation/upload failed:", error);
    return NextResponse.json(
      { success: false, message },
      { status: 400 },
    );
  }
}
