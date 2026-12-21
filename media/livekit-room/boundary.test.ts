import { expect, it } from "vitest";
import { liveKitVideoRoomCreateSchema as create } from "./livekit_video_room_prisma_repository";

const valid = {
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
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { roomName: "bad@room" },
  { roomName: "line\nbreak" },
  { roomName: "sip:foo" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
