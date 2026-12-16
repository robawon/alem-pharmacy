import "server-only";
import { prisma } from "@/lib/prisma";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function auditAccountSwitchEvent(input: {
  event: string;
  actorId: string;
  actorRole: string;
  targetStaffId?: string | null;
  previousStaffId?: string | null;
  newStaffId?: string | null;
  success: boolean;
  reason?: string;
}) {
  await prisma.audit_logs.create({
    data: {
      action_type: input.event,
      user_id: input.actorId,
      user_role: input.actorRole,
      payload_delta: JSON.stringify({
        actorStaffId: input.actorId,
        targetStaffId: input.targetStaffId ?? null,
        previousActiveStaffId: input.previousStaffId ?? null,
        newActiveStaffId: input.newStaffId ?? null,
        success: input.success,
        ...(input.reason ? { reason: input.reason } : {}),
      }),
      performed_by: UUID_PATTERN.test(input.actorId) ? input.actorId : undefined,
      table_name: input.targetStaffId ? "staff_profiles" : undefined,
      record_id:
        input.targetStaffId && UUID_PATTERN.test(input.targetStaffId)
          ? input.targetStaffId
          : undefined,
    },
  });
}