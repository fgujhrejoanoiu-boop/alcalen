import { OptimisticLockConflictError } from "../../../../../../core/payment-gated/payment_gated_consultations_no_show_repository";
import type { PaymentGatedConsultationsNoShowService } from "../../../../../../core/payment-gated/payment_gated_consultations_no_show_service";
import {
  InvalidStateTransitionError,
  ResourceNotFoundError,
  ValidationError,
  WebhookSignatureError,
} from "../../../../../../core/payment-gated/payment_gated_consultations_no_show_service";
import type { AlcalenAuthConfig, AlcalenRole } from "./alcalen-auth";
import { enforceAlcalenAuth } from "./alcalen-auth";

const ROUTE_BASE = "/api/v2/alcalen/payment-gated-consultations-no-show";
const WEBHOOK_ROUTE = `${ROUTE_BASE}/webhook`;

const NO_STORE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Cache-Control": "no-store",
  Pragma: "no-cache",
});

type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

interface PaymentGatedHttpRequest {
  readonly method: HttpMethod;
  readonly path?: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly query?: {
    readonly id?: string;
    readonly tenantId?: string;
    readonly limit?: string;
  };
  readonly body?: unknown;
  readonly rawBody?: string;
}

interface PaymentGatedHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

interface PaymentGatedControllerDeps {
  readonly service: PaymentGatedConsultationsNoShowService;
  readonly authConfig: AlcalenAuthConfig;
  readonly webhookSecret: string;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) {
        return value[0]?.trim();
      }
      return typeof value === "string" ? value.trim() : undefined;
    }
  }
  return undefined;
}

function requiredRolesForMethod(method: HttpMethod): readonly AlcalenRole[] {
  switch (method) {
    case "GET":
      return ["admin", "operator", "member", "auditor", "service"];
    case "POST":
    case "PATCH":
      return ["admin", "operator", "service"];
    case "DELETE":
      return ["admin", "operator"];
  }
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): PaymentGatedHttpResponse {
  return {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...(extraHeaders ?? {}),
    },
    body,
  };
}

function mapDomainError(err: unknown): PaymentGatedHttpResponse {
  if (err instanceof ValidationError) {
    return jsonResponse(400, {
      error: {
        code: "INVALID_SCHEMA",
        message: err.message,
        issues: err.issues,
      },
    });
  }
  if (err instanceof WebhookSignatureError) {
    return jsonResponse(401, {
      error: {
        code: "INVALID_WEBHOOK_SIGNATURE",
        message: err.message,
      },
    });
  }
  if (err instanceof OptimisticLockConflictError) {
    return jsonResponse(409, {
      error: {
        code: "OPTIMISTIC_LOCK_CONFLICT",
        message: err.message,
        stateId: err.stateId,
        expectedVersion: err.expectedVersion,
        actualVersion: err.actualVersion,
      },
    });
  }
  if (err instanceof InvalidStateTransitionError) {
    return jsonResponse(409, {
      error: {
        code: "INVALID_STATE_TRANSITION",
        message: err.message,
        currentStatus: err.currentStatus,
        attemptedAction: err.attemptedAction,
      },
    });
  }
  if (err instanceof ResourceNotFoundError) {
    return jsonResponse(404, {
      error: {
        code: "NOT_FOUND",
        message: err.message,
      },
    });
  }
  return jsonResponse(500, {
    error: {
      code: "INTERNAL_ERROR",
      message: "Unexpected internal error",
    },
  });
}

