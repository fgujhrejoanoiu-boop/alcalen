import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/livekit-video-room/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/native-r27-livekit-video-room-embed/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F50",
  ["livekit-video-room", primary],
  ["native-r27-livekit-video-room-embed", alias],
  {
    bookingId: "bk-50-001",
    roomName: "exec-briefing-q4",
    e2eeEnabled: true,
    sipDialInEnabled: true,
    r10TranscriptionEnabled: true,
    r04RecordingConsent: true,
    r27Healthy: true,
    fallbackProvider: "google_meet",
    roomMintLatencyMs: 68,
    mediaNodes: ["booking", "r27_room", "sip_bridge"],
    mediaEdges: [
      { from: "booking", to: "r27_room" },
      { from: "r27_room", to: "sip_bridge" },
    ],
  },
  {
    invalid: [
      [{ roomName: "bad@room" }, 400],
      [{ roomName: "line\nbreak" }, 400],
      [{ roomName: "sip:foo" }, 400],
    ],
  },
  {
    "revocation clears the saved transcription state and join evidence": async ({ create, patch }) => {
      const initial = await create();
      expect(JSON.parse(initial.payloadJson).transcriptionActive).toBe(true);
      const row = await patch(initial, { r04RecordingConsent: false });
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        r04RecordingConsent: false,
        r10TranscriptionEnabled: false,
        transcriptionActive: false,
        roomConfigDigest: null,
        joinTokenAttestation: null,
      });
      await patch(row, { r04RecordingConsent: true }, 400);
      await patch(row, { r27Healthy: true }, 400);
      await patch(row, { fallbackProvider: "zoom" }, 400);
    },
    "end retires the dial-in and blocks resurrection": async ({ create, patch }) => {
      const ended = await patch(await create(), { status: "ENDED" });
      expect(JSON.parse(ended.payloadJson)).toMatchObject({
        r04RecordingConsent: false,
        sipDialInActive: false,
        sipUri: null,
        joinTokenAttestation: null,
        activeProvider: null,
      });
      await patch(ended, { status: "ACTIVE" }, 409);
    },
  }
);
