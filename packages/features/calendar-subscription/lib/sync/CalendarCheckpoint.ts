import { prisma } from "@calcom/prisma";
import type { SelectedCalendar } from "@calcom/prisma/client";

type Outcome = { ok: true; syncToken: string | null } | { ok: false };
async function checkpointCalendar(calendar: SelectedCalendar, result: Outcome): Promise<void> {
  const { id, userId, externalId, integration, credentialId, delegationCredentialId, syncToken } = calendar;
  const where = { id, userId, externalId, integration, credentialId, delegationCredentialId, syncToken };
  if (!result.ok) {
    // A late failure must not mark a newer successful page as failed.
    await prisma.selectedCalendar.updateMany({
      where,
      data: { syncErrorAt: new Date(), syncErrorCount: { increment: 1 } },
    });
    return;
  }
  const { count } = await prisma.selectedCalendar.updateMany({
    where,
    data: {
      syncToken: result.syncToken || syncToken,
      syncedAt: new Date(),
      syncErrorAt: null,
      syncErrorCount: 0,
    },
  });
  if (count !== 1) throw new Error("Calendar changed while applying provider events");
}
export { checkpointCalendar };
