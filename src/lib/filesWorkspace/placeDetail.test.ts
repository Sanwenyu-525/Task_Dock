import { describe, expect, it } from "vitest";

import { describePlaceVolume } from "./placeDetail";

describe("describePlaceVolume", () => {
  it("shows free/total only when both capacities are readable", () => {
    expect(
      describePlaceVolume({ volumeStatus: "ready", totalBytes: 1024, availableBytes: 512 }),
    ).toEqual({ kind: "space", available: 512, total: 1024 });
  });

  it("does not turn unreadable capacity into zero", () => {
    expect(
      describePlaceVolume({ volumeStatus: "ready", totalBytes: null, availableBytes: null }),
    ).toEqual({ kind: "capacity_unknown" });
  });

  it("keeps zero available bytes as a valid value", () => {
    expect(
      describePlaceVolume({ volumeStatus: "ready", totalBytes: 1024, availableBytes: 0 }),
    ).toEqual({ kind: "space", available: 0, total: 1024 });
  });

  it("reports unavailable statuses instead of inventing capacity", () => {
    expect(
      describePlaceVolume({ volumeStatus: "not_ready", totalBytes: null, availableBytes: null }),
    ).toEqual({ kind: "status", status: "not_ready" });
    expect(
      describePlaceVolume({ volumeStatus: "offline", totalBytes: 1024, availableBytes: 512 }),
    ).toEqual({ kind: "status", status: "offline" });
    expect(describePlaceVolume({ volumeStatus: "offline" })).toEqual({
      kind: "status",
      status: "offline",
    });
  });

  it("returns nothing for legacy places without volume status", () => {
    expect(describePlaceVolume({})).toBeNull();
  });
});
