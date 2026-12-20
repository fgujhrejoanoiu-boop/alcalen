import { ZodError } from "zod";
import {
  HipaaSlotNotFoundError,
  OptimisticLockConflictError,
} from "../../../../../../core/hipaa-safe/hipaa_safe_clinical_appointment_slots_repository";
import type {
  HipaaClinicalSlotService,
  HipaaSlotProgressEvent,
} from "../../../../../../core/hipaa-safe/hipaa_safe_clinical_appointment_slots_service";
import {
  CyclicPolicyGraphError,
  HipaaComplianceBoundaryError,
  UnknownPolicyDependencyError,
} from "../../../../../../core/hipaa-safe/hipaa_safe_clinical_appointment_slots_service";
import type { AlcalenAuthConfig, AlcalenRole } from "./alcalen-auth";
import { enforceAlcalenAuth } from "./alcalen-auth";

const HIPAA_CLINICAL_SLOTS_ROUTE = "/api/v2/alcalen/hipaa-safe-clinical-appointment-slots";

const BASE_SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

type HipaaHttpMethod = "POST" | "GET" | "PATCH" | "DELETE";

interface HipaaClinicalSlotHttpRequest {
  method: HipaaHttpMethod;
  path?: string;
  headers: Record<string, string | string[] | undefined>;
  params?: {
    id?: string;
    tenantId?: string;
  };
  query?: {
    limit?: string | number;
    verifyAudit?: boolean | string;
    streamProgress?: boolean | string;
  };
  body?: unknown;
}

interface HipaaClinicalSlotHttpResponse {
  status: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500;
  headers: Record<string, string>;
  body: unknown;
}

interface HipaaClinicalSlotControllerDeps {
  service: HipaaClinicalSlotService;
  authConfig: AlcalenAuthConfig;
}

function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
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

function requiredRolesForMethod(method: HipaaHttpMethod): readonly AlcalenRole[] {
  switch (method) {
    case "GET":
      return ["admin", "operator", "auditor", "service"];
    case "POST":
    case "PATCH":
      return ["admin", "operator", "service"];
    case "DELETE":
      return ["admin", "operator"];
  }
}

function isTruthyFlag(value: boolean | string | undefined): boolean {
  return value === true || value === "true" || value === "1";
}

