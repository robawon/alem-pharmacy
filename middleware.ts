import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

const PUBLIC_PATHS = [
  "/",
  "/login",
  "/signup",
  "/reset-password",
  "/robots.txt",
  "/sitemap.xml",
  "/googlec53fe8e337d6bb22.html",
  "/api/auth/login",
];
const PASSWORD_CHANGE_ALLOWED_APIS = new Set([
  "/api/auth/me",
  "/api/auth/logout",
  "/api/auth/password",
]);

const ROLE_PREFIXES: Record<string, string[]> = {
  admin: ["/admin", "/api/admin"],
  pharmacist: ["/pharmacist"],
  cashier: ["/pos"],
  inventory: ["/inventory"],
  customer: ["/portal"],
};

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api/")
  ) {
    if (!pathname.startsWith("/api/")) return NextResponse.next();
  }
  if (pathname === "/api/auth/login" || pathname === "/api/health") {
    return NextResponse.next();
  }

  const token = request.cookies.get("alem_session")?.value;
  if (!token) {
    if (PUBLIC_PATHS.includes(pathname) || pathname.startsWith("/api/")) {
      return NextResponse.next();
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  try {
    const secret = process.env.SESSION_SECRET;
    if (!secret) throw new Error("SESSION_SECRET is not configured");
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
    if (
      typeof payload.sessionId !== "string" ||
      typeof payload.rootId !== "string" ||
      typeof payload.id !== "string"
    ) {
      throw new Error("Session requires reauthentication");
    }
    const role = typeof payload.role === "string" ? payload.role : "";
    const passwordChangeRequired = payload.passwordChangeRequired === true;

    if (pathname.startsWith("/api/")) {
      if (passwordChangeRequired && !PASSWORD_CHANGE_ALLOWED_APIS.has(pathname)) {
        return NextResponse.json(
          { success: false, requiresPasswordChange: true },
          { status: 403 },
        );
      }
      return NextResponse.next();
    }

    if (passwordChangeRequired && pathname !== "/change-password") {
      const url = request.nextUrl.clone();
      url.pathname = "/change-password";
      return NextResponse.redirect(url);
    }

    if (PUBLIC_PATHS.includes(pathname) || pathname === "/change-password") {
      return NextResponse.next();
    }

    for (const [requiredRole, prefixes] of Object.entries(ROLE_PREFIXES)) {
      if (prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
        const isAdminInventoryAccess = requiredRole === "inventory" && role === "admin";
        if (role !== requiredRole && !isAdminInventoryAccess) {
          const url = request.nextUrl.clone();
          url.pathname = "/login";
          url.searchParams.set("next", pathname);
          url.searchParams.set("denied", "1");
          return NextResponse.redirect(url);
        }
      }
    }

    return NextResponse.next();
  } catch {
    if (PUBLIC_PATHS.includes(pathname)) return NextResponse.next();
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { success: false, message: "Unauthorized" },
        { status: 401 },
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|googlec53fe8e337d6bb22\\.html|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};