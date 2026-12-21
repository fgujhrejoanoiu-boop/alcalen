import { expect, it } from "vitest";
import { r02VoiceTtsCreateSchema as create } from "./r02_voice_tts_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { transcript: "   " },
  { locale: "en_bad" },
  { frameDurationMs: 17 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