function errorResponse(
  status: 400 | 401 | 403 | 404 | 409 | 500,
  code: string,
  message: string,
  details?: unknown
): HipaaClinicalSlotHttpResponse {
  return {
    status,
    headers: { ...BASE_SECURITY_HEADERS },
    body: {
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
    },
  };
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: transactional multi-stage handler kept cohesive for linear auditability
async function handleHipaaClinicalSlotRequest(
  request: HipaaClinicalSlotHttpRequest,
  deps: HipaaClinicalSlotControllerDeps
): Promise<HipaaClinicalSlotHttpResponse> {
  const authDecision = enforceAlcalenAuth(
    {
      headers: request.headers,
      requestedTenantId: request.params?.tenantId,
      requiredRoles: requiredRolesForMethod(request.method),
    },
    deps.authConfig
  );

  if (!authDecision.ok) {
    return {
      status: authDecision.status,
      headers: { ...BASE_SECURITY_HEADERS, ...authDecision.headers },
      body: authDecision.body,
    };
  }

  const { actor } = authDecision;
  const responseHeaders: Record<string, string> = {
    ...BASE_SECURITY_HEADERS,
    ...authDecision.headers,
  };

  try {
    if (request.method === "POST") {
      const idempotencyKey = getHeaderValue(request.headers, "idempotency-key");
      if (!idempotencyKey || idempotencyKey.length === 0) {
        return errorResponse(
          400,
          "MISSING_IDEMPOTENCY_KEY",
          "Idempotency-Key header is required for clinical slot creation"
        );
      }

      if (isTruthyFlag(request.query?.streamProgress)) {
        const progressFrames: HipaaSlotProgressEvent[] = [];
        const gen = deps.service.streamCreateClinicalSlot(
          {
            tenantId: actor.tenantId,
            actorId: actor.actorId,
            idempotencyKey,
          },
          request.body
        );
        let next = await gen.next();
        while (!next.done) {
          progressFrames.push(next.value);
          next = await gen.next();
        }
        const result = next.value;
        return {
          status: result.idempotentReplay ? 200 : 201,
          headers: responseHeaders,
          body: {
            data: result.slot,
            progress: progressFrames,
            meta: {
              idempotentReplay: result.idempotentReplay,
              degradedMode: result.degradedMode,
              fallbackCode: result.fallbackCode,
              latencyMs: result.latencyMs,
              eventType: result.event.eventType,
            },
          },
        };
      }

      const result = await deps.service.createClinicalSlot(
        {
          tenantId: actor.tenantId,
          actorId: actor.actorId,
          idempotencyKey,
        },
        request.body
      );

      return {
        status: result.idempotentReplay ? 200 : 201,
        headers: responseHeaders,
        body: {
          data: result.slot,
          meta: {
            idempotentReplay: result.idempotentReplay,
            degradedMode: result.degradedMode,
            fallbackCode: result.fallbackCode,
            latencyMs: result.latencyMs,
            eventType: result.event.eventType,
          },
        },
      };
    }

    if (request.method === "GET") {
      const slotId = request.params?.id;
      if (slotId !== undefined && slotId.length > 0) {
        const found = await deps.service.getClinicalSlot(actor.tenantId, slotId);
        if (found === null) {
          const existsElsewhere = await deps.service.existsForAnyTenant(slotId);
          if (existsElsewhere) {
            return errorResponse(
              403,
              "CROSS_TENANT_FORBIDDEN",
              "Cross-tenant clinical slot access is forbidden"
            );
          }
          return errorResponse(404, "SLOT_NOT_FOUND", `Clinical slot not found: ${slotId}`);
        }

        const auditVerification = isTruthyFlag(request.query?.verifyAudit)
          ? await deps.service.verifyAuditChain(actor.tenantId, slotId)
          : undefined;

        return {
          status: 200,
          headers: responseHeaders,
          body: {
            data: found,
            ...(auditVerification !== undefined ? { auditVerification } : {}),
          },
        };
      }

      const rawLimit = request.query?.limit;
      let parsedLimit = 50;
      if (typeof rawLimit === "number") {
        parsedLimit = rawLimit;
      } else if (typeof rawLimit === "string") {
        parsedLimit = Number.parseInt(rawLimit, 10);
      }
      const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
      const slots = await deps.service.listClinicalSlots(actor.tenantId, limit);
      const auditVerification = isTruthyFlag(request.query?.verifyAudit)
        ? await deps.service.verifyAuditChain(actor.tenantId)
        : undefined;

      return {
        status: 200,
        headers: responseHeaders,
        body: {
          data: slots,
          ...(auditVerification !== undefined ? { auditVerification } : {}),
        },
      };
    }

    if (request.method === "PATCH") {
      const slotId = request.params?.id;
      if (!slotId || slotId.length === 0) {
        return errorResponse(400, "MISSING_SLOT_ID", "Slot id parameter is required for PATCH");
      }

      const existing = await deps.service.getClinicalSlot(actor.tenantId, slotId);
      if (existing === null) {
        const existsElsewhere = await deps.service.existsForAnyTenant(slotId);
        if (existsElsewhere) {
          return errorResponse(
            403,
            "CROSS_TENANT_FORBIDDEN",
            "Cross-tenant clinical slot mutation is forbidden"
          );
        }
        return errorResponse(404, "SLOT_NOT_FOUND", `Clinical slot not found: ${slotId}`);
      }

      const result = await deps.service.updateClinicalSlot(
        {
          tenantId: actor.tenantId,
          actorId: actor.actorId,
        },
        slotId,
        request.body
      );

      return {
        status: 200,
        headers: responseHeaders,
        body: {
          data: result.slot,
          meta: {
            degradedMode: result.degradedMode,
            fallbackCode: result.fallbackCode,
            latencyMs: result.latencyMs,
            eventType: result.event.eventType,
          },
        },
      };
    }

    if (request.method === "DELETE") {
      const slotId = request.params?.id;
      if (!slotId || slotId.length === 0) {
        return errorResponse(400, "MISSING_SLOT_ID", "Slot id parameter is required for DELETE");
      }

      const existing = await deps.service.getClinicalSlot(actor.tenantId, slotId);
      if (existing === null) {
        const existsElsewhere = await deps.service.existsForAnyTenant(slotId);
        if (existsElsewhere) {
          return errorResponse(
            403,
            "CROSS_TENANT_FORBIDDEN",
            "Cross-tenant clinical slot deletion is forbidden"
          );
        }
        return errorResponse(404, "SLOT_NOT_FOUND", `Clinical slot not found: ${slotId}`);
      }

      await deps.service.deleteClinicalSlot(actor.tenantId, slotId);
      return {
        status: 200,
        headers: responseHeaders,
        body: {
          deleted: true,
          id: slotId,
        },
      };
    }

    return errorResponse(400, "UNSUPPORTED_METHOD", "Unsupported HTTP method");
  } catch (error: unknown) {
    if (error instanceof ZodError) {
      return errorResponse(
        400,
        "SCHEMA_VALIDATION_ERROR",
        "Request payload failed HIPAA slot schema validation",
        error.issues
      );
    }
    if (error instanceof CyclicPolicyGraphError) {
      return errorResponse(400, "CYCLIC_POLICY_GRAPH", error.message, {
        cyclePath: error.cyclePath,
      });
    }
    if (error instanceof UnknownPolicyDependencyError) {
      return errorResponse(400, "UNKNOWN_POLICY_DEPENDENCY", error.message);
    }
    if (error instanceof HipaaComplianceBoundaryError) {
      return errorResponse(403, error.code, error.message);
    }
    if (error instanceof OptimisticLockConflictError) {
      return errorResponse(409, "OPTIMISTIC_LOCK_CONFLICT", error.message, {
        slotId: error.slotId,
        expectedVersion: error.expectedVersion,
        actualVersion: error.actualVersion,
      });
    }
    if (error instanceof HipaaSlotNotFoundError) {
      return errorResponse(404, "SLOT_NOT_FOUND", error.message);
    }
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected error while processing HIPAA clinical slot request"
    );
  }
}

export { HIPAA_CLINICAL_SLOTS_ROUTE, handleHipaaClinicalSlotRequest };
export type {
  HipaaClinicalSlotControllerDeps,
  HipaaClinicalSlotHttpRequest,
  HipaaClinicalSlotHttpResponse,
  HipaaHttpMethod,
};
