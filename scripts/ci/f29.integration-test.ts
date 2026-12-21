import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/r02-multilingual-tts-r10-voice-command-mode/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/voice-tts/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F29",
  ["r02-multilingual-tts-r10-voice-command-mode", primary],
  ["voice-tts", alias],
  {
    sessionId: "vs-2026-001",
    locale: "es-ES",
    voiceProfile: "alcalen-neural-sofia-v2",
    voiceCommandIntent: "reschedule",
    transcript: "Reschedule my architecture review to tomorrow at ten",
    codec: "opus",
    sampleRateHz: 24000,
    vadThreshold: 0.6,
    frameDurationMs: 20,
    ttfaMs: 148,
    pipelineNodes: ["vad", "tts", "stream"],
    pipelineEdges: [
      { from: "vad", to: "tts" },
      { from: "tts", to: "stream" },
    ],
  },
  {
    invalid: [
      [{ transcript: "   " }, 400],
      [{ locale: "en_bad" }, 400],
      [{ frameDurationMs: 17 }, 400],
    ],
  },
  {
    "recomputes ttfaMs compliance without accepting unauthorized outcomes": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "COMPLETED" }, 400);
      await patch(row, { status: "STREAMING" }, 400);
      const passing = await patch(row, { ttfaMs: 219 });
      expect(JSON.parse(passing.payloadJson).slaCompliant).toBe(true);
      const breached = await patch(passing, { ttfaMs: 220 });
      expect(JSON.parse(breached.payloadJson).slaCompliant).toBe(false);
    },
  }
);
