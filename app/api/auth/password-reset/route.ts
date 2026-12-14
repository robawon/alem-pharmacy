import { randomBytes, createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

function resetConfiguration() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  const from = process.env.SMTP_FROM;
  const appUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (!host || !Number.isInteger(port) || !user || !pass || !from || !appUrl) return null;
  try {
    const parsedUrl = new URL(appUrl);
    if (!["http:", "https:"].includes(parsedUrl.protocol)) return null;
    return { host, port, user, pass, from, appUrl: parsedUrl.origin };
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const config = resetConfiguration();
  if (!config) {
    return NextResponse.json(
      { success: false, message: "Password recovery email is not configured. Contact the system administrator." },
      { status: 503 },
    );
  }

  try {
    const body = await request.json();
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!email) return NextResponse.json({ success: false, message: "Email address is required." }, { status: 400 });

    const profile = await prisma.staff_profiles.findFirst({
      where: { email: { equals: email, mode: "insensitive" }, status: "active", is_active: true },
      select: { id: true, email: true, name: true },
    });
    if (profile) {
      const token = randomBytes(32).toString("hex");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
      await prisma.user_password_resets.upsert({
        where: { staff_id: profile.id },
        create: { staff_id: profile.id, token_hash: tokenHash, expires_at: expiresAt },
        update: { token_hash: tokenHash, expires_at: expiresAt, created_at: new Date() },
      });

      const transporter = nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.port === 465,
        auth: { user: config.user, pass: config.pass },
      });
      const resetUrl = `${config.appUrl}/reset-password?token=${encodeURIComponent(token)}`;
      try {
        await transporter.sendMail({
          from: config.from,
          to: profile.email,
          subject: "Reset your Alem Pharmacy password",
          text: `Hello ${profile.name},\n\nUse this link within 30 minutes to reset your password:\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
        });
      } catch (error) {
        await prisma.user_password_resets.deleteMany({ where: { staff_id: profile.id, token_hash: tokenHash } });
        throw error;
      }
    }

    return NextResponse.json({
      success: true,
      message: "If an active account exists for that address, a reset link has been sent.",
    });
  } catch (error) {
    console.error("Password reset email failed:", error);
    return NextResponse.json({ success: false, message: "Unable to send password reset email." }, { status: 500 });
  }
}
