import * as primary from "../../apps/web/app/api/v2/alcalen/livekit-video-room/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/native-r27-livekit-video-room-embed/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
