import { describe, expect, it } from "vitest";
import { StraightLineRouter } from "./routing";

describe("StraightLineRouter", () => {
  const router = new StraightLineRouter();
  it("sums legs and flags the result as approximate", async () => {
    const r = await router.route({ profile: "motorcycle", waypoints: [[104.90, 11.55], [104.92, 11.57], [104.93, 11.56]] });
    expect(r.legs).toHaveLength(2);
    expect(r.distanceMeters).toBeCloseTo(r.legs[0].distanceMeters + r.legs[1].distanceMeters, 6);
    expect(r.approximate).toBe(true);
    // 25 km/h → seconds = meters / 6.944…
    expect(r.durationSeconds).toBeCloseTo(r.distanceMeters / (25000 / 3600), 3);
  });
  it("rejects fewer than two waypoints", async () => {
    await expect(router.route({ profile: "car", waypoints: [[104.9, 11.5]] })).rejects.toThrow();
  });
});
