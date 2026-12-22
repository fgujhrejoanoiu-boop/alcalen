import type { PrismaTransaction } from "@calcom/prisma";
import { createSmsWhatsappReminderPrismaRouteHandlers } from "../../../../../../../comms/reminders/multi_channel_sms_whatsapp_reminders_prisma_repository";
import { authorizeBookingTeam } from "../../../../../../../core/booking-holds/access";
import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";

function getHandlers() {
  return getSingleFeatureRouteHandlers<PrismaTransaction>("f65", (deps) =>
    createSmsWhatsappReminderPrismaRouteHandlers({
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
