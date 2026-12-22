import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { HipaaClinicalSlotAdapter } from "./hipaa_safe_clinical_appointment_slots_adapter";
import type { HipaaClinicalSlotRepository } from "./hipaa_safe_clinical_appointment_slots_repository";
import {
  GENESIS_AUDIT_HASH,
  HipaaSlotNotFoundError,
} from "./hipaa_safe_clinical_appointment_slots_repository";
import type {
  HipaaAuditAction,
  HipaaAuditLink,
  HipaaClinicalSlotRequest,
  HipaaClinicalSlotUpdate,
  HipaaPolicyConditionKey,
  HipaaPolicyRule,
  HipaaSlotState,
} from "./hipaa_safe_clinical_appointment_slots_schema";
import {
  HipaaClinicalSlotRequestSchema,
  HipaaClinicalSlotUpdateSchema,
} from "./hipaa_safe_clinical_appointment_slots_schema";

const HIPAA_CLINICAL_SLOT_EVENT_TYPE = "com.meridian.r18.hipaa_safe_clinical_appointment_slots.v1";

class CyclicPolicyGraphError extends Error {
  public readonly cyclePath: readonly string[];

  public constructor(cyclePath: readonly string[]) {
    super(`Cyclic HIPAA policy DAG detected: ${cyclePath.join(" -> ")}`);
    this.name = "CyclicPolicyGraphError";
    this.cyclePath = cyclePath;
  }
}

class UnknownPolicyDependencyError extends Error {
  public readonly ruleId: string;
  public readonly dependencyId: string;

  public constructor(ruleId: string, dependencyId: string) {
    super(`HIPAA policy rule ${ruleId} references unknown dependency ${dependencyId}`);
    this.name = "UnknownPolicyDependencyError";
    this.ruleId = ruleId;
    this.dependencyId = dependencyId;
  }
}

class HipaaComplianceBoundaryError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "HipaaComplianceBoundaryError";
    this.code = code;
  }
}

interface HipaaServiceContext {
  tenantId: string;
  actorId: string;
  idempotencyKey: string;
}

interface HipaaPolicyEvaluationResult {
  allowed: boolean;
  orderedRuleIds: readonly string[];
  policyDigest: string;
  deniedRuleIds: readonly string[];
}

interface HipaaDomainEvent {
  eventType: typeof HIPAA_CLINICAL_SLOT_EVENT_TYPE;
  eventId: string;
  tenantId: string;
  slotId: string;
  action: HipaaAuditAction;
  version: number;
  policyDigest: string;
  auditChecksum: string;
  degradedMode: boolean;
  emittedAt: string;
}

interface HipaaSlotPublicView {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  version: number;
  status: HipaaSlotState["status"];
  providerId: string;
  slotStartIso: string;
  slotEndIso: string;
  phiSealed: true;
  phiEncryptionAlgorithm: "AES-256-GCM";
  prevAuditHash: string;
  auditChecksum: string;
  policyDigest: string;
  degradedMode: boolean;
  createdAt: string;
  updatedAt: string;
}

interface HipaaSlotOperationResult {
  slot: HipaaSlotPublicView;
  idempotentReplay: boolean;
  degradedMode: boolean;
  fallbackCode: string | null;
  latencyMs: number;
  event: HipaaDomainEvent;
}

type HipaaProgressStage =
  | "VALIDATING_SCHEMA"
  | "EVALUATING_POLICY_DAG"
  | "CHECKING_POOL_AND_BAA"
  | "SEALING_PHI_AES256GCM"
  | "PERSISTING_AUDIT_CHAIN"
  | "COMPLETED";

interface HipaaSlotProgressEvent {
  stage: HipaaProgressStage;
  progressPercent: number;
  tenantId: string;
  degradedMode: boolean;
  timestamp: string;
}

interface AuditChainVerificationResult {
  valid: boolean;
  checkedLinks: number;
  brokenAtSequence: number | null;
  reason: string | null;
}

