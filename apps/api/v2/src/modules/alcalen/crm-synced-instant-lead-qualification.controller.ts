import { ZodError } from "zod";
import { CrmOptimisticLockConflictError } from "../../../../../../core/crm-synced/crm_synced_instant_lead_qualification_repository";
import type { CrmLeadQualificationService } from "../../../../../../core/crm-synced/crm_synced_instant_lead_qualification_service";
import { type AlcalenAuthConfig, type AlcalenRole, enforceAlcalenAuth } from "./alcalen-auth";

interface CrmLeadHttpRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  headers: Record<string, string | string[] | undefined>;
  requestedTenantId?: string;
  id?: string;
  body?: unknown;
}

interface CrmLeadHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

const CRM_LEAD_ROUTE_PATH = "/api/v2/alcalen/crm-synced-instant-lead-qualification";
const WRITE_ROLES: readonly AlcalenRole[] = ["admin", "operator", "service"];
const READ_ROLES: readonly AlcalenRole[] = ["admin", "operator", "member", "auditor", "service"];

async function handleCrmLeadQualificationRequest(
  req: CrmLeadHttpRequest,
  service: CrmLeadQualificationService,
  authConfig: AlcalenAuthConfig
): Promise<CrmLeadHttpResponse> {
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
      const result = await service.qualifyLead(tenantId, req.body);
      return {
        status: result.deduplicated ? 200 : 201,
        headers: auth.headers,
        body: { data: result.state, deduplicated: result.deduplicated, frames: result.frames },
      };
    }

    if (req.method === "GET") {
      if (req.id) {
        const record = await service.getState(tenantId, req.id);
        if (!record) {
          return {
            status: 404,
            headers: auth.headers,
            body: { error: { code: "NOT_FOUND", message: "Lead qualification record not found" } },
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
      const updated = await service.updateState(tenantId, req.id, req.body);
      if (!updated) {
        return {
          status: 404,
          headers: auth.headers,
          body: { error: { code: "NOT_FOUND", message: "Lead qualification record not found" } },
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
        body: { error: { code: "NOT_FOUND", message: "Lead qualification record not found" } },
      };
    }
    return { status: 200, headers: auth.headers, body: { deleted: true } };
  } catch (err) {
    if (err instanceof CrmOptimisticLockConflictError) {
      return {
        status: 409,
        headers: auth.headers,
        body: { error: { code: "OPTIMISTIC_LOCK_CONFLICT", message: err.message } },
      };
    }
    if (err instanceof ZodError) {
      return {
        status: 400,
        headers: auth.headers,
        body: { error: { code: "VALIDATION_ERROR", message: err.message } },
      };
    }
    throw err;
  }
}

export { CRM_LEAD_ROUTE_PATH, handleCrmLeadQualificationRequest };
export type { CrmLeadHttpRequest, CrmLeadHttpResponse };
