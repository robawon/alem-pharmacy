
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { createSession, hasMultiRoleSwitchAccess } from "@/lib/auth";

type StaffAccount = {
  id: string;
  email: string;
  name: string;
  role: string;
  is_verified: boolean;
  password_change_required: boolean;
  password_hash: string;
};

export async function POST(request: Request) {
  let phase: "request" | "account_lookup" | "password_verification" | "session_creation" = "request";

  try {
    const body = await request.json();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");

    if (!email || !password) {
      return Response.json(
        { success: false, message: "Email and password are required." },
        { status: 400 }
      );
    }

    phase = "account_lookup";
    const accounts = await prisma.$queryRaw<StaffAccount[]>`
      SELECT
        s.id,
        s.email,
        s.name,
        s.role,
        s.is_verified,
        c.password_change_required,
        c.password_hash
      FROM public.staff_profiles s
      INNER JOIN public.user_credentials c
        ON c.staff_id = s.id
      WHERE LOWER(s.email) = ${email}
        AND s.status = 'active'
        AND s.is_active = TRUE
        AND (s.role = 'customer' OR s.is_verified = TRUE)
      LIMIT 1
    `;

    const account = accounts[0];

    if (!account) {
      return Response.json(
        { success: false, message: "Invalid email or password." },
        { status: 401 }
      );
    }

    phase = "password_verification";
    const validPassword = await verifyPassword(
      password,
      account.password_hash
    );

    if (!validPassword) {
      return Response.json(
        { success: false, message: "Invalid email or password." },
        { status: 401 }
      );
    }

    phase = "session_creation";
    await createSession({
      id: account.id,
      email: account.email,
      name: account.name,
      role: account.role,
      rootId: account.id,
      sessionId: "",
      passwordChangeRequired: account.password_change_required,
    });

    const canSwitchAccounts = await hasMultiRoleSwitchAccess(account.id, account.role);

    return Response.json({
      success: true,
      message: "Login successful.",
      requiresPasswordChange: account.password_change_required,
      user: {
        id: account.id,
        email: account.email,
        name: account.name,
        role: account.role,
        passwordChangeRequired: account.password_change_required,
        canSwitchAccounts,
      },
    });
  } catch (error) {
    const errorType = error instanceof Error ? error.name : typeof error;
    const errorCode =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : undefined;
    const errorMeta =
      typeof error === "object" &&
      error !== null &&
      "meta" in error &&
      typeof error.meta === "object" &&
      error.meta !== null
        ? (error.meta as Record<string, unknown>)
        : undefined;
    const driverAdapterError =
      errorMeta &&
      typeof errorMeta.driverAdapterError === "object" &&
      errorMeta.driverAdapterError !== null
        ? (errorMeta.driverAdapterError as Record<string, unknown>)
        : undefined;
    const driverCause =
      driverAdapterError && "cause" in driverAdapterError
        ? driverAdapterError.cause
        : undefined;
    const errorMessage =
      error instanceof Error
        ? error.message.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, "[REDACTED_URL]")
        : undefined;
    console.error("Login request failed.", {
      phase,
      errorType,
      errorCode,
      driverCause,
      errorMessage,
    });

    return Response.json(
      {
        success: false,
        message:
          phase === "session_creation"
            ? "Unable to establish a secure session. Please contact the system administrator."
            : phase === "account_lookup"
              ? "The authentication service is temporarily unavailable. Please try again later."
              : "Unable to process the login request. Please try again later.",
      },
      { status: 500 }
    );
  }
}
