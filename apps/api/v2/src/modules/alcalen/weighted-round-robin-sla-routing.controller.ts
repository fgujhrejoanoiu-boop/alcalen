import { ZodError } from "zod";
import { OptimisticLockConflictError } from "../../../../../../core/weighted/weighted_round_robin_sla_routing_repository";
import {
  RoutingDagCycleError,
  type WeightedRoutingService,
} from "../../../../../../core/weighted/weighted_round_robin_sla_routing_service";
import { type AlcalenAuthConfig, type AlcalenRole, enforceAlcalenAuth } from "./alcalen-auth";

interface WeightedRoutingHttpRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  headers: Record<string, string | string[] | undefined>;
  requestedTenantId?: string;
  id?: string;
  body?: unknown;
}

interface WeightedRoutingHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

const ROUTE_PATH = "/api/v2/alcalen/weighted-round-robin-sla-routing";
const WRITE_ROLES: readonly AlcalenRole[] = ["admin", "operator", "service"];
const READ_ROLES: readonly AlcalenRole[] = ["admin", "operator", "member", "auditor", "service"];

async function handleWeightedRoutingRequest(
  req: WeightedRoutingHttpRequest,
  service: WeightedRoutingService,
  authConfig: AlcalenAuthConfig
): Promise<WeightedRoutingHttpResponse> {
  const requiredRoles = req.method === "GET" ? READ_ROLES : WRITE_ROLES;
  const auth = enforceAlcalenAuth(
    {
      headers: req.headers,
      requestedTenantId: req.requestedTenantId,
      requiredRoles,
    },
    authConfig
  );

  if (!auth.ok) {
    return { status: auth.status, headers: auth.headers, body: auth.body };
  }

  const tenantId = auth.actor.tenantId;

  try {
    if (req.method === "POST") {
      const result = await service.executeRouting(tenantId, req.body);
      return {
        status: result.deduplicated ? 200 : 201,
        headers: auth.headers,
        body: { data: result.state, deduplicated: result.deduplicated, events: result.events },
      };
    }

    if (req.method === "GET") {
      if (req.id) {
        const record = await service.getState(tenantId, req.id);
        if (!record) {
          return {
            status: 404,
            headers: auth.headers,
            body: { error: { code: "NOT_FOUND", message: "Routing state not found" } },
          };
        }
        return { status: 200, headers: auth.headers, body: { data: record } };
      }
      const records = await service.listStates(tenantId);
      return { status: 200, headers: auth.headers, body: { data: records } };
    }

    if (req.method === "PATCH") {
      if (!req.id) {
        return {
          status: 400,
          headers: auth.headers,
          body: { error: { code: "BAD_REQUEST", message: "Missing state id" } },
        };
      }
      const updated = await service.transitionState(tenantId, req.id, req.body);
      if (!updated) {
        return {
          status: 404,
          headers: auth.headers,
          body: { error: { code: "NOT_FOUND", message: "Routing state not found" } },
        };
      }
      return { status: 200, headers: auth.headers, body: { data: updated } };
    }

    if (!req.id) {
      return {
        status: 400,
        headers: auth.headers,
        body: { error: { code: "BAD_REQUEST", message: "Missing state id" } },
      };
    }
    const deleted = await service.deleteState(tenantId, req.id);
    if (!deleted) {
      return {
        status: 404,
        headers: auth.headers,
        body: { error: { code: "NOT_FOUND", message: "Routing state not found" } },
      };
    }
    return { status: 200, headers: auth.headers, body: { deleted: true } };
  } catch (err) {
    if (err instanceof OptimisticLockConflictError) {
      return {
        status: 409,
        headers: auth.headers,
        body: { error: { code: "OPTIMISTIC_LOCK_CONFLICT", message: err.message } },
      };
    }
    if (err instanceof ZodError || err instanceof RoutingDagCycleError) {
      return {
        status: 400,
        headers: auth.headers,
        body: { error: { code: "VALIDATION_ERROR", message: err.message } },
      };
    }
    throw err;
  }
}

export { ROUTE_PATH as WEIGHTED_ROUTING_ROUTE_PATH, handleWeightedRoutingRequest };
export type { WeightedRoutingHttpRequest, WeightedRoutingHttpResponse };
