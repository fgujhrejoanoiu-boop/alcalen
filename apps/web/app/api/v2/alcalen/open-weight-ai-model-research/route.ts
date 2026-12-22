import type { PrismaTransaction } from "@calcom/prisma";
import { createOpenWeightAiModelResearchPrismaRouteHandlers } from "../../../../../../../ai/model-research/open_weight_ai_model_research_prisma_repository";
import { authorizeBookingTeam } from "../../../../../../../core/booking-holds/access";
import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function getHandlers() {
  return getSingleFeatureRouteHandlers<PrismaTransaction>("f79", (deps) =>
    createOpenWeightAiModelResearchPrismaRouteHandlers({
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
