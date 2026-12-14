import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { getStoredFilePath, loadStoredFile, storedFileContentType, type StoredFileKind } from "@/lib/server-files";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: { kind: string; filename: string } },
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });

  const { kind, filename } = context.params;
  if (kind !== "avatars" && kind !== "prescriptions") {
    return NextResponse.json({ success: false, message: "Not found" }, { status: 404 });
  }

  const url = `/api/files/${kind}/${filename}`;
  if (kind === "avatars") {
    const avatar = await prisma.staff_profiles.findFirst({ where: { avatar_url: url }, select: { id: true } });
    if (!avatar) return NextResponse.json({ success: false, message: "Not found" }, { status: 404 });
  } else {
    const upload = await prisma.uploaded_prescriptions.findFirst({
      where: { file_url: url },
      select: { user_id: true },
    });
    if (!upload) return NextResponse.json({ success: false, message: "Not found" }, { status: 404 });
    if (session.role === "customer" ? upload.user_id !== session.id : !["admin", "pharmacist"].includes(session.role)) {
      return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
    }
  }

  try {
    const filePath = getStoredFilePath(kind as StoredFileKind, filename);
    const bytes = await loadStoredFile(filePath);
    const contentType = storedFileContentType(filename);
    if (kind === "avatars" && contentType === "application/pdf") {
      return NextResponse.json({ success: false, message: "Not found" }, { status: 404 });
    }
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Stored file read failed:", error);
    return NextResponse.json({ success: false, message: "File is unavailable." }, { status: 404 });
  }
}
