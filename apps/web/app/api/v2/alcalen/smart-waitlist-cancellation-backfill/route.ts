import type { PrismaTransaction } from "@calcom/prisma";
import { authorizeBookingTeam } from "../../../../../../../core/booking-holds/access";
import {
  createSmartWaitlistBackfillPrismaRouteHandlers,
  reserveWaitlistSlot,
} from "../../../../../../../core/waitlist/smart_waitlist_backfill_prisma_repository";
import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function getHandlers() {
  return getSingleFeatureRouteHandlers<PrismaTransaction>("f54", (deps) =>
    createSmartWaitlistBackfillPrismaRouteHandlers({
      ...deps,
      reserveSlot: (tenantId, slot) => reserveWaitlistSlot(deps.transaction, tenantId, slot),
      resolveAuth: async (request) => authorizeBookingTeam(deps.prisma, await deps.resolveAuth(request)),
    })
  );
}

export async function GET(request: Request): Promise<Response> {
  return getHandlers().GET(request);
}

export async function POST(request: Request): Promise<Response> {
  return getHandlers().POST(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return getHandlers().PATCH(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return getHandlers().DELETE(request);
}
