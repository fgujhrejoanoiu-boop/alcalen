import type { PrismaTransaction } from "@calcom/prisma";
import { authorizePrincipal } from "../../../../../../../auth/rebac/authority";
import { createR22RebacPrismaRouteHandlers } from "../../../../../../../auth/rebac/r22_rebac_prisma_repository";
import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function getHandlers() {
  return getSingleFeatureRouteHandlers<PrismaTransaction>("f09", (deps) =>
    createR22RebacPrismaRouteHandlers({
      ...deps,
      resolveAuth: async (request) => authorizePrincipal(deps.prisma, await deps.resolveAuth(request)),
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
