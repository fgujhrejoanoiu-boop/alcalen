import { createHmac } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import type { AlcalenBatch1PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  type AlcalenRouteRuntimeConfig,
  createAlcalenFeatureRouteHandlers,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import { HeldBookingRepository } from "../booking-holds/held-repository";
import { reserveHosts } from "../booking-holds/lease";
import { evaluateQuorum, panelConstraints } from "./quorum";

const multiHostCreateSchema = z
  .object({
    panelName: z.string().trim().min(2).max(120),
    bookingUid: z.string().trim().min(1).max(128).optional(),
    constraints: panelConstraints.optional(),
    hostIds: z.array(z.string().trim().min(1).max(64)).min(2).max(50),
    quorumRequired: z.number().int().min(1).max(50),
    lamportClock: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER - 1)
      .default(0),
    idempotencyKey: z.string().min(4).optional(),
    dependencyNodes: z.array(z.string()).optional(),
    dependencyEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  })
  .superRefine((data, ctx) => {
    const uniqueHostIds = new Set(data.hostIds);
    if (data.bookingUid && data.quorumRequired > uniqueHostIds.size) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quorumRequired"],
        message: "A reservation requires enough distinct hosts",
      });
    }
    if (uniqueHostIds.size !== data.hostIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hostIds"],
        message: "hostIds must not contain duplicate entries",
      });
    }
  });

const multiHostUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "DEGRADED_FALLBACK"]).optional(),
  lamportClock: z.never().optional(),
});

type MultiHostCreateInput = z.infer<typeof multiHostCreateSchema>;
type MultiHostUpdateInput = z.infer<typeof multiHostUpdateSchema>;

interface MultiHostRouteHandlerDeps {
  transaction?: PrismaTransaction;
  prisma: Pick<AlcalenBatch1PrismaClient, "alcalenCoreF03State" | "alcalenUsageLedger">;
  resolveAuth: AlcalenRouteRuntimeConfig<MultiHostCreateInput, MultiHostUpdateInput>["resolveAuth"];
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function createMultiHostPrismaRouteHandlers(deps: MultiHostRouteHandlerDeps) {
  const repository = new HeldBookingRepository(
    deps.transaction,
    deps.signingSecret,
    "R18-F03",
    deps.prisma.alcalenCoreF03State,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<MultiHostCreateInput, MultiHostUpdateInput>({
    featureId: "R18-F03",
    eventType: "com.meridian.r18.multi_host_collective_panel_booking.v1",
    routePath: "/api/v2/alcalen/multi-host-collective-panel-booking",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: multiHostCreateSchema,
    updateSchema: multiHostUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) => {
      if (input.dependencyNodes && input.dependencyEdges) {
        return {
          nodes: input.dependencyNodes,
          edges: input.dependencyEdges,
        };
      }
      return null;
    },
    prepareCreate: async (input, actor, payload) => {
      if (!input.bookingUid) return { ...payload, reservation: "preview" };
      const hold = await reserveHosts(
        deps.transaction,
        actor,
        input.bookingUid,
        input.hostIds.map(Number),
        deps.signingSecret,
        (hosts) => {
          const ids = hosts
            .sort(
              (a, b) =>
                Number(b.fixed) - Number(a.fixed) || a.activeLoad - b.activeLoad || a.userId - b.userId
            )
            .map((host) => String(host.userId));
          return evaluateQuorum(ids, input.quorumRequired, input.constraints).selectedHostIds.map(Number);
        }
      );
      return {
        ...payload,
        ...hold,
        selectedHostIds: hold.heldHostIds.map(String),
        reservation: "held",
        quorumSatisfied: true,
      };
    },
    computeDomainPayload: (input, actor, degraded) => {
      const uniqueHostIds = Array.from(new Set(input.hostIds));
      const nextLamportClock = input.lamportClock + 1;
      const result = evaluateQuorum(uniqueHostIds, input.quorumRequired, input.constraints);
      const { quorumSatisfied } = result;
      const snapshotDigest = createHmac("sha256", deps.signingSecret)
        .update(
          JSON.stringify({
            tenantId: actor.tenantId,
            actorId: actor.actorId,
            panelName: input.panelName,
            hostIds: uniqueHostIds,
            quorumRequired: input.quorumRequired,
            quorumSatisfied,
            lamportClock: nextLamportClock,
            degradedFallback: degraded,
          }),
          "utf8"
        )
        .digest("hex");

      return {
        panelName: input.panelName,
        hostIds: uniqueHostIds,
        quorumRequired: input.quorumRequired,
        ...result,
        lamportClock: nextLamportClock,
        actorId: actor.actorId,
        snapshotDigest,
        degradedFallback: degraded,
      };
    },
  });
}

export { createMultiHostPrismaRouteHandlers, multiHostCreateSchema, multiHostUpdateSchema };
export type { MultiHostCreateInput, MultiHostRouteHandlerDeps, MultiHostUpdateInput };
