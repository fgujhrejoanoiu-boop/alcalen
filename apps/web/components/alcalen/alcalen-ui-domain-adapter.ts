interface UiCrudCreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface UiCrudUpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface AlcalenFeatureUiAdapter {
  readonly allowedUpdateStatuses: readonly string[];
  readonly buildDefaults: (input: UiCrudCreateInput) => Record<string, unknown>;
}

const FEATURE_ADAPTERS: Record<string, AlcalenFeatureUiAdapter> = {
  f01: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      poolName: "primary-round-robin",
      hosts: [{ hostId: "host-01", weight: 1, slaResponseMs: 50 }],
      pipelineNodes: ["intake", "assign"],
      pipelineEdges: [{ from: "intake", to: "assign" }],
    }),
  },
  f02: {
    allowedUpdateStatuses: ["ACTIVE", "QUALIFIED", "DISQUALIFIED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      leadEmail: "lead@acme.example",
      companyDomain: "acme.example",
      crmProvider: "salesforce",
      annualContractValueUsd: 75000,
    }),
  },
  f03: {
    allowedUpdateStatuses: ["ACTIVE", "LOCKED", "COMPLETED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      panelName: "Executive Interview Panel",
      hostIds: ["host-1", "host-2"],
      quorumRequired: 2,
    }),
  },
  f04: {
    allowedUpdateStatuses: ["ACTIVE", "CAPTURED", "NO_SHOW_CHARGED", "RELEASED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingUid: "bk_prod_001",
      amountCents: 15000,
      currency: "USD",
      noShowFeePercent: 50,
      stripePaymentIntentId: "pi_3ProdDeposit001",
    }),
  },
  f05: {
    allowedUpdateStatuses: ["ACTIVE", "LOCKED_CLINICAL", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      clinicId: "clinic-west",
      clinicianId: "dr-patel",
      patientReference: "patient-ui-001",
      slotStartIso: "2027-01-15T14:00:00.000Z",
      slotEndIso: "2027-01-15T14:30:00.000Z",
      baaVerified: true,
      phiMaskingLevel: "STRICT_ZERO_PHI",
    }),
  },
  f06: {
    allowedUpdateStatuses: ["ACTIVE", "RESCHEDULED", "REJECTED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingUid: "bk-ui-006",
      naturalLanguagePrompt: "Move my Friday review to Tuesday afternoon",
      timezone: "UTC",
      candidateSlots: [{ slotIso: "2027-02-02T15:00:00.000Z", lexicalRank: 1, semanticRank: 1 }],
    }),
  },
  f07: {
    allowedUpdateStatuses: ["ACTIVE", "SUSPENDED", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      brandSlug: "acme-booking",
      allowedOrigins: ["https://book.acme.test"],
      webhookUrl: "https://hooks.acme.test/alcalen",
      retryMaxAttempts: 5,
    }),
  },
  f08: {
    allowedUpdateStatuses: ["ACTIVE", "SYNCED", "CONFLICT", "PAUSED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      calendarProvider: "OUTLOOK",
      externalCalendarId: "outlook-cal-01",
      syncCursor: "delta-token-01",
    }),
  },
  f09: {
    allowedUpdateStatuses: ["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      subjectType: "user",
      subjectId: "usr-ui-001",
      relation: "admin",
      objectType: "organization",
      objectId: "org-ui-001",
      hierarchyNodes: ["teamA", "teamB"],
      hierarchyEdges: [{ from: "teamA", to: "teamB" }],
    }),
  },
  f10: {
    allowedUpdateStatuses: ["ACTIVE", "COMPLETED", "BLOCKED_DLP", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      promptText: "Summarize upcoming onboarding agenda for the Q1 kickoff call",
      maxCostUsdMicros: 5000,
      maxLatencyMs: 600,
      minQualityScore: 0.9,
      dlpMode: "REDACT_STRICT",
    }),
  },
  f11: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      serviceName: "billing-meter",
      traceId: "trace-billing-01",
      p95LatencyMs: 50,
    }),
  },
  f12: {
    allowedUpdateStatuses: [
      "PENDING_APPROVAL",
      "APPROVED",
      "REJECTED",
      "AUTO_APPROVED",
      "EXECUTED",
      "DEGRADED_FALLBACK",
    ],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      serverId: "mcp-calendar-01",
      toolName: "reschedule_booking",
      toolSchema: { type: "object", required: ["bookingId"], properties: { bookingId: { type: "string" } } },
      arguments: { bookingId: "bk-1" },
      capabilityToken: "cap_ui_live_token_1234567890",
      requiredScope: "mcp:bookings:write",
      grantedScopes: ["mcp:bookings:write"],
      riskTier: "low",
    }),
  },
  f13: {
    allowedUpdateStatuses: ["ACTIVE", "ENQUEUED", "DISPATCHED", "DEAD_LETTER", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      workflowId: "wf-booking-sync-01",
      targetBridge: "n8n",
    }),
  },
  f14: {
    allowedUpdateStatuses: ["ACTIVE", "REINDEXING", "DEGRADED_FALLBACK", "ARCHIVED"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      indexName: "bookings_v2",
      queryText: "cardiology follow up",
      candidates: [
        { docId: "doc-a", bm25Score: 12.4, vectorScore: 0.91, tenantTag: "tenant-s1" },
        { docId: "doc-b", bm25Score: 4.1, vectorScore: 0.72, tenantTag: "tenant-s1" },
        { docId: "doc-c", bm25Score: 2.3, vectorScore: 0.61, tenantTag: "tenant-s1" },
      ],
    }),
  },
  f15: {
    allowedUpdateStatuses: ["ACTIVE", "PASSED", "FAILED_GATE", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      pipelineId: "gh-actions-901",
      commitSha: "e6dda14c7f",
      contractTestsPassed: 42,
      contractTestsTotal: 42,
      idorFuzzCasesPassed: 100,
      idorFuzzCasesTotal: 100,
      schemaDriftCount: 0,
      runtimeSeconds: 210,
    }),
  },
  f16: {
    allowedUpdateStatuses: ["ACTIVE", "FROZEN_COMPATIBLE", "BREAKING_REJECTED", "DEPRECATED", "REVOKED"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      sdkLanguage: "typescript",
      apiVersion: "1.0.0",
      protocol: "dual",
      schemaSpecId: "alcalen-core-v1",
      schemaRevision: "v1.0.0-frozen",
      breakingChangesCount: 0,
      apiKeyScopes: ["bookings:write", "bookings:read", "bookings:read"],
      gatewayOverheadMs: 9.5,
      codegenNodes: ["openapi", "proto", "ts-sdk"],
      codegenEdges: [
        { from: "openapi", to: "ts-sdk" },
        { from: "proto", to: "ts-sdk" },
      ],
    }),
  },
  f17: {
    allowedUpdateStatuses: ["ACTIVE", "ARCHIVED", "RESTORING", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      tableName: "bookings_events",
      shardCount: 16,
      partitionMonth: "2026_12",
      backupBucket: "s3-alcalen-pitr-prod",
      pitrTargetIso: "2026-12-19T04:00:00.000Z",
      retentionDays: 90,
      p95ReadLatencyMs: 64.5,
      dependencyNodes: ["wal_archive", "base_backup", "catalog_commit"],
      dependencyEdges: [
        { from: "wal_archive", to: "base_backup" },
        { from: "base_backup", to: "catalog_commit" },
      ],
    }),
  },
  f18: {
    allowedUpdateStatuses: ["ACTIVE", "KEY_ROTATING", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      vaultScope: "clinical_notes",
      plaintextSecret: "vault-protected-clinical-summary-v1",
      keyVersion: 2,
      rebacRelation: "owner",
    }),
  },
  f19: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "COMPLETED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      workspaceSlug: "acme-scheduling",
      sourceProvider: "calendly",
      stage: "IMPORT",
      completedSteps: ["connect_provider", "select_templates"],
      totalSteps: 4,
      lcpMs: 920,
      importedTemplates: [
        {
          externalId: "cal-101",
          title: "30m Discovery Call",
          durationMinutes: 30,
          category: "sales",
        },
        {
          externalId: "cal-102",
          title: "Clinical Intake Visit",
          durationMinutes: 45,
          category: "clinical",
        },
      ],
      workflowNodes: ["discover", "import", "preview", "activate"],
      workflowEdges: [
        { from: "discover", to: "import" },
        { from: "import", to: "preview" },
        { from: "preview", to: "activate" },
      ],
    }),
  },
  f20: {
    allowedUpdateStatuses: ["ACTIVE", "OVERAGE_ALERT", "INVOICED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      planTier: "PRO",
      billingWindow: "2026-12",
      meterName: "bookings_confirmed",
      includedUnits: 1000,
      consumedUnits: 1250,
      overageUnitPriceCents: 4,
    }),
  },
  f21: {
    allowedUpdateStatuses: ["ACTIVE", "BENCHMARKING", "SLA_BREACHED", "DEGRADED", "DISABLED"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      cacheNamespace: "bookings-edge-v1",
      routePattern: "/api/v2/bookings/*",
      cacheTier: "hybrid_lru_redis",
      streamingMode: "sse",
      baselineP95Ms: 200,
      optimizedP95Ms: 90,
      totalRequests: 1000,
      originFetches: 100,
      cacheHits: 900,
      cacheMisses: 100,
      baseTtlSeconds: 60,
      pipelineNodes: ["edge-lru", "singleflight", "redis-cluster", "origin"],
      pipelineEdges: [
        { from: "edge-lru", to: "singleflight" },
        { from: "singleflight", to: "redis-cluster" },
        { from: "redis-cluster", to: "origin" },
      ],
    }),
  },
  f22: {
    allowedUpdateStatuses: ["ACTIVE", "COMPACTING", "CLOSED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      roomId: "schedule-grid-q4",
      localStateVector: { "client-1": 5, "client-2": 2 },
      remoteStateVector: { "client-1": 3, "client-2": 7, "client-3": 4 },
      activeEditors: ["alice", "bob", "carol"],
      propagationLatencyMs: 22,
    }),
  },
  f23: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      dashboardId: "exec-bookings-funnel-v1",
      embedTtlSeconds: 300,
      rlsFilters: { region: "us-east", team: "enterprise" },
      renderLatencyMs: 140,
    }),
  },
  f24: {
    allowedUpdateStatuses: ["QUEUED", "RENDERING", "COMPLETED", "ARCHIVED", "FAILED"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      reportId: "rpt-q4-2026",
      templateId: "tpl-executive-summary",
      templateVersion: "v1.2.0",
      brandHexColor: "#1a2b3c",
      pdfConformance: "PDF/A-2b",
      pageSize: "A4",
      locale: "en-US",
      templateNodes: [{ id: "hdr-1", kind: "header", content: "Executive Summary", order: 1 }],
      renderLatencyMs: 320,
      pipelineNodes: ["ast", "html", "pdfa"],
      pipelineEdges: [
        { from: "ast", to: "html" },
        { from: "html", to: "pdfa" },
      ],
    }),
  },
  f25: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      flagKey: "checkout-v2",
      subjectKey: "user-42",
      environment: "production",
      rolloutPercentage: 100,
      killSwitchEnabled: false,
      variants: [
        { key: "control", weightBps: 5000 },
        { key: "treatment", weightBps: 5000 },
      ],
      evaluationLatencyMs: 0.7,
      targetingRules: ["region:in", "plan:pro", "plan:pro"],
      prerequisiteNodes: ["auth-flag", "checkout-v2", "ui-banner"],
      prerequisiteEdges: [
        { from: "auth-flag", to: "checkout-v2" },
        { from: "checkout-v2", to: "ui-banner" },
      ],
    }),
  },
  f26: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      brandDomain: "mail.acme.example",
      threadId: "thr-9001",
      fromAddress: "alerts@mail.acme.example",
      toAddress: "client@partner.example",
      subject: "Booking confirmation #9001",
      dkimSelector: "alcalen-k1",
      mtaStsMode: "enforce",
      enqueueLatencyMs: 64,
      relayNodes: ["edge-ingest", "dkim-signer", "mta-sts-relay", "mx-sink"],
      relayEdges: [
        { from: "edge-ingest", to: "dkim-signer" },
        { from: "dkim-signer", to: "mta-sts-relay" },
        { from: "mta-sts-relay", to: "mx-sink" },
      ],
    }),
  },
  f27: {
    allowedUpdateStatuses: ["ACTIVE", "SYNCED", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      protocol: "saml2",
      issuerUrl: "https://idp.acme.example/saml/metadata",
      scimDirectoryId: "scim-okta-prod",
      groupMappings: [
        { externalGroupId: "grp-eng", rebacRelation: "admin", memberIds: ["u-alice", "u-bob"] },
      ],
      propagationLatencyMs: 22,
    }),
  },
  f28: {
    allowedUpdateStatuses: ["ACTIVE", "INDEXED", "STALE", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      queryText: "Cross-team scheduling dependencies",
      seedEntityId: "evt-discovery",
      entities: ["evt-discovery", "evt-proposal"],
      edges: [{ source: "evt-discovery", target: "evt-proposal", relation: "FOLLOWS", weight: 0.8 }],
      dagNodes: ["evt-discovery", "evt-proposal"],
      dagEdges: [{ from: "evt-discovery", to: "evt-proposal" }],
    }),
  },
  f29: {
    allowedUpdateStatuses: ["ACTIVE", "STREAMING", "COMPLETED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      sessionId: "vs-2026-002",
      locale: "en-US",
      voiceProfile: "alcalen-neural-aria-v2",
      voiceCommandIntent: "reschedule",
      transcript: "Move my 3pm review to tomorrow morning",
      codec: "pcm16",
      sampleRateHz: 16000,
      ttfaMs: 260,
    }),
  },
  f30: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      documentId: "doc-inv-2026-01",
      attachmentName: "invoice-2026-01.pdf",
      mimeType: "application/pdf",
      pageCount: 3,
      confidenceScore: 0.94,
      hasComplexTables: false,
      wordBoxes: [{ text: "TOTAL", x: 0.12345, y: 0.78901, w: 0.2, h: 0.04, confidence: 0.98 }],
      markdownTables: ["| Item | Amount |\n| --- | --- |\n| Hosting | $120 |"],
      msPerPage: 142,
      contentBase64: "JVBERi0xLjcK",
      ingestNodes: ["upload", "ocr", "index"],
      ingestEdges: [
        { from: "upload", to: "ocr" },
        { from: "ocr", to: "index" },
      ],
    }),
  },
  f31: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      clusterRegion: "eu-sovereign-de-1",
      helmChartVersion: "2.4.0",
      ociImageDigests: [
        "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      ],
      airGappedMode: true,
      coldBootSeconds: 62,
      gitopsNodes: ["oci-mirror", "helm-render", "argocd-sync", "cluster-ready"],
      gitopsEdges: [
        { from: "oci-mirror", to: "helm-render" },
        { from: "helm-render", to: "argocd-sync" },
        { from: "argocd-sync", to: "cluster-ready" },
      ],
    }),
  },
  f32: {
    allowedUpdateStatuses: ["ACTIVE", "SUSPENDED", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      extensionId: "ext-crm-sync",
      versionSemver: "1.0.0",
      hookEvent: "slot.evaluated",
      requestedCapabilities: ["bookings:read"],
      hookNodes: ["pre-validate", "post-commit"],
      hookEdges: [{ from: "pre-validate", to: "post-commit" }],
    }),
  },
  f33: {
    allowedUpdateStatuses: ["ACTIVE", "PUBLISHED", "ARCHIVED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bundleId: "bundle-en-us-large",
      locale: "en-US",
      complianceRegime: "GDPR",
      icuMessages: { "calendar.title": "Schedule" },
      gzippedBundleKb: 16.2,
    }),
  },
  f34: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      deviceId: "dev-iphone-16-pro",
      storageEngine: "opfs",
      lastSyncedSeq: 40,
      pendingMutations: [
        { opId: "m-40", entityId: "note-1", seq: 40, action: "upsert" },
        { opId: "m-41", entityId: "note-2", seq: 41, action: "upsert" },
        { opId: "m-42", entityId: "note-2", seq: 42, action: "delete" },
      ],
      vapidPushEndpoint: "https://push.alcalen.test/v1/subscriptions/abc123",
      lighthousePwaScore: 98,
      syncNodes: ["queue", "reconcile", "ack"],
      syncEdges: [
        { from: "queue", to: "reconcile" },
        { from: "reconcile", to: "ack" },
      ],
    }),
  },
  f35: {
    allowedUpdateStatuses: ["ACTIVE", "COMPLETED", "BUDGET_HALTED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      goalPrompt: "Coordinate Q2 executive review meetings",
      steps: [{ stepId: "step-1", phase: "plan", toolName: "find_availability", estimatedTokens: 120 }],
      planNodes: ["discover", "confirm"],
      planEdges: [{ from: "discover", to: "confirm" }],
    }),
  },
  f36: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      homeRegion: "us-east-1",
      replicaRegions: ["ap-south-1", "eu-central-1"],
      geoDnsPolicy: "latency",
      replicationLagMs: 14,
      edgeToRegionTtfbMs: 42,
      topologyNodes: ["edge-pop", "us-east-1", "eu-central-1", "ap-south-1"],
      topologyEdges: [
        { from: "edge-pop", to: "us-east-1" },
        { from: "us-east-1", to: "eu-central-1" },
        { from: "eu-central-1", to: "ap-south-1" },
      ],
    }),
  },
  f37: {
    allowedUpdateStatuses: ["ACTIVE", "NEGOTIATED", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      partnerOrgId: "org-partner-apac",
      offeredCapabilities: ["analytics.read"],
      requestedCapabilities: ["analytics.read"],
      negotiationLatencyMs: 65,
    }),
  },
  f38: {
    allowedUpdateStatuses: ["ACTIVE", "HYDRATED", "DEGRADED_STANDALONE", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      userId: "usr-ops-01",
      routeNodes: ["dashboard", "calendar"],
      routeEdges: [{ from: "dashboard", to: "calendar" }],
    }),
  },
  f39: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      deviceId: "macbook-pro-m4-01",
      platformOs: "macos",
      airGappedMode: false,
      keychainProvider: "apple_keychain",
      lastSeq: 100,
      pendingOps: [
        { opId: "dop-100", seq: 100, kind: "booking_upsert" },
        { opId: "dop-101", seq: 101, kind: "availability_update" },
        { opId: "dop-102", seq: 102, kind: "booking_upsert" },
      ],
      coldLaunchMs: 640,
      idleRamMb: 118,
      syncNodes: ["sqlcipher", "delta_merge", "ack"],
      syncEdges: [
        { from: "sqlcipher", to: "delta_merge" },
        { from: "delta_merge", to: "ack" },
      ],
    }),
  },
  f40: {
    allowedUpdateStatuses: ["ACTIVE", "BOUND", "STANDALONE_FALLBACK", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      platformId: "P1_MERIDIAN_REVENUE_OS",
      participatingRepos: ["R18"],
      zedToken: "zed_rev_2026_01",
      workflowNodes: ["intake", "sync"],
      workflowEdges: [{ from: "intake", to: "sync" }],
    }),
  },
  f41: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      leadEmailDomain: "AcmeCorp.IO",
      formId: "demo-request-v2",
      gdprConsentGranted: true,
      spamScore: 12,
      crmLookupSource: "r26_live",
      assignedOwnerId: "rep-na-007",
      routeToSlotMs: 138,
      ruleNodes: ["form-submit", "gdpr-check", "crm-lookup", "slot-render"],
      ruleEdges: [
        { from: "form-submit", to: "gdpr-check" },
        { from: "gdpr-check", to: "crm-lookup" },
        { from: "crm-lookup", to: "slot-render" },
      ],
    }),
  },
  f42: {
    allowedUpdateStatuses: ["ACTIVE", "SYNCED", "REBALANCING", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      accountDomain: "apac-smb.example",
      geoRegion: "APAC",
      firmographicTier: "smb",
      ownerAeId: "ae-apac-03",
      routeAccuracyPct: 99.2,
    }),
  },
  f43: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "REBALANCED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      queueName: "enterprise-inbound",
      reps: [{ repId: "ae-1", weight: 1, activeLoad: 0, maxCapacity: 5 }],
      queueNodes: ["score", "route"],
      queueEdges: [{ from: "score", to: "route" }],
    }),
  },
  f44: {
    allowedUpdateStatuses: ["ACTIVE", "SOLVED", "RELAXED_SUGGESTION", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      requisitionId: "REQ-2026-104",
      candidateRefHash: "cand_sha256_prod_ref_01",
      panels: [{ panelId: "panel-tech", leadInterviewerId: "interviewer-01", durationMinutes: 45 }],
      loopNodes: ["panel-screen", "panel-tech"],
      loopEdges: [{ from: "panel-screen", to: "panel-tech" }],
    }),
  },
  f45: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      atomId: "booker-slot-picker-v2",
      renderMode: "web_component_shadow_dom",
      allowedOrigin: "https://booking.customer.example",
      themeTokens: {
        "--alcalen-primary": "#0f172a",
        "--alcalen-radius": "8px",
      },
      gzippedBytes: 18400,
      clsScore: 0,
      atomNodes: ["host-shell", "shadow-root", "slot-grid", "confirm-cta"],
      atomEdges: [
        { from: "host-shell", to: "shadow-root" },
        { from: "shadow-root", to: "slot-grid" },
        { from: "slot-grid", to: "confirm-cta" },
      ],
    }),
  },
  f46: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "BACKOFF_THROTTLED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      provider: "caldav",
      accountEmail: "ops@acme.example",
      oauthAccessToken: "oauth_live_sync_token_1234567890",
      workerPoolShard: "pool-eu-02",
      webhookDeltaLatencyMs: 910,
      providerRateLimitHits: 0,
    }),
  },
  f47: {
    allowedUpdateStatuses: ["ACTIVE", "LOCKED", "RELEASED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      locationId: "clinic_north_01",
      rebacLocationPolicyId: "r22_loc_north_staff",
      attendeeCount: 3,
      requiredEquipment: ["chair", "lamp"],
      staffAvailableSlotIds: ["slot_1400", "slot_1500"],
      rooms: [
        {
          roomId: "studio_b",
          capacity: 4,
          equipmentTags: ["chair", "lamp", "mirror"],
          availableSlotIds: ["slot_1500"],
        },
      ],
    }),
  },
  f48: {
    allowedUpdateStatuses: [
      "AUTHORIZED",
      "CAPTURED",
      "RELEASED",
      "REAUTH_PENDING",
      "CANCELLED",
      "DEGRADED_FALLBACK",
    ],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      setupIntentId: "seti_active_12345",
      paymentMethodToken: "pm_active_tok_67890",
      holdAmountCents: 5000,
      currency: "EUR",
      noShowRiskScore: 0.65,
      captureSuccessRatePct: 99.4,
      authExpiresAtIso: "2027-06-01T12:00:00.000Z",
      autoCaptureEnabled: true,
    }),
  },
  f49: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingId: "bkg-49-retainer",
      r20AccountId: "r20-acct-prod-01",
      r26CrmContactId: "r26-crm-prod-01",
      taxVatId: "FR40303265045",
      currency: "EUR",
      r20Reachable: true,
      lineItems: [{ description: "Retainer Fee", unitPriceCents: 40_000, quantity: 1 }],
    }),
  },
  f50: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "FALLBACK_ACTIVE", "ENDED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingId: "bk-50-video-01",
      roomName: "support-triage-1",
      e2eeEnabled: true,
      sipDialInEnabled: true,
      r10TranscriptionEnabled: true,
      r04RecordingConsent: true,
      r27Healthy: true,
      fallbackProvider: "google_meet",
      roomMintLatencyMs: 240,
    }),
  },
  f51: {
    allowedUpdateStatuses: ["ACTIVE", "CLARIFY_SENT", "BOOKED", "QUARANTINED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      threadId: "thr_acme_101",
      senderEmail: "prospect@acme.example",
      locale: "de-DE",
      dkimVerified: true,
      spfVerified: true,
      detectedTimezone: "Europe/Berlin",
      proposedSlots: ["2026-12-21T10:00:00Z", "2026-12-21T14:00:00Z"],
      responseLatencyMs: 3900,
    }),
  },
  f52: {
    allowedUpdateStatuses: ["ACTIVE", "GDPR_REDACTED", "FIRST_PARTY_QUERY_PASS", "ARCHIVED"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingUrl: "https://book.alcalen.example/exec?r29_click_id=r29_clk_live_1",
      r29ClickId: "r29_clk_live_1",
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "annual_upgrade",
      utmTerm: "calendar automation",
      utmContent: "search_ad_1",
      gdprConsentGranted: true,
      itpCookieStripped: true,
      r26DealId: "deal_r26_live_1",
      r07RoasMetricKey: "r07.roas.annual",
    }),
  },
  f53: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "ANON_ICS_FALLBACK", "EXPIRED"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      provider: "google",
      hostCalendarId: "cal_host_primary",
      zeroStorageReadOnly: true,
      overlayLoadLatencyMs: 185,
      oauthFrictionDetected: true,
      hostCandidateSlots: [
        { startIso: "2026-12-21T14:00:00Z", endIso: "2026-12-21T14:30:00Z", rank: 1 },
        { startIso: "2026-12-21T15:00:00Z", endIso: "2026-12-21T15:30:00Z", rank: 2 },
      ],
      transientInviteeBusySlots: [
        {
          startIso: "2026-12-21T14:00:00Z",
          endIso: "2026-12-21T14:15:00Z",
          title: "CONFIDENTIAL_INVITEE_BOARD_SYNC",
        },
      ],
    }),
  },
  f54: {
    allowedUpdateStatuses: ["ACTIVE", "CLAIMED", "EXPIRED", "CANCELLED"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      cancelledSlotId: "slot_2026_12_19_0900",
      claimLatencySec: 14,
      waitlistEntries: [
        { contactId: "cnt_alpha", priorityScore: 88, smsOptInConsent: true, emailOptInConsent: true },
        { contactId: "cnt_beta", priorityScore: 92, smsOptInConsent: false, emailOptInConsent: true },
        { contactId: "cnt_gamma", priorityScore: 76, smsOptInConsent: true, emailOptInConsent: false },
      ],
    }),
  },
  f55: {
    allowedUpdateStatuses: ["ACTIVE", "LOCKED_WORM", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingId: "bk_clinic_42",
      calendarProvider: "google",
      r33BaaAgreementId: "baa_2026_meridian",
      r22RebacScopeId: "r22_clinician_ward_a",
      r08VaultKeyId: "r08_vault_key_01",
      rawClinicalTitle: "Scheduled Consultation",
      rawClinicalNotes: "Standard intake consultation notes stored encrypted in vault.",
      staffRequestedMaskingEnabled: true,
    }),
  },
  f56: {
    allowedUpdateStatuses: ["ACTIVE", "SIGNED_CONFIRMED", "BLOCKED_UNSIGNED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingId: "bk_signet_01",
      inviteeEmail: "counsel@client.example",
      r33EnvelopeId: "env_r33_7788",
      signedBeforeConfirm: true,
      padesSignerCertificateThumbprint: "cert_thumbprint_abc12345",
    }),
  },
  f57: {
    allowedUpdateStatuses: ["ACTIVE", "EXHAUSTED", "REFUNDED", "EXPIRED", "BLOCKED_OVER_REDEMPTION"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      packageId: "pkg_coaching_12",
      clientId: "cli_acme_01",
      totalCredits: 12,
      redeemedCredits: 2,
      requestedSessions: 4,
      rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
      ianaTimezone: "America/Los_Angeles",
      expiresAtIso: "2027-12-31T23:59:59Z",
      r20InvoiceRef: "r20_inv_9001",
      r26ContactId: "r26_contact_42",
    }),
  },
  f58: {
    allowedUpdateStatuses: ["ACTIVE", "SOFT_PREFER", "PAUSED", "ARCHIVED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      ownerUserId: "usr_deep_work_01",
      protectedFocusBlocks: [
        { dayOfWeek: 1, startHour: 9, endHour: 12 },
        { dayOfWeek: 3, startHour: 9, endHour: 12 },
        { dayOfWeek: 5, startHour: 9, endHour: 12 },
      ],
      candidateSlots: [
        { slotId: "s1", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
        { slotId: "s2", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
        { slotId: "s3", adjacentToExistingMeeting: true, overlapsFocusBlock: false },
        { slotId: "s4", adjacentToExistingMeeting: false, overlapsFocusBlock: false },
      ],
      strictMode: true,
      r38ProtectorEnabled: true,
      r07FocusMetricKey: "r07_focus_defense_weekly_hours",
    }),
  },
  f59: {
    allowedUpdateStatuses: ["ACTIVE"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      leadId: "lead_acme_501",
      r38QualificationScore: 91,
      onlineReps: [
        { repId: "rep_01", presenceState: "ONLINE", activeCalls: 1 },
        { repId: "rep_02", presenceState: "ONLINE", activeCalls: 0 },
      ],
      callConsentBannerAccepted: true,
      connectLatencySec: 9.2,
      pickupRatePct: 78,
      r26LeadRef: "r26_lead_acme_501",
      r05PresenceChannel: "r05:presence:enterprise-ae",
    }),
  },
  f60: {
    allowedUpdateStatuses: ["ACTIVE", "REVOKED_TOKEN_KILLED", "PAUSED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      executiveUserId: "exec_cfo_01",
      delegateUserId: "ea_alex_02",
      r22DelegateTupleId: "r22_tuple_cfo_02",
      brandedEaInboxEmail: "cfo-office@acme.example",
      r38DraftProposalSlots: ["2026-12-22T15:00:00Z", "2026-12-22T17:00:00Z"],
    }),
  },
  f61: {
    allowedUpdateStatuses: ["ACTIVE", "IN_TRANSIT", "REVERTED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      hostUserId: "host-ui-61",
      homeTimezone: "America/New_York",
      travelTimezone: "Asia/Tokyo",
      tripStartIso: "2027-03-01T09:00:00.000Z",
      tripEndIso: "2027-03-05T17:00:00.000Z",
      geoCountryCode: "JP",
      autoRevertEnabled: true,
    }),
  },
  f62: {
    allowedUpdateStatuses: ["ACTIVE", "FROZEN", "ARCHIVED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      orgId: "org-ui-62",
      parentTeamId: "team-revenue",
      subteamId: "subteam-emea",
      subteamSlug: "emea-sales",
      inheritedRoles: ["admin", "operator"],
      strictIsolation: true,
      zedToken: "zed_tok_ui_f62_001",
    }),
  },
  f63: {
    allowedUpdateStatuses: ["ACTIVE", "CHALLENGED", "BLOCKED", "ALLOWLISTED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingAttemptId: "attempt-ui-63",
      inviteeEmail: "prospect@acme.example",
      clientIpHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      disposableDomainDetected: false,
      mxRecordValid: true,
      turnstileScore: 0.94,
      velocityPerMinute: 1,
      honeypotTriggered: false,
    }),
  },
  f64: {
    allowedUpdateStatuses: ["ACTIVE", "DELIVERED", "STALE", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingId: "bk-ui-64",
      hostUserId: "host-ui-64",
      accountDomain: "acme.example",
      r26BriefTemplateId: "r26_exec_brief_v1",
      enrichmentSources: ["crm", "prior_notes"],
      leadTimeMinutes: 30,
      dlpRedactionEnabled: true,
      generationLatencyMs: 380,
    }),
  },
  f65: {
    allowedUpdateStatuses: ["ACTIVE", "QUEUED", "DELIVERED", "OPTED_OUT", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingId: "bk-ui-65",
      channel: "dual_failover",
      recipientPhoneE164: "+14155550199",
      templateLocale: "en-US",
      offsetMinutesBefore: 60,
      optInConsentVerified: true,
      quietHoursRespect: true,
      deliveryLatencyMs: 280,
    }),
  },
  f66: {
    allowedUpdateStatuses: ["ACTIVE", "QUORUM_REACHED", "BOOKED", "CLOSED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      pollTitle: "Q2 Board Strategy Review",
      organizerUserId: "usr-ui-66",
      requiredQuorum: 3,
      externalParticipantCount: 5,
      candidateSlots: [{ slotIso: "2027-04-02T15:00:00.000Z", yesVotes: 4, ifNeedBeVotes: 1, noVotes: 0 }],
      autoBookOnQuorum: true,
      deadlineIso: "2027-03-28T23:59:59.000Z",
    }),
  },
  f67: {
    allowedUpdateStatuses: ["ACTIVE", "PAUSED", "CIRCUIT_OPEN", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      workflowId: "wf-ui-67",
      direction: "bidirectional",
      triggerEvent: "booking.created",
      r03EndpointUrl: "https://r03.meridian.test/hooks/alcalen",
      retryMaxAttempts: 5,
      dispatchLatencyMs: 120,
    }),
  },
  f68: {
    allowedUpdateStatuses: ["ACTIVE", "PUBLISHED", "ARCHIVED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      funnelId: "funnel-ui-68",
      windowPeriod: "30d",
      pageViews: 1000,
      slotSelections: 420,
      confirmedBookings: 310,
      completedMeetings: 295,
      noShowCount: 15,
      r07DatasetRef: "r07_booking_funnel_v1",
      queryLatencyMs: 95,
    }),
  },
  f69: {
    allowedUpdateStatuses: ["ACTIVE", "APPROVED", "EXECUTED", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      agentClientId: "agent-ui-69",
      mcpToolName: "find_availability",
      protocolVersion: "2025-03-26",
      capabilityScopes: ["mcp:bookings:read"],
      humanApprovalRequired: false,
      dryRun: false,
      toolLatencyMs: 75,
    }),
  },
  f70: {
    allowedUpdateStatuses: ["ACTIVE", "PENDING_DNS", "SUSPENDED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingDomain: "book.acme.example",
      senderEmail: "scheduling@acme.example",
      dkimSelector: "alcalen1",
      spfVerified: true,
      dkimVerified: true,
      dmarcPolicy: "reject",
      tlsCertificateStatus: "ISSUED",
    }),
  },
  f71: {
    allowedUpdateStatuses: ["ACTIVE", "MIGRATING", "LOCKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      jurisdiction: "EU_FRANKFURT",
      primaryDbClusterId: "pg-eu-frankfurt-01",
      kmsKeyArn: "arn:aws:kms:eu-central-1:123456789012:key/sovereign-eu-001",
      crossBorderReplicationBlocked: true,
      piiTokenizationEnabled: true,
      retentionDays: 365,
      complianceFrameworks: ["GDPR", "ISO27001"],
    }),
  },
  f72: {
    allowedUpdateStatuses: ["ACTIVE", "SOLD_OUT", "COMPLETED", "CANCELLED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      classTitle: "Enterprise Architecture Workshop",
      instructorUserId: "inst-ui-72",
      sessionStartIso: "2027-05-10T16:00:00.000Z",
      maxSeats: 25,
      reservedSeats: 18,
      seatPriceCents: 4900,
      currency: "USD",
      waitlistEnabled: true,
    }),
  },
  f73: {
    allowedUpdateStatuses: ["ACTIVE", "REASSIGNED", "COMPLETED", "CANCELLED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      primaryHostUserId: "host-ui-73",
      backupHostUserId: "backup-ui-73",
      oooStartIso: "2027-06-01T00:00:00.000Z",
      oooEndIso: "2027-06-05T23:59:59.000Z",
      affectedBookingCount: 4,
      handoffStrategy: "named_delegate",
      notifyInvitees: true,
      reasonCode: "pto",
    }),
  },
  f74: {
    allowedUpdateStatuses: ["ACTIVE", "FINALIZED", "CREDITED", "DISPUTED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      billingPeriod: "2027-05",
      provisionedSeats: 50,
      activeHostSeats: 38,
      inactiveAutoCreditEnabled: true,
      unitPriceCents: 1500,
      currency: "USD",
      prorationDaysRatio: 1,
    }),
  },
  f75: {
    allowedUpdateStatuses: ["ACTIVE", "VERIFIED", "DEPLOYED", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      releaseTag: "v2.15.0-airgap",
      targetRuntime: "helm_k8s",
      offlineRegistryUrl: "registry.internal.local/alcalen",
      sbomFormat: "cyclonedx_json",
      fips140Mode: true,
      zeroExternalEgressVerified: true,
    }),
  },
  f76: {
    allowedUpdateStatuses: ["ACTIVE", "SYNCED", "STALE", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      hostDeviceId: "ios-host-field-01",
      offlineCacheScope: "next_7_days",
      webAuthnEnforced: true,
      pushEndpointUrl: "https://push.alcalen.example/subscriptions/host-01",
      lighthousePwaScore: 98,
      mobileLoadLatencyMs: 620,
      cacheAgeSeconds: 45,
      syncGeneration: 1,
    }),
  },
  f77: {
    allowedUpdateStatuses: ["ACTIVE", "VERIFIED", "LOGGED", "FALLBACK_SENT", "REVOKED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      bookingId: "bkg-revops-101",
      r10RecapId: "r10-recap-202",
      r26DealId: "r26-deal-303",
      r04TranscriptAvailable: true,
      recordingConsentVerified: true,
      autoDispositionTag: "QUALIFIED",
      autoLoggedRatePct: 88,
      crmWebhookUrl: "https://crm.alcalen.example/webhooks/r26-outcome",
    }),
  },
  f78: {
    allowedUpdateStatuses: ["ACTIVE", "VERIFIED", "COMPLETED", "ROLLED_BACK", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      sourceProvider: "calendly",
      eventTypesImported: 18,
      routingRulesImported: 12,
      teamsImported: 4,
      ruleFidelityPct: 97.5,
      estimatedMinutes: 6,
      legacyBookingUrls: ["https://calendly.com/acme-sales/demo-30m"],
    }),
  },
  f79: {
    allowedUpdateStatuses: ["ACTIVE", "BENCHMARKING", "APPROVED", "QUARANTINED", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      deploymentCombo: "enterprise_l40s",
      selectedModels: ["Qwen3-30B-A3B", "Qwen3.5-9B", "LightGBM", "Chronos-2", "Qwen3Guard-Stream"],
      sglangFsmJsonEnabled: true,
      weeklyLightgbmRetrainEnabled: true,
      offlineDeterministicFallback: true,
      estimatedCostPer1kBookingsUsd: 0.14,
      targetGrossMarginPct: 96.5,
    }),
  },
  f80: {
    allowedUpdateStatuses: ["ACTIVE", "AWAITING_HITL", "EXECUTED", "ROLLED_BACK", "DEGRADED_FALLBACK"],
    buildDefaults: (_input: UiCrudCreateInput): Record<string, unknown> => ({
      personaRole: "revops_lead",
      naturalLanguageIntent:
        "Route enterprise leads (>200 seats) to senior AEs in matching timezone and sync to CRM",
      mcpTools: ["configure_routing_form", "assign_round_robin_pool", "sync_booking_to_crm"],
      respectCalendarBusy: true,
      noDoubleBookingLock: true,
      maxReschedulesPerBooking: 3,
      currentRescheduleCount: 0,
      hitlApproved: true,
    }),
  },
};

