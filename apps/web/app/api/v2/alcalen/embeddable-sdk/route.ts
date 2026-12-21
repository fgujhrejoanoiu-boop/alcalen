import type { PrismaTransaction } from "@calcom/prisma";
import { authorizeBookingTeam } from "../../../../../../../core/booking-holds/access";
import { createEmbeddableSdkPrismaRouteHandlers } from "../../../../../../../core/embeddable/embeddable_sdk_prisma_repository";
import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function getHandlers() {
  return getSingleFeatureRouteHandlers<PrismaTransaction>("f07", (deps) =>
    createEmbeddableSdkPrismaRouteHandlers({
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