interface HipaaEventPublisher {
  publish(event: HipaaDomainEvent): Promise<void> | void;
}

function sha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

function computeAuditChecksum(input: {
  prevAuditHash: string;
  tenantId: string;
  slotStateId: string;
  sequenceNo: number;
  action: HipaaAuditAction;
  actorId: string;
  policyDigest: string;
  degradedMode: boolean;
}): string {
  const canonical = [
    input.prevAuditHash,
    input.tenantId,
    input.slotStateId,
    String(input.sequenceNo),
    input.action,
    input.actorId,
    input.policyDigest,
    input.degradedMode ? "1" : "0",
  ].join("|");
  return sha256Hex(canonical);
}

function toPublicView(state: HipaaSlotState): HipaaSlotPublicView {
  return {
    id: state.id,
    tenantId: state.tenantId,
    idempotencyKey: state.idempotencyKey,
    version: state.version,
    status: state.status,
    providerId: state.providerId,
    slotStartIso: state.slotStartIso,
    slotEndIso: state.slotEndIso,
    phiSealed: true,
    phiEncryptionAlgorithm: "AES-256-GCM",
    prevAuditHash: state.prevAuditHash,
    auditChecksum: state.auditChecksum,
    policyDigest: state.policyDigest,
    degradedMode: state.degradedMode,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  };
}

function evaluatePolicyDag(
  rules: readonly HipaaPolicyRule[],
  conditions: Readonly<Record<HipaaPolicyConditionKey, boolean>>
): HipaaPolicyEvaluationResult {
  const ruleMap = new Map<string, HipaaPolicyRule>();
  for (const rule of rules) {
    ruleMap.set(rule.ruleId, rule);
  }

  for (const rule of rules) {
    for (const depId of rule.dependsOn) {
      if (!ruleMap.has(depId)) {
        throw new UnknownPolicyDependencyError(rule.ruleId, depId);
      }
    }
  }

  // 3-color DFS for explicit cycle detection + topological ordering
  const visitState = new Map<string, "VISITING" | "VISITED">();
  const stack: string[] = [];
  const orderedRules: HipaaPolicyRule[] = [];

  const dfs = (ruleId: string): void => {
    const state = visitState.get(ruleId);
    if (state === "VISITED") {
      return;
    }
    if (state === "VISITING") {
      const cycleStart = stack.indexOf(ruleId);
      const cyclePath = [...stack.slice(cycleStart), ruleId];
      throw new CyclicPolicyGraphError(cyclePath);
    }

    visitState.set(ruleId, "VISITING");
    stack.push(ruleId);

    const rule = ruleMap.get(ruleId);
    if (rule !== undefined) {
      for (const depId of rule.dependsOn) {
        dfs(depId);
      }
      orderedRules.push(rule);
    }

    stack.pop();
    visitState.set(ruleId, "VISITED");
  };

  for (const rule of rules) {
    if (!visitState.has(rule.ruleId)) {
      dfs(rule.ruleId);
    }
  }

  const deniedRuleIds: string[] = [];
  const digestParts: string[] = [];

  for (const rule of orderedRules) {
    const actualValue = conditions[rule.conditionKey];
    const conditionMet = actualValue === rule.requiredValue;
    if (rule.effect === "DENY" && conditionMet) {
      deniedRuleIds.push(rule.ruleId);
    } else if ((rule.effect === "ALLOW" || rule.effect === "REQUIRE_ENCRYPTION") && !conditionMet) {
      deniedRuleIds.push(rule.ruleId);
    }
    digestParts.push(
      `${rule.ruleId}:${rule.conditionKey}:${String(rule.requiredValue)}:${String(actualValue)}:${rule.effect}`
    );
  }

  return {
    allowed: deniedRuleIds.length === 0,
    orderedRuleIds: orderedRules.map((r) => r.ruleId),
    policyDigest: sha256Hex(digestParts.join(";")),
    deniedRuleIds,
  };
}