function buildAlcalenDomainCreatePayload(
  featureKey: string,
  input: UiCrudCreateInput
): Record<string, unknown> {
  const adapter = FEATURE_ADAPTERS[featureKey];
  const defaults = adapter ? adapter.buildDefaults(input) : {};
  return {
    ...defaults,
    ...input.config,
    name: input.name,
    status: input.status,
    config: input.config,
  };
}

function resolveValidUpdateStatus(featureKey: string, requestedStatus: string): string {
  const adapter = FEATURE_ADAPTERS[featureKey];
  const allowed = adapter?.allowedUpdateStatuses ?? ["ACTIVE"];
  const upper = requestedStatus
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (allowed.includes(upper)) {
    return upper;
  }
  if (upper === "PAUSED" || upper === "INACTIVE" || upper === "DISABLED") {
    const nonActive = allowed.find((s) => s !== "ACTIVE" && s !== "DEGRADED_FALLBACK");
    if (nonActive) return nonActive;
  }
  return allowed[0] ?? "ACTIVE";
}

function buildAlcalenDomainUpdatePayload(
  featureKey: string,
  input: UiCrudUpdateInput,
  expectedVersionOverride?: number
): Record<string, unknown> {
  const expectedVersion = input.expectedVersion ?? expectedVersionOverride ?? 1;
  return {
    id: input.id,
    expectedVersion,
    status: resolveValidUpdateStatus(featureKey, input.status),
    name: input.name,
    config: input.config,
  };
}

function decodeAlcalenPrismaPayloadJson(raw: Record<string, unknown>): {
  config: Record<string, unknown>;
  name: string;
} {
  let config: Record<string, unknown> = {};
  if (typeof raw.config === "object" && raw.config !== null && !Array.isArray(raw.config)) {
    config = raw.config as Record<string, unknown>;
  } else if (typeof raw.payloadJson === "string" && raw.payloadJson.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw.payloadJson) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        config = parsed as Record<string, unknown>;
      }
    } catch {
      config = {};
    }
  }
  let name = typeof raw.id === "string" ? raw.id : String(raw.id ?? "");
  if (typeof raw.name === "string" && raw.name.length > 0) {
    name = raw.name;
  } else if (typeof config.name === "string" && config.name.length > 0) {
    name = config.name;
  }
  return { config, name };
}

export {
  FEATURE_ADAPTERS,
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
  resolveValidUpdateStatus,
};
export type { AlcalenFeatureUiAdapter, UiCrudCreateInput, UiCrudUpdateInput };
