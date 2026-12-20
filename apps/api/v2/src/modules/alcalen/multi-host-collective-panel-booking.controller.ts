import { ZodError } from "zod";
import { OptimisticLockConflictError } from "../../../../../../core/multi-host/multi_host_collective_panel_booking_repository";
import type { MultiHostCollectivePanelBookingService } from "../../../../../../core/multi-host/multi_host_collective_panel_booking_service";
import type { AlcalenAuthConfig, AlcalenRole } from "./alcalen-auth";
import { enforceAlcalenAuth } from "./alcalen-auth";

const MULTI_HOST_PANEL_ROUTE = "/api/v2/alcalen/multi-host-collective-panel-booking" as const;

const READ_ROLES: readonly AlcalenRole[] = ["admin", "operator", "member", "auditor", "service"];
const WRITE_ROLES: readonly AlcalenRole[] = ["admin", "operator", "service"];
const DELETE_ROLES: readonly AlcalenRole[] = ["admin", "service"];

const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

interface MultiHostPanelHttpRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path?: string;
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | undefined>;
  body?: unknown;
}

interface MultiHostPanelHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(value)) {
        return value[0]?.trim();
      }
      if (typeof value === "string") {
        return value.trim();
      }
      return undefined;
    }
  }
  return undefined;
}

function extractRequestedTenantId(request: MultiHostPanelHttpRequest): string | undefined {
  const queryTenant = request.query?.tenantId?.trim();
  if (queryTenant) {
    return queryTenant;
  }
  if (request.body && typeof request.body === "object" && !Array.isArray(request.body)) {
    const bodyTenant = (request.body as Record<string, unknown>).tenantId;
    if (typeof bodyTenant === "string" && bodyTenant.trim().length > 0) {
      return bodyTenant.trim();
    }
  }
  return undefined;
}

function requiredRolesForMethod(method: MultiHostPanelHttpRequest["method"]): readonly AlcalenRole[] {
  if (method === "GET") {
    return READ_ROLES;
  }
  if (method === "DELETE") {
    return DELETE_ROLES;
  }
  return WRITE_ROLES;
}

function respond(status: number, body: unknown): MultiHostPanelHttpResponse {
  return {
    status,
    headers: { ...NO_STORE_HEADERS },
    body,
  };
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: transactional multi-stage handler kept cohesive for linear auditability
async function handleMultiHostPanelRequest(
  request: MultiHostPanelHttpRequest,
  service: MultiHostCollectivePanelBookingService,
  authConfig: AlcalenAuthConfig
): Promise<MultiHostPanelHttpResponse> {
  const requestedTenantId = extractRequestedTenantId(request);
  const auth = enforceAlcalenAuth(
    {
      headers: request.headers,
      requestedTenantId,
      requiredRoles: requiredRolesForMethod(request.method),
    },
    authConfig
  );

  if (!auth.ok) {
    return {
      status: auth.status,
      headers: { ...NO_STORE_HEADERS, ...auth.headers },
      body: auth.body,
    };
  }

  const tenantId = auth.actor.tenantId;

  try {
    if (request.method === "GET") {
      const id = request.query?.id?.trim();
      if (id) {
        const panel = await service.getPanel(tenantId, id);
        if (!panel) {
          return respond(404, {
            error: {
              code: "NOT_FOUND",
              message: `Panel booking state ${id} was not found`,
            },
          });
        }
        return respond(200, {
          data: panel,
          checksumValid: service.verifyAuditChecksum(panel),
        });
      }

      const rawLimit = request.query?.limit ? Number.parseInt(request.query.limit, 10) : 50;
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
      const panels = await service.listPanels(tenantId, limit);
      return respond(200, {
        data: panels,
        count: panels.length,
      });
    }

    if (request.method === "POST") {
      const headerIdempotency = readHeader(request.headers, "idempotency-key");
      const bodyRecord =
        request.body && typeof request.body === "object" && !Array.isArray(request.body)
          ? (request.body as Record<string, unknown>)
          : undefined;
      const bodyIdempotency =
        typeof bodyRecord?.idempotencyKey === "string" ? bodyRecord.idempotencyKey.trim() : undefined;
      const idempotencyKey = headerIdempotency ?? bodyIdempotency;

      if (!idempotencyKey || idempotencyKey.length < 8) {
        return respond(400, {
          error: {
            code: "MISSING_IDEMPOTENCY_KEY",
            message: "Idempotency-Key header (min 8 characters) is required for POST requests",
          },
        });
      }

      const result = await service.createOrReplayPanel(tenantId, idempotencyKey, request.body);
      return respond(result.created ? 201 : 200, {
        data: result.state,
        created: result.created,
        events: result.events,
      });
    }

    if (request.method === "PATCH") {
      const result = await service.applyDelta(tenantId, request.body);
      return respond(200, {
        data: result.state,
        events: result.events,
      });
    }

    if (request.method === "DELETE") {
      const id = request.query?.id?.trim();
      if (!id) {
        return respond(400, {
          error: {
            code: "MISSING_ID",
            message: "Query parameter id is required for DELETE requests",
          },
        });
      }
      const deleted = await service.deletePanel(tenantId, id);
      if (!deleted) {
        return respond(404, {
          error: {
            code: "NOT_FOUND",
            message: `Panel booking state ${id} was not found`,
          },
        });
      }
      return respond(200, { deleted: true, id });
    }

    return respond(405, {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: "Unsupported HTTP method",
      },
    });
  } catch (error) {
    if (error instanceof ZodError) {
      return respond(400, {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request payload failed schema validation",
          issues: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      });
    }
    if (error instanceof OptimisticLockConflictError) {
      return respond(409, {
        error: {
          code: error.code,
          message: error.message,
          expectedVersion: error.expectedVersion,
          actualVersion: error.actualVersion,
        },
      });
    }
    const message = error instanceof Error ? error.message : "Internal processing error";
    if (message.includes("not found")) {
      return respond(404, {
        error: {
          code: "NOT_FOUND",
          message,
        },
      });
    }
    if (message.includes("Delta rejected")) {
      return respond(400, {
        error: {
          code: "INVALID_DELTA",
          message,
        },
      });
    }
    return respond(500, {
      error: {
        code: "INTERNAL_ERROR",
        message: "Failed to process multi-host panel booking request",
      },
    });
  }
}

export { MULTI_HOST_PANEL_ROUTE, handleMultiHostPanelRequest };
export type { MultiHostPanelHttpRequest, MultiHostPanelHttpResponse };
