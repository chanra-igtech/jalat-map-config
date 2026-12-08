import { describe, expect, it } from "vitest";
import { formatDistance, formatDuration, haversineMeters, isInBounds } from "./geo";

describe("haversineMeters", () => {
  it("measures Phnom Penh → Siem Reap (~230 km great-circle)", () => {
    const d = haversineMeters([104.916, 11.5564], [103.8597, 13.3633]);
    expect(d / 1000).toBeGreaterThan(225);
    expect(d / 1000).toBeLessThan(235);
  });
  it("is zero for the same point and symmetric", () => {
    expect(haversineMeters([104.9, 11.5], [104.9, 11.5])).toBe(0);
    const a: [number, number] = [104.9, 11.5], b: [number, number] = [105.1, 11.7];
    expect(haversineMeters(a, b)).toBeCloseTo(haversineMeters(b, a), 6);
  });
});

describe("formatting", () => {
  it("formats distances", () => {
    expect(formatDistance(850.4)).toBe("850 m");
    expect(formatDistance(1234)).toBe("1.23 km");
    expect(formatDistance(23456)).toBe("23.5 km");
    expect(formatDistance(NaN)).toBe("–");
  });
  it("formats durations, never below 1 min", () => {
    expect(formatDuration(5)).toBe("1 min");
    expect(formatDuration(25 * 60)).toBe("25 min");
    expect(formatDuration(95 * 60)).toBe("1 h 35 min");
  });
  it("checks bounds", () => {
    expect(isInBounds([104.9, 11.5], [[102, 9], [108, 15]])).toBe(true);
    expect(isInBounds([100.5, 13.7], [[102, 9], [108, 15]])).toBe(false);
  });
});
