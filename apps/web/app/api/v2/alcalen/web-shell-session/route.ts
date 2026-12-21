import { getSingleFeatureRouteHandlers } from "../../../../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";
import { createWebShellSessionPrismaRouteHandlers } from "../../../../../src/shell/web_shell_session_prisma_repository";

function getHandlers() {
  return getSingleFeatureRouteHandlers("f38", createWebShellSessionPrismaRouteHandlers);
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