async function handlePaymentGatedRequest(
  req: PaymentGatedHttpRequest,
  deps: PaymentGatedControllerDeps
): Promise<PaymentGatedHttpResponse> {
  const auth = enforceAlcalenAuth(
    {
      headers: req.headers,
      requestedTenantId: req.query?.tenantId,
      requiredRoles: requiredRolesForMethod(req.method),
    },
    deps.authConfig
  );

  if (!auth.ok) {
    return {
      status: auth.status,
      headers: { ...NO_STORE_HEADERS, ...auth.headers },
      body: auth.body,
    };
  }

  const tenantId = auth.actor.tenantId;
  const routePath = req.path ?? ROUTE_BASE;

  try {
    if (req.method === "POST" && routePath === WEBHOOK_ROUTE) {
      const signature = getHeaderCaseInsensitive(req.headers, "x-alcalen-webhook-signature") ?? "";
      let rawBody: string;
      if (typeof req.rawBody === "string") {
        rawBody = req.rawBody;
      } else if (typeof req.body === "string") {
        rawBody = req.body;
      } else {
        rawBody = JSON.stringify(req.body ?? {});
      }
      const webhookResult = await deps.service.processSignedWebhook(
        tenantId,
        rawBody,
        signature,
        deps.webhookSecret
      );
      return jsonResponse(200, {
        data: webhookResult.state,
        ledgerEntry: webhookResult.ledgerEntry,
        idempotentReplay: webhookResult.idempotentReplay,
        event: webhookResult.event,
      });
    }

    if (req.method === "POST") {
      const headerIdempotencyKey = getHeaderCaseInsensitive(req.headers, "idempotency-key");
      let payload: unknown = req.body;

      if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
        const record = payload as Record<string, unknown>;
        if (headerIdempotencyKey) {
          if (typeof record.idempotencyKey === "string" && record.idempotencyKey !== headerIdempotencyKey) {
            return jsonResponse(400, {
              error: {
                code: "IDEMPOTENCY_KEY_MISMATCH",
                message: "Idempotency-Key header does not match body idempotencyKey",
              },
            });
          }
          payload = { ...record, idempotencyKey: headerIdempotencyKey };
        }
      }

      const result = await deps.service.evaluateAndGateConsultation(tenantId, payload);
      return jsonResponse(result.idempotentReplay ? 200 : 201, {
        data: result.state,
        ledgerEntry: result.ledgerEntry,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
        progress: result.progress,
      });
    }

    if (req.method === "GET") {
      const id = req.query?.id;
      if (id) {
        const record = await deps.service.getConsultationState(tenantId, id);
        if (!record) {
          return jsonResponse(404, {
            error: {
              code: "NOT_FOUND",
              message: `Consultation payment-gate state not found: ${id}`,
            },
          });
        }
        return jsonResponse(200, {
          data: record.state,
          ledger: record.ledger,
        });
      }

      const parsedLimit = req.query?.limit ? Number.parseInt(req.query.limit, 10) : 50;
      const safeLimit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
      const items = await deps.service.listConsultationStates(tenantId, safeLimit);
      return jsonResponse(200, { data: items });
    }

    if (req.method === "PATCH") {
      const id = req.query?.id;
      if (!id) {
        return jsonResponse(400, {
          error: {
            code: "MISSING_ID",
            message: "Query parameter id is required for PATCH",
          },
        });
      }
      const updated = await deps.service.transitionConsultationState(tenantId, id, req.body);
      return jsonResponse(200, {
        data: updated.state,
        ledgerEntry: updated.ledgerEntry,
        event: updated.event,
      });
    }

    if (req.method === "DELETE") {
      const id = req.query?.id;
      if (!id) {
        return jsonResponse(400, {
          error: {
            code: "MISSING_ID",
            message: "Query parameter id is required for DELETE",
          },
        });
      }
      const deleted = await deps.service.deleteConsultationState(tenantId, id);
      if (!deleted) {
        return jsonResponse(404, {
          error: {
            code: "NOT_FOUND",
            message: `Consultation payment-gate state not found: ${id}`,
          },
        });
      }
      return jsonResponse(200, {
        deleted: true,
        id,
      });
    }

    return jsonResponse(405, {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: `Unsupported method: ${String(req.method)}`,
      },
    });
  } catch (err) {
    return mapDomainError(err);
  }
}

export { ROUTE_BASE, WEBHOOK_ROUTE, handlePaymentGatedRequest };
export type { HttpMethod, PaymentGatedControllerDeps, PaymentGatedHttpRequest, PaymentGatedHttpResponse };
