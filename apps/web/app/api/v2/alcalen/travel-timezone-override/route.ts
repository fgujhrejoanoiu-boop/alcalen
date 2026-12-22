import type { PrismaTransaction } from "@calcom/prisma";
import { authorizeBookingTeam } from "../../../../../../../core/booking-holds/access";
import {
  createTravelTimezoneOverridePrismaRouteHandlers,
  reserveTravelWindow,
} from "../../../../../../../core/travel-timezone/multi_timezone_travel_geo_override_prisma_repository";
import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function getHandlers() {
  return getSingleFeatureRouteHandlers<PrismaTransaction>("f61", (deps) =>
    createTravelTimezoneOverridePrismaRouteHandlers({
      ...deps,
      reserveWindow: (tenantId, receipt, window) =>
        reserveTravelWindow(deps.prisma, tenantId, receipt, window),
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
