import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { removeStoredFile, storeUploadedFile } from "@/lib/server-files";

const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const MAX_FILE_BYTES = 10 * 1024 * 1024;

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist", "customer"].includes(session.role)) {
    return NextResponse.json({ success: true, data: [] });
  }
  const uploads = await prisma.uploaded_prescriptions.findMany({
    where: session.role === "customer" ? { user_id: session.id } : undefined,
    orderBy: { uploaded_at: "desc" },
  });
  return NextResponse.json({ success: true, data: uploads });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (session.role !== "customer") return NextResponse.json({ success: false, message: "Only customer accounts can submit prescriptions." }, { status: 403 });

  let filepath: string | undefined;
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ success: false, message: "Prescription file is required." }, { status: 400 });
    const doctorName = String(form.get("doctorName") ?? "").trim();
    const patientNotes = String(form.get("patientNotes") ?? "").trim();
    const targetDrugName = String(form.get("targetDrugName") ?? "").trim();
    const requestedQuantity = Number.parseInt(String(form.get("requestedQuantity") ?? "1"), 10);
    if (!doctorName) return NextResponse.json({ success: false, message: "Doctor name is required." }, { status: 400 });
    if (!Number.isInteger(requestedQuantity) || requestedQuantity < 1 || requestedQuantity > 10000) {
      return NextResponse.json({ success: false, message: "Requested quantity must be between 1 and 10,000." }, { status: 400 });
    }

    const stored = await storeUploadedFile(file, "prescriptions", ALLOWED_TYPES, MAX_FILE_BYTES);
    filepath = stored.filepath;
    const id = randomUUID();
    const row = await prisma.$transaction(async (tx) => {
      const upload = await tx.uploaded_prescriptions.create({
        data: {
          id,
          file_name: file.name.slice(0, 255),
          file_url: stored.url,
          doctor_name: doctorName,
          target_drug_name: targetDrugName || null,
          patient_notes: patientNotes || null,
          user_id: session.id,
          status: "pending_review",
          requested_quantity: requestedQuantity,
        },
      });
      await tx.audit_logs.create({
        data: {
          action_type: "PRESCRIPTION_UPLOADED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: `Uploaded prescription ${file.name.slice(0, 255)} for review`,
        },
      });
      return upload;
    });
    return NextResponse.json({ success: true, data: row }, { status: 201 });
  } catch (error) {
    if (filepath) await removeStoredFile(filepath).catch((cleanupError) => console.error("Uploaded file cleanup failed:", cleanupError));
    console.error("Prescription upload failed:", error);
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : "Unable to upload prescription." }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  if (!["admin", "pharmacist"].includes(session.role)) {
    return NextResponse.json({ success: false, message: "Forbidden" }, { status: 403 });
  }
  try {
    const body = await request.json();
    const id = String(body.id ?? "");
    const status = String(body.status ?? "");
    if (!id || !["approved", "rejected"].includes(status)) {
      return NextResponse.json({ success: false, message: "An upload ID and valid review status are required." }, { status: 400 });
    }
    const reason = String(body.reason ?? "").trim();
    if (status === "rejected" && !reason) {
      return NextResponse.json({ success: false, message: "A rejection reason is required." }, { status: 400 });
    }
    const row = await prisma.$transaction(async (tx) => {
      const current = await tx.uploaded_prescriptions.findUnique({ where: { id } });
      if (!current) throw new Error("Prescription upload not found.");
      if (current.status !== "pending_review") throw new Error("Only pending uploads can be reviewed.");
      const updated = await tx.uploaded_prescriptions.update({ where: { id }, data: { status } });
      await tx.audit_logs.create({
        data: {
          action_type: status === "approved" ? "PRESCRIPTION_UPLOAD_APPROVED" : "PRESCRIPTION_UPLOAD_REJECTED",
          user_id: session.id,
          user_role: session.role,
          payload_delta: `${status === "approved" ? "Approved" : `Rejected`} prescription upload ${id}${status === "rejected" ? `: ${reason}` : ""}`,
        },
      });
      return updated;
    });
    return NextResponse.json({ success: true, data: row });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to review prescription upload.";
    console.error("Prescription upload review failed:", error);
    return NextResponse.json({ success: false, message }, { status: 400 });
  }
}
