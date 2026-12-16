import "server-only";
import type { Prisma } from "@/generated/prisma/client";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function invalidateAccountSwitchAuthorizations(
  tx: Prisma.TransactionClient,
  staffId: string,
  actorId: string,
  actorRole: string,
  reason = "credential_changed",
  invalidateOwnedLinks = false,
) {
  const links = await tx.account_switch_links.findMany({
    where: invalidateOwnedLinks
      ? { OR: [{ target_staff_id: staffId }, { owner_staff_id: staffId }] }
      : { target_staff_id: staffId },
    select: { owner_staff_id: true, target_staff_id: true },
  });
  await tx.account_switch_links.deleteMany({
    where: invalidateOwnedLinks
      ? { OR: [{ target_staff_id: staffId }, { owner_staff_id: staffId }] }
      : { target_staff_id: staffId },
  });
  await tx.account_switch_sessions.deleteMany({
    where: { OR: [{ root_staff_id: staffId }, { active_staff_id: staffId }] },
  });

  for (const link of links) {
    await tx.audit_logs.create({
      data: {
        action_type: "ACCOUNT_SWITCH_AUTHORIZATION_INVALIDATED",
        user_id: actorId,
        user_role: actorRole,
        payload_delta: JSON.stringify({
          actorStaffId: actorId,
          ownerStaffId: link.owner_staff_id,
          targetStaffId: link.target_staff_id,
          previousActiveStaffId: null,
          newActiveStaffId: null,
          success: true,
          reason,
        }),
        performed_by: UUID_PATTERN.test(actorId) ? actorId : undefined,
        table_name: "account_switch_links",
        record_id: UUID_PATTERN.test(link.target_staff_id) ? link.target_staff_id : undefined,
      },
    });
  }
}