import { randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { expect, vi } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/ai-router/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F10",
  ["ai-router", primary],
  ["r38-unified-ai-router-dlp-guardrails", alias],
  {
    promptText: "Email bob@corp.io about SSN 987-65-4321",
    maxCostUsdMicros: 5000,
    maxLatencyMs: 600,
    minQualityScore: 0.9,
    dlpMode: "REDACT_STRICT",
  },
  {
    invalid: [
      [{ maxCostUsdMicros: 10 }, 422],
      [{ dlpMode: "BLOCK_ON_PII" }, 403],
    ],
    excluded: ["Email bob", "bob@corp.io", "987-65-4321", "sanitizedPrompt"],
  },
  {
    "serializes competing reservations across both aliases, retry and removal": async ({
      secret,
      tenantId,
      send,
    }) => {
      const request = (key: string, alternate = false, tenant = tenantId, cap = 3000) => {
        const route = alternate ? alias : primary;
        const slug = alternate ? "r38-unified-ai-router-dlp-guardrails" : "ai-router";
        return route.POST(
          new Request("https://calendar.example.invalid/api/v2/alcalen/" + slug, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "idempotency-key": key,
              authorization:
                "Bearer " +
                issueAlcalenBearerToken({ sub: "test-operator", tenantId: tenant, roles: ["admin"] }, secret),
            },
            body: JSON.stringify({
              promptText: "Schedule a product review",
              mode: "reserve",
              maxCostUsdMicros: cap,
            }),
          })
        );
      };
      vi.stubEnv("ALCALEN_AI_DAILY_BUDGETS", "{}");
      expect((await request(randomUUID())).status).toBe(403);
      vi.stubEnv("ALCALEN_AI_DAILY_BUDGETS", "invalid");
      expect((await request(randomUUID())).status).toBe(503);
      const other = "other-" + randomUUID();
      vi.stubEnv("ALCALEN_AI_DAILY_BUDGETS", JSON.stringify({ [tenantId]: 3000, [other]: 3000 }));
      const keys = [randomUUID(), randomUUID()];
      const responses = await Promise.all(keys.map((key, index) => request(key, index === 1)));
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      const winner = responses.findIndex((r) => r.status === 201);
      const saved = (await responses[winner].json()).data;
      expect(JSON.parse(saved.payloadJson)).toMatchObject({
        mode: "reserve",
        reservedUsdMicros: 3000,
        budgetDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
      expect((await request(keys[winner], true)).status).toBe(200);
      expect((await request(keys[winner], false, tenantId, 2000)).status).toBe(409);
      expect((await request(keys[winner], false, other)).status).toBe(201);
      expect(await prisma.alcalenCreateReceipt.count({ where: { tenantId } })).toBe(1);
      expect(await prisma.alcalenUsageLedger.count({ where: { tenantId } })).toBe(1);
      expect(
        (await send(["ai-router", primary], "DELETE", undefined, "?id=" + saved.id + "&expectedVersion=1"))
          .status
      ).toBe(200);
      expect((await request(keys[1 - winner])).status).toBe(409);
    },
    "suppresses the selected model after a DLP block": async ({ create, patch }) => {
      const saved = await create();
      await patch(saved, { status: "COMPLETED" }, 400);
      const blocked = await patch(saved, { status: "BLOCKED_DLP" });
      expect(JSON.parse(blocked.payloadJson)).toMatchObject({
        blockedByDlp: true,
        selectedModel: null,
        promptHash: null,
      });
      await patch(blocked, { status: "ACTIVE" }, 409);
    },
  }
);
