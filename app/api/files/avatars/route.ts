import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { removeStoredFile, storeUploadedFile } from "@/lib/server-files";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ success: false, message: "Image file is required." }, { status: 400 });
    const stored = await storeUploadedFile(file, "avatars", IMAGE_TYPES, 5 * 1024 * 1024);
    try {
      await prisma.$transaction(async (tx) => {
        await tx.staff_profiles.update({
          where: { id: session.id },
          data: { avatar_url: stored.url },
        });
        await tx.audit_logs.create({
          data: {
            action_type: "PROFILE_AVATAR_UPDATED",
            user_id: session.id,
            user_role: session.role,
            payload_delta: "Updated profile avatar",
          },
        });
      });
    } catch (error) {
      await removeStoredFile(stored.filepath).catch((cleanupError) => console.error("Avatar cleanup failed:", cleanupError));
      throw error;
    }
    return NextResponse.json({ success: true, data: { url: stored.url } });
  } catch (error) {
    console.error("Avatar upload failed:", error);
    return NextResponse.json({ success: false, message: "Unable to save profile image." }, { status: 400 });
  }
}
