import { expect, it } from "vitest";
import { resolveSyncConflict } from "./two_way_mesh_prisma_repository";

it("never sorts opaque tags by apparent recency", () => {
  expect(resolveSyncConflict("LATEST_ETAG", "v9", "v10").winningEtag).toBeNull();
  expect(resolveSyncConflict("LATEST_ETAG", "v10", "v9").winningEtag).toBeNull();
  expect(resolveSyncConflict("LATEST_ETAG", "v10", "v10").outcome).toBe("NO_CONFLICT");
});
