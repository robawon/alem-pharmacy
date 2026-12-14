
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await getSession();
    if (!session) return Response.json({ success: false, message: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin") return Response.json({ success: false, message: "Forbidden" }, { status: 403 });
    const result = await prisma.$queryRaw<
      Array<{ database: string }>
    >`SELECT current_database() AS database`;

    return Response.json({
      success: true,
      message: "Database connected successfully",
      database: result[0]?.database,
    });
  } catch (error) {
    console.error("Database test failed:", error);

    return Response.json(
      { success: false, message: "Database connection failed" },
      { status: 500 }
    );
  }
}
