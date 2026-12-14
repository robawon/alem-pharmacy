import { getSession } from "@/lib/auth";

export async function GET() {
  const user = await getSession();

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
}