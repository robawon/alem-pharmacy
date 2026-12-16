import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { ScannerDraftStatus, ScannerMedicineRow } from "@/lib/types";

const ALLOWED_ROLES = new Set(["admin", "inventory"]);
const VALID_STATUSES = new Set<ScannerDraftStatus>(["draft_incomplete", "ready", "approved", "archived"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function toDraftDto(row: any) {
  return {
    id: row.id,
    title: row.title,
    documentType: row.document_type,
    status: row.status,
    ocrEngine: row.ocr_engine === "gemini_hybrid" ? "gemini_hybrid" : "local_ocr",
    pageCount: row.page_count,
    sources: Array.isArray(row.sources) ? row.sources : [],
    items: Array.isArray(row.items) ? row.items : [],
    missingCount: row.missing_count,
    createdBy: row.created_by ?? undefined,
    creatorName: row.creator?.name ?? undefined,
    approvedBy: row.approved_by ?? undefined,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    approvedAt: row.approved_at instanceof Date ? row.approved_at.toISOString() : row.approved_at ?? undefined,
  };
}

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }

  try {
    const [drafts, receipts] = await Promise.all([
      prisma.scanner_import_drafts.findMany({
        orderBy: { updated_at: "desc" },
        take: 40,
        include: {
          creator: { select: { name: true } },
        },
      }),
      prisma.scanner_commit_receipts.findMany({
        orderBy: { created_at: "desc" },
        take: 25,
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        drafts: drafts.map(toDraftDto),
        history: receipts.map((r) => r.summary),
      },
    });
  } catch (error) {
    console.error("[scanner/drafts GET] Error:", error);
    return NextResponse.json(
      { success: false, message: "Unable to load scanner drafts and history" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid JSON payload" }, { status: 400 });
  }

  const items: ScannerMedicineRow[] = Array.isArray(body?.items) ? body.items : [];
  const sources = Array.isArray(body?.sources)
    ? body.sources.map((s: any) => ({
        id: String(s.id ?? ""),
        fileName: String(s.fileName ?? "document"),
        mimeType: String(s.mimeType ?? "image/png"),
        pageNumber: Number(s.pageNumber ?? 1),
        sourceKind: s.sourceKind === "camera" || s.sourceKind === "pdf_page" ? s.sourceKind : "image",
        detectedDocType: s.detectedDocType ? String(s.detectedDocType) : undefined,
      }))
    : [];

  const missingCount = items.reduce(
    (acc, item) =>
      acc +
      (item.action !== "skip" && ((item.missingFields?.length ?? 0) > 0 || item.needsReview)
        ? 1
        : 0),
    0
  );

  const requestedStatus = String(body?.status ?? "") as ScannerDraftStatus;
  const status: ScannerDraftStatus =
    requestedStatus === "ready" && missingCount === 0
      ? "ready"
      : VALID_STATUSES.has(requestedStatus) && requestedStatus !== "approved"
      ? requestedStatus
      : missingCount > 0 || items.length === 0
      ? "draft_incomplete"
      : "ready";

  const draftId = body?.id ? String(body.id) : `draft_${randomUUID()}`;
  const title =
    String(body?.title ?? "").trim() ||
    `${sources[0]?.fileName || "Medicine Scan"} (${new Date().toLocaleDateString()})`;
  const documentType = String(body?.documentType ?? "unknown");
  const ocrEngine = body?.ocrEngine === "gemini_hybrid" ? "gemini_hybrid" : "local_ocr";
  const pageCount = Math.max(1, Number(body?.pageCount ?? sources.length ?? 1));

  try {
    const existing = body?.id
      ? await prisma.scanner_import_drafts.findUnique({ where: { id: draftId } })
      : null;

    if (existing && existing.status === "approved") {
      return NextResponse.json(
        { success: false, message: "Approved scanner sessions cannot be modified as a draft" },
        { status: 409 }
      );
    }

    const saved = await prisma.$transaction(async (tx) => {
      const record = existing
        ? await tx.scanner_import_drafts.update({
            where: { id: draftId },
            data: {
              title,
              document_type: documentType,
              status,
              ocr_engine: ocrEngine,
              page_count: pageCount,
              sources: sources as any,
              items: items as any,
              missing_count: missingCount,
              updated_at: new Date(),
            },
            include: { creator: { select: { name: true } } },
          })
        : await tx.scanner_import_drafts.create({
            data: {
              id: draftId,
              title,
              document_type: documentType,
              status,
              ocr_engine: ocrEngine,
              page_count: pageCount,
              sources: sources as any,
              items: items as any,
              missing_count: missingCount,
              created_by: session.id,
            },
            include: { creator: { select: { name: true } } },
          });

      await tx.audit_logs.create({
        data: {
          action_type: existing ? "SCANNER_DRAFT_UPDATED" : "SCANNER_DRAFT_SAVED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: JSON.stringify({
            draftId: record.id,
            title: record.title,
            status: record.status,
            itemCount: items.length,
            missingCount,
          }),
          performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
          table_name: "scanner_import_drafts",
          record_id: UUID_PATTERN.test(record.id) ? record.id : undefined,
        },
      });

      return record;
    });

    return NextResponse.json({ success: true, data: toDraftDto(saved) });
  } catch (error) {
    console.error("[scanner/drafts POST] Error:", error);
    return NextResponse.json({ success: false, message: "Unable to save draft" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }

  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ success: false, message: "Draft ID is required" }, { status: 400 });
  }

  try {
    const existing = await prisma.scanner_import_drafts.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ success: false, message: "Draft not found" }, { status: 404 });
    }
    if (existing.status === "approved") {
      return NextResponse.json(
        { success: false, message: "Approved scanner sessions cannot be deleted" },
        { status: 409 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.scanner_import_drafts.delete({ where: { id } });
      await tx.audit_logs.create({
        data: {
          action_type: "SCANNER_DRAFT_DELETED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: JSON.stringify({ draftId: id, title: existing.title }),
          performed_by: UUID_PATTERN.test(session.id) ? session.id : undefined,
          table_name: "scanner_import_drafts",
          record_id: UUID_PATTERN.test(id) ? id : undefined,
        },
      });
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[scanner/drafts DELETE] Error:", error);
    return NextResponse.json({ success: false, message: "Unable to delete draft" }, { status: 500 });
  }
}
