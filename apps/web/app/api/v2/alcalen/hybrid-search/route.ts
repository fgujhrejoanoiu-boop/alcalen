import type { PrismaTransaction } from "@calcom/prisma";
import { authorizeBookingTeam } from "../../../../../../../core/booking-holds/access";
import { createR24HybridSearchPrismaRouteHandlers } from "../../../../../../../search/meili/r24_hybrid_search_prisma_repository";
import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function getHandlers() {
  return getSingleFeatureRouteHandlers<PrismaTransaction>("f14", (deps) =>
    createR24HybridSearchPrismaRouteHandlers({
      ...deps,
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
