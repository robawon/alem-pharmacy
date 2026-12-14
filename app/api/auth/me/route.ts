import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getSession({ allowPasswordChange: true });

    if (!user) {
      return Response.json(
        { success: false, user: null },
        { status: 401 }
      );
    }

    return Response.json({
      success: true,
      user,
    });
  } catch (error) {
    console.error("Session check failed:", error);

    return Response.json(
      { success: false, user: null },
      { status: 500 }
    );
  }
}