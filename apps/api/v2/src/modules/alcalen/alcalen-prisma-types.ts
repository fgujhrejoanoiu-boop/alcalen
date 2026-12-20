/**
 * Typed Prisma delegate interfaces matching packages/prisma/schema.prisma
 * for Alcalen Batches 1–10 (R18-F01..R18-F50) and the immutable usage ledger.
 */
interface AlcalenStateRow {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  status: string;
  version: number;
  payloadJson: string;
  auditChecksum: string;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface AlcalenStateModelDelegate {
  create(args: {
    data: {
      id: string;
      tenantId: string;
      idempotencyKey: string;
      status: string;
      version: number;
      payloadJson: string;
      auditChecksum: string;
    };
  }): Promise<AlcalenStateRow>;
  upsert(args: {
    where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    create: {
      id: string;
      tenantId: string;
      idempotencyKey: string;
      status: string;
      version: number;
      payloadJson: string;
      auditChecksum: string;
    };
    update: {
      status?: string;
      version?: number;
      payloadJson?: string;
      auditChecksum?: string;
      deletedAt?: Date | null;
    };
  }): Promise<AlcalenStateRow>;
  findFirst(args: {
    where: {
      id?: string;
      tenantId: string;
      idempotencyKey?: string;
      deletedAt?: null;
    };
  }): Promise<AlcalenStateRow | null>;
  findUnique(args: {
    where: { id: string } | { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
  }): Promise<AlcalenStateRow | null>;
  findMany(args: {
    where: {
      tenantId: string;
      status?: string;
      deletedAt?: null;
    };
    orderBy?: { updatedAt: "desc" | "asc" };
    take?: number;
  }): Promise<AlcalenStateRow[]>;
  updateMany(args: {
    where: {
      id: string;
      tenantId: string;
      version?: number;
      deletedAt?: null;
    };
    data: {
      status?: string;
      version?: number;
      payloadJson?: string;
      auditChecksum?: string;
      deletedAt?: Date | null;
    };
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: {
      id?: string;
      tenantId: string;
    };
  }): Promise<{ count: number }>;
}

interface AlcalenUsageLedgerRow {
  id: string;
  tenantId: string;
  featureId: string;
  operation: string;
  unitsConsumed: number;
  latencyMs: number;
  checksum: string;
  createdAt: Date;
}

interface AlcalenUsageLedgerDelegate {
  create(args: {
    data: {
      id: string;
      tenantId: string;
      featureId: string;
      operation: string;
      unitsConsumed: number;
      latencyMs: number;
      checksum: string;
    };
  }): Promise<AlcalenUsageLedgerRow>;
  findMany(args: {
    where: { tenantId: string; featureId?: string };
    orderBy?: { createdAt: "desc" | "asc" };
    take?: number;
  }): Promise<AlcalenUsageLedgerRow[]>;
}

interface AlcalenBatch1PrismaClient {
  alcalenCoreF01State: AlcalenStateModelDelegate;
  alcalenCoreF02State: AlcalenStateModelDelegate;
  alcalenCoreF03State: AlcalenStateModelDelegate;
  alcalenCoreF04State: AlcalenStateModelDelegate;
  alcalenCoreF05State: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch2PrismaClient {
  alcalenCoreF06State: AlcalenStateModelDelegate;
  alcalenCoreF07State: AlcalenStateModelDelegate;
  alcalenCoreF08State: AlcalenStateModelDelegate;
  alcalenAuthF09State: AlcalenStateModelDelegate;
  alcalenAiF10State: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch3PrismaClient {
  alcalenTelemetrySloWindowF11: AlcalenStateModelDelegate;
  alcalenMcpToolInvocationF12: AlcalenStateModelDelegate;
  alcalenCloudeventsOutboxF13: AlcalenStateModelDelegate;
  alcalenSearchSyncCheckpointF14: AlcalenStateModelDelegate;
  alcalenCiQualitySnapshotF15: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch4PrismaClient {
  alcalenApiKeyGrantF16: AlcalenStateModelDelegate;
  alcalenStoragePartitionCatalogF17: AlcalenStateModelDelegate;
  alcalenSecurityAuditLedgerF18: AlcalenStateModelDelegate;
  alcalenOnboardingProgressF19: AlcalenStateModelDelegate;
  alcalenBillingEntitlementF20: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch5PrismaClient {
  alcalenPerfBenchmarkRunF21: AlcalenStateModelDelegate;
  alcalenCollabCrdtSnapshotF22: AlcalenStateModelDelegate;
  alcalenReportScheduleF23: AlcalenStateModelDelegate;
  alcalenDocumentExportJobF24: AlcalenStateModelDelegate;
  alcalenExperimentAssignmentF25: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch6PrismaClient {
  alcalenCommsDeliveryLogF26: AlcalenStateModelDelegate;
  alcalenEnterpriseScimSyncF27: AlcalenStateModelDelegate;
  alcalenGraphSyncEntityF28: AlcalenStateModelDelegate;
  alcalenAudioMediaSessionF29: AlcalenStateModelDelegate;
  alcalenOcrExtractionJobF30: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch7PrismaClient {
  alcalenDeploymentReleaseMetaF31: AlcalenStateModelDelegate;
  alcalenInstalledExtensionF32: AlcalenStateModelDelegate;
  alcalenI18nOverrideBundleF33: AlcalenStateModelDelegate;
  alcalenMobileSyncCursorF34: AlcalenStateModelDelegate;
  alcalenAutonomousAgentRunF35: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch8PrismaClient {
  alcalenRegionalShardDirectoryF36: AlcalenStateModelDelegate;
  alcalenEcosystemFederationLinkF37: AlcalenStateModelDelegate;
  alcalenWebWorkspaceSessionF38: AlcalenStateModelDelegate;
  alcalenDesktopSyncStateF39: AlcalenStateModelDelegate;
  alcalenPlatformIntegrationBindingF40: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch9PrismaClient {
  alcalenInstantFormConciergeF41: AlcalenStateModelDelegate;
  alcalenTerritoryRouteRuleF42: AlcalenStateModelDelegate;
  alcalenWeightedRoundRobinQueueF43: AlcalenStateModelDelegate;
  alcalenInterviewLoopPlanF44: AlcalenStateModelDelegate;
  alcalenSchedulingAtomConfigF45: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch10PrismaClient {
  alcalenCalendarSyncConnectionF46: AlcalenStateModelDelegate;
  alcalenResourceBookingGraphF47: AlcalenStateModelDelegate;
  alcalenNoShowCardHoldF48: AlcalenStateModelDelegate;
  alcalenInvoiceNinjaHandoffF49: AlcalenStateModelDelegate;
  alcalenLiveKitVideoRoomF50: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch11PrismaClient {
  alcalenEmailEdgeNegotiatorF51: AlcalenStateModelDelegate;
  alcalenAttributionUtmCaptureF52: AlcalenStateModelDelegate;
  alcalenDynamicCalendarOverlayF53: AlcalenStateModelDelegate;
  alcalenSmartWaitlistBackfillF54: AlcalenStateModelDelegate;
  alcalenHipaaZeroPiiMaskF55: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch12PrismaClient {
  alcalenPreBookingNdaGateF56: AlcalenStateModelDelegate;
  alcalenRecurringPackageCreditF57: AlcalenStateModelDelegate;
  alcalenFocusTimeClusteringF58: AlcalenStateModelDelegate;
  alcalenLiveInstantCallQueueF59: AlcalenStateModelDelegate;
  alcalenExecDelegateProxyF60: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch13PrismaClient {
  alcalenTravelTimezoneOverrideF61: AlcalenStateModelDelegate;
  alcalenRebacSubteamHierarchyF62: AlcalenStateModelDelegate;
  alcalenSpamBotBookingShieldF63: AlcalenStateModelDelegate;
  alcalenPreMeetingAiDossierF64: AlcalenStateModelDelegate;
  alcalenSmsWhatsappReminderF65: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch14PrismaClient {
  alcalenCollectivePollConsensusF66: AlcalenStateModelDelegate;
  alcalenWorkflowTriggerBridgeF67: AlcalenStateModelDelegate;
  alcalenConversionNoShowBiF68: AlcalenStateModelDelegate;
  alcalenAgenticSchedulingMcpF69: AlcalenStateModelDelegate;
  alcalenCustomDomainMailerF70: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch15PrismaClient {
  alcalenRegionalDataResidencyF71: AlcalenStateModelDelegate;
  alcalenDynamicSeatingClassF72: AlcalenStateModelDelegate;
  alcalenOooAutoReassignHandoffF73: AlcalenStateModelDelegate;
  alcalenActiveUserFairBillingF74: AlcalenStateModelDelegate;
  alcalenAirGappedEnterpriseKitF75: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

interface AlcalenBatch16PrismaClient {
  alcalenMobilePwaHostF76: AlcalenStateModelDelegate;
  alcalenOutcomeCaptureF77: AlcalenStateModelDelegate;
  alcalenMigratorF78: AlcalenStateModelDelegate;
  alcalenAiModelResearchF79: AlcalenStateModelDelegate;
  alcalenAutonomousNlF80: AlcalenStateModelDelegate;
  alcalenUsageLedger: AlcalenUsageLedgerDelegate;
}

export type {
  AlcalenBatch1PrismaClient,
  AlcalenBatch2PrismaClient,
  AlcalenBatch3PrismaClient,
  AlcalenBatch4PrismaClient,
  AlcalenBatch5PrismaClient,
  AlcalenBatch6PrismaClient,
  AlcalenBatch7PrismaClient,
  AlcalenBatch8PrismaClient,
  AlcalenBatch9PrismaClient,
  AlcalenBatch10PrismaClient,
  AlcalenBatch11PrismaClient,
  AlcalenBatch12PrismaClient,
  AlcalenBatch13PrismaClient,
  AlcalenBatch14PrismaClient,
  AlcalenBatch15PrismaClient,
  AlcalenBatch16PrismaClient,
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
};
