import { describe, expect, it } from "vitest";
import { matchScore, normalizeName } from "./search";

describe("normalizeName", () => {
  it("lowercases and strips Latin accents", () => {
    expect(normalizeName("  Phsar  Thmei ")).toBe("phsar thmei");
    expect(normalizeName("Café Đức")).toBe("cafe đuc");
  });
  it("keeps Khmer vowel signs and subscripts intact", () => {
    expect(normalizeName("ភ្នំពេញ")).toBe("ភ្នំពេញ");
    expect(normalizeName("សៀមរាប")).toBe("សៀមរាប");
  });
  it("removes zero-width spaces and converts Khmer digits", () => {
    expect(normalizeName("ផ្លូវ​២៧១")).toBe("ផ្លូវ271");
  });
});

describe("matchScore", () => {
  it("ranks exact < prefix < word prefix < substring", () => {
    expect(matchScore("Phnom Penh", "phnom penh")).toBe(0);
    expect(matchScore("Phnom Penh", "phn")).toBe(1);
    expect(matchScore("Wat Phnom", "phn")).toBe(2);
    expect(matchScore("Boeng Keng Kang", "keng k")).toBe(3);
    expect(matchScore("Siem Reap", "xyz")).toBeNull();
  });
  it("matches Khmer queries", () => {
    expect(matchScore("រាជធានីភ្នំពេញ", "ភ្នំពេញ")).toBe(3);
    expect(matchScore("ភ្នំពេញ", "ភ្នំ")).toBe(1);
  });
});