class HipaaClinicalSlotService {
  private readonly repository: HipaaClinicalSlotRepository;
  private readonly adapter: HipaaClinicalSlotAdapter;
  private readonly eventPublisher: HipaaEventPublisher | null;

  public constructor(options: {
    repository: HipaaClinicalSlotRepository;
    adapter?: HipaaClinicalSlotAdapter;
    eventPublisher?: HipaaEventPublisher;
  }) {
    this.repository = options.repository;
    this.adapter = options.adapter ?? new HipaaClinicalSlotAdapter();
    this.eventPublisher = options.eventPublisher ?? null;
  }

  public getAdapter(): HipaaClinicalSlotAdapter {
    return this.adapter;
  }

  public async createClinicalSlot(
    context: HipaaServiceContext,
    rawRequest: unknown
  ): Promise<HipaaSlotOperationResult> {
    const gen = this.streamCreateClinicalSlot(context, rawRequest);
    let step = await gen.next();
    while (!step.done) {
      step = await gen.next();
    }
    return step.value;
  }

  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: transactional multi-stage handler kept cohesive for linear auditability
  public async *streamCreateClinicalSlot(
    context: HipaaServiceContext,
    rawRequest: unknown
  ): AsyncGenerator<HipaaSlotProgressEvent, HipaaSlotOperationResult, void> {
    const startMs = performance.now();

    yield {
      stage: "VALIDATING_SCHEMA",
      progressPercent: 15,
      tenantId: context.tenantId,
      degradedMode: this.adapter.isTenantDegraded(context.tenantId),
      timestamp: new Date().toISOString(),
    };

    const request: HipaaClinicalSlotRequest = HipaaClinicalSlotRequestSchema.parse(rawRequest);

    const existing = await this.repository.findByIdempotencyKey(context.tenantId, context.idempotencyKey);
    if (existing !== null) {
      const replayEvent = this.buildEvent(existing, "CREATE");
      yield {
        stage: "COMPLETED",
        progressPercent: 100,
        tenantId: context.tenantId,
        degradedMode: existing.degradedMode,
        timestamp: new Date().toISOString(),
      };
      return {
        slot: toPublicView(existing),
        idempotentReplay: true,
        degradedMode: existing.degradedMode,
        fallbackCode: existing.degradedMode ? "SES-2_DETERMINISTIC_FALLBACK" : null,
        latencyMs: Math.max(0, performance.now() - startMs),
        event: replayEvent,
      };
    }

    yield {
      stage: "EVALUATING_POLICY_DAG",
      progressPercent: 35,
      tenantId: context.tenantId,
      degradedMode: this.adapter.isTenantDegraded(context.tenantId),
      timestamp: new Date().toISOString(),
    };

    const policyEval = evaluatePolicyDag(request.policyRules, {
      baa_signed: request.baaSigned,
      patient_consent: request.patientConsentRecorded,
      minimum_necessary: request.minimumNecessaryVerified,
      tls_in_transit: request.tlsInTransitVerified,
      phi_encrypted: true,
      provider_licensed: request.providerLicensed,
    });

    if (!request.baaSigned || !request.patientConsentRecorded) {
      throw new HipaaComplianceBoundaryError(
        "BAA_OR_CONSENT_REQUIRED",
        "Fail-closed HIPAA boundary: signed BAA and patient consent are mandatory"
      );
    }

    if (!policyEval.allowed) {
      throw new HipaaComplianceBoundaryError(
        "HIPAA_POLICY_DENIED",
        `HIPAA policy DAG denied slot creation: ${policyEval.deniedRuleIds.join(", ")}`
      );
    }

    yield {
      stage: "CHECKING_POOL_AND_BAA",
      progressPercent: 55,
      tenantId: context.tenantId,
      degradedMode: this.adapter.isTenantDegraded(context.tenantId),
      timestamp: new Date().toISOString(),
    };

    const poolResult = await this.adapter.evaluatePoolAndBaa(context.tenantId, {
      providerId: request.providerId,
      slotStartIso: request.slotStartIso,
      slotEndIso: request.slotEndIso,
      baaSigned: request.baaSigned,
      patientConsentRecorded: request.patientConsentRecorded,
    });

    if (!poolResult.allowed) {
      throw new HipaaComplianceBoundaryError(
        poolResult.reason,
        `Fail-closed clinical slot pool denial: ${poolResult.reason}`
      );
    }

    yield {
      stage: "SEALING_PHI_AES256GCM",
      progressPercent: 75,
      tenantId: context.tenantId,
      degradedMode: poolResult.degradedMode,
      timestamp: new Date().toISOString(),
    };

    const sealedPhi = this.adapter.sealPhi(context.tenantId, request.phiMetadata);

    yield {
      stage: "PERSISTING_AUDIT_CHAIN",
      progressPercent: 90,
      tenantId: context.tenantId,
      degradedMode: poolResult.degradedMode,
      timestamp: new Date().toISOString(),
    };

    const nowIso = new Date().toISOString();
    const slotId = request.slotId ?? `hipaa_slot_${randomUUID()}`;
    const prevAuditHash = await this.repository.getLatestAuditHash(context.tenantId);
    const sequenceNo = await this.repository.getNextAuditSequence(context.tenantId);
    const action: HipaaAuditAction = poolResult.degradedMode ? "DEGRADED_FALLBACK" : "CREATE";
    const auditChecksum = computeAuditChecksum({
      prevAuditHash,
      tenantId: context.tenantId,
      slotStateId: slotId,
      sequenceNo,
      action,
      actorId: context.actorId,
      policyDigest: policyEval.policyDigest,
      degradedMode: poolResult.degradedMode,
    });

    const state: HipaaSlotState = {
      id: slotId,
      tenantId: context.tenantId,
      idempotencyKey: context.idempotencyKey,
      version: 1,
      status: poolResult.degradedMode ? "DEGRADED_FALLBACK" : "ACTIVE",
      providerId: request.providerId,
      slotStartIso: request.slotStartIso,
      slotEndIso: request.slotEndIso,
      encryptedPhiBlob: sealedPhi.encryptedPhiBlob,
      phiIv: sealedPhi.phiIv,
      phiAuthTag: sealedPhi.phiAuthTag,
      prevAuditHash,
      auditChecksum,
      policyDigest: policyEval.policyDigest,
      degradedMode: poolResult.degradedMode,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const latencyMs = Math.max(0, performance.now() - startMs);
    const auditLink: HipaaAuditLink = {
      id: `audit_${randomUUID()}`,
      tenantId: context.tenantId,
      slotStateId: slotId,
      sequenceNo,
      action,
      actorId: context.actorId,
      prevAuditHash,
      auditChecksum,
      policyDigest: policyEval.policyDigest,
      degradedMode: poolResult.degradedMode,
      latencyMs,
      createdAt: nowIso,
    };

    const saved = await this.repository.createWithAudit(state, auditLink);
    const event = this.buildEvent(saved, action);
    if (this.eventPublisher !== null) {
      await this.eventPublisher.publish(event);
    }

    yield {
      stage: "COMPLETED",
      progressPercent: 100,
      tenantId: context.tenantId,
      degradedMode: saved.degradedMode,
      timestamp: new Date().toISOString(),
    };

    return {
      slot: toPublicView(saved),
      idempotentReplay: false,
      degradedMode: saved.degradedMode,
      fallbackCode: poolResult.fallbackCode,
      latencyMs,
      event,
    };
  }

  public async getClinicalSlot(tenantId: string, slotId: string): Promise<HipaaSlotPublicView | null> {
    const found = await this.repository.findById(tenantId, slotId);
    return found !== null ? toPublicView(found) : null;
  }

  public async listClinicalSlots(tenantId: string, limit = 50): Promise<readonly HipaaSlotPublicView[]> {
    const rows = await this.repository.listByTenant(tenantId, limit);
    return rows.map(toPublicView);
  }

  public async updateClinicalSlot(
    context: Omit<HipaaServiceContext, "idempotencyKey">,
    slotId: string,
    rawUpdate: unknown
  ): Promise<HipaaSlotOperationResult> {
    const startMs = performance.now();
    const update: HipaaClinicalSlotUpdate = HipaaClinicalSlotUpdateSchema.parse(rawUpdate);

    if (update.baaSigned === false || update.patientConsentRecorded === false) {
      throw new HipaaComplianceBoundaryError(
        "BAA_OR_CONSENT_REVOKED",
        "Fail-closed HIPAA boundary: cannot update slot with revoked BAA or consent"
      );
    }

    let nextPolicyDigest: string | null = null;
    if (update.policyRules !== undefined) {
      const policyEval = evaluatePolicyDag(update.policyRules, {
        baa_signed: update.baaSigned ?? true,
        patient_consent: update.patientConsentRecorded ?? true,
        minimum_necessary: update.minimumNecessaryVerified ?? true,
        tls_in_transit: update.tlsInTransitVerified ?? true,
        phi_encrypted: true,
        provider_licensed: update.providerLicensed ?? true,
      });
      if (!policyEval.allowed) {
        throw new HipaaComplianceBoundaryError(
          "HIPAA_POLICY_DENIED",
          `HIPAA policy DAG denied slot update: ${policyEval.deniedRuleIds.join(", ")}`
        );
      }
      nextPolicyDigest = policyEval.policyDigest;
    }

    const prevAuditHash = await this.repository.getLatestAuditHash(context.tenantId);
    const sequenceNo = await this.repository.getNextAuditSequence(context.tenantId);
    const degradedMode = this.adapter.isTenantDegraded(context.tenantId);

    const updated = await this.repository.updateWithOptimisticLock(
      context.tenantId,
      slotId,
      update.expectedVersion,
      (current) => {
        const nowIso = new Date().toISOString();
        const sealedPhi =
          update.phiMetadata !== undefined
            ? this.adapter.sealPhi(context.tenantId, update.phiMetadata)
            : {
                encryptedPhiBlob: current.encryptedPhiBlob,
                phiIv: current.phiIv,
                phiAuthTag: current.phiAuthTag,
              };

        const policyDigest = nextPolicyDigest ?? current.policyDigest;
        const auditChecksum = computeAuditChecksum({
          prevAuditHash,
          tenantId: context.tenantId,
          slotStateId: current.id,
          sequenceNo,
          action: "UPDATE",
          actorId: context.actorId,
          policyDigest,
          degradedMode,
        });

        const nextState: HipaaSlotState = {
          ...current,
          version: current.version + 1,
          status: update.status ?? current.status,
          slotStartIso: update.slotStartIso ?? current.slotStartIso,
          slotEndIso: update.slotEndIso ?? current.slotEndIso,
          encryptedPhiBlob: sealedPhi.encryptedPhiBlob,
          phiIv: sealedPhi.phiIv,
          phiAuthTag: sealedPhi.phiAuthTag,
          prevAuditHash,
          auditChecksum,
          policyDigest,
          degradedMode,
          updatedAt: nowIso,
        };

        const auditLink: HipaaAuditLink = {
          id: `audit_${randomUUID()}`,
          tenantId: context.tenantId,
          slotStateId: current.id,
          sequenceNo,
          action: "UPDATE",
          actorId: context.actorId,
          prevAuditHash,
          auditChecksum,
          policyDigest,
          degradedMode,
          latencyMs: Math.max(0, performance.now() - startMs),
          createdAt: nowIso,
        };

        return { nextState, auditLink };
      }
    );

    const event = this.buildEvent(updated, "UPDATE");
    if (this.eventPublisher !== null) {
      await this.eventPublisher.publish(event);
    }

    return {
      slot: toPublicView(updated),
      idempotentReplay: false,
      degradedMode: updated.degradedMode,
      fallbackCode: updated.degradedMode ? "SES-2_DETERMINISTIC_FALLBACK" : null,
      latencyMs: Math.max(0, performance.now() - startMs),
      event,
    };
  }

  public async deleteClinicalSlot(tenantId: string, slotId: string): Promise<boolean> {
    const deleted = await this.repository.deleteCascade(tenantId, slotId);
    if (!deleted) {
      throw new HipaaSlotNotFoundError(slotId);
    }
    return true;
  }

  public async existsForAnyTenant(slotId: string): Promise<boolean> {
    return this.repository.existsForAnyTenant(slotId);
  }

  public async verifyAuditChain(
    tenantId: string,
    slotStateId?: string
  ): Promise<AuditChainVerificationResult> {
    const chain = await this.repository.getAuditChain(tenantId, slotStateId);
    if (chain.length === 0) {
      return {
        valid: true,
        checkedLinks: 0,
        brokenAtSequence: null,
        reason: null,
      };
    }

    let expectedPrevHash = slotStateId === undefined ? GENESIS_AUDIT_HASH : chain[0].prevAuditHash;

    for (let i = 0; i < chain.length; i += 1) {
      const link = chain[i];
      if (i === 0 && slotStateId === undefined) {
        if (link.prevAuditHash !== GENESIS_AUDIT_HASH) {
          return {
            valid: false,
            checkedLinks: i + 1,
            brokenAtSequence: link.sequenceNo,
            reason: "Genesis link prevAuditHash mismatch",
          };
        }
      } else if (i > 0 && link.prevAuditHash !== expectedPrevHash) {
        return {
          valid: false,
          checkedLinks: i + 1,
          brokenAtSequence: link.sequenceNo,
          reason: "Broken hash chain continuity between consecutive audit links",
        };
      }

      const recomputed = computeAuditChecksum({
        prevAuditHash: link.prevAuditHash,
        tenantId: link.tenantId,
        slotStateId: link.slotStateId,
        sequenceNo: link.sequenceNo,
        action: link.action,
        actorId: link.actorId,
        policyDigest: link.policyDigest,
        degradedMode: link.degradedMode,
      });

      if (recomputed !== link.auditChecksum) {
        return {
          valid: false,
          checkedLinks: i + 1,
          brokenAtSequence: link.sequenceNo,
          reason: "Audit link checksum tampered or corrupted",
        };
      }

      expectedPrevHash = link.auditChecksum;
    }

    return {
      valid: true,
      checkedLinks: chain.length,
      brokenAtSequence: null,
      reason: null,
    };
  }

  private buildEvent(state: HipaaSlotState, action: HipaaAuditAction): HipaaDomainEvent {
    return {
      eventType: HIPAA_CLINICAL_SLOT_EVENT_TYPE,
      eventId: `evt_${randomUUID()}`,
      tenantId: state.tenantId,
      slotId: state.id,
      action,
      version: state.version,
      policyDigest: state.policyDigest,
      auditChecksum: state.auditChecksum,
      degradedMode: state.degradedMode,
      emittedAt: new Date().toISOString(),
    };
  }
}

export {
  CyclicPolicyGraphError,
  HIPAA_CLINICAL_SLOT_EVENT_TYPE,
  HipaaClinicalSlotService,
  HipaaComplianceBoundaryError,
  UnknownPolicyDependencyError,
  computeAuditChecksum,
  evaluatePolicyDag,
  toPublicView,
};
export type {
  AuditChainVerificationResult,
  HipaaDomainEvent,
  HipaaEventPublisher,
  HipaaPolicyEvaluationResult,
  HipaaProgressStage,
  HipaaServiceContext,
  HipaaSlotOperationResult,
  HipaaSlotProgressEvent,
  HipaaSlotPublicView,
};
