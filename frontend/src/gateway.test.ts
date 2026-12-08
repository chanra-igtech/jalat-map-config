import { describe, expect, it, vi } from "vitest";

import { ApiClient, ApiError, GatewayGeocoder, GatewayRouter, loadRuntimeConfig, optimizeDeliveries } from "./gateway";

const envelope = (data: unknown, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { statusCode: status, message: "OK", data, meta: {} } : data), { status });

function client(handler: (url: string, init: RequestInit) => Response) {
  const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => handler(String(url), init ?? {}));
  return { api: new ApiClient({ apiBaseUrl: "/api/v1", apiKey: "jmk_test" }, fetchImpl as unknown as typeof fetch), fetchImpl };
}

describe("loadRuntimeConfig", () => {
  it("uses /config.json when it carries a key", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ apiBaseUrl: "/api/v1", apiKey: "k" })));
    expect(await loadRuntimeConfig(f as unknown as typeof fetch)).toEqual({ apiBaseUrl: "/api/v1", apiKey: "k" });
  });
  it("no key, a 404 or no network → offline mode (null)", async () => {
    expect(await loadRuntimeConfig((async () => new Response('{"apiKey":""}')) as unknown as typeof fetch)).toBeNull();
    expect(await loadRuntimeConfig((async () => new Response("", { status: 404 })) as unknown as typeof fetch)).toBeNull();
    expect(await loadRuntimeConfig((async () => Promise.reject(new Error("offline"))) as unknown as typeof fetch)).toBeNull();
  });
});

describe("ApiClient", () => {
  it("sends the key and unwraps data", async () => {
    const { api, fetchImpl } = client(() => envelope([1, 2]));
    expect(await api.request("GET", "/x")).toEqual([1, 2]);
    expect((fetchImpl.mock.calls[0][1] as RequestInit).headers).toMatchObject({ "x-api-key": "jmk_test" });
  });
  it("turns the error envelope into an ApiError", async () => {
    const { api } = client(() => envelope({ statusCode: 422, errorCode: "NO_ROUTE", message: "No route found" }, 422));
    await expect(api.request("POST", "/routing/route", {})).rejects.toEqual(new ApiError(422, "NO_ROUTE", "No route found"));
  });
});

describe("GatewayGeocoder", () => {
  it("maps autocomplete results and biases to the map centre", async () => {
    const { api, fetchImpl } = client(() =>
      envelope([
        {
          id: "W1", name: "Central Market", names: { km: "ផ្សារធំថ្មី", en: "Central Market" }, type: "marketplace", lat: 11.5696, lon: 104.9211,
          address: { district: { name: "Doun Penh", typeLabel: "Khan" }, province: { name: "Phnom Penh", typeLabel: "Capital" } },
        },
      ]),
    );
    const g = new GatewayGeocoder(api, () => [104.9, 11.55]);
    const [r] = await g.search("ផ្សារធំ");
    expect(r).toEqual({ id: "W1", name: "Central Market", nameKm: "ផ្សារធំថ្មី", nameEn: "Central Market", kind: "marketplace · Khan Doun Penh · Phnom Penh", position: [104.9211, 11.5696] });
    const url = new URL(String(fetchImpl.mock.calls[0][0]), "http://x");
    expect(url.pathname).toBe("/api/v1/geocoding/autocomplete");
    expect(url.searchParams.get("lat")).toBe("11.5500");
    expect(await g.search("x")).toEqual([]); // too short: no request
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("GatewayRouter", () => {
  it("requests a GeoJSON road route and maps legs", async () => {
    const { api, fetchImpl } = client(() =>
      envelope({ distanceM: 3200, durationS: 600, geometry: { format: "geojson", value: { type: "LineString", coordinates: [[104.9, 11.5], [104.91, 11.51]] } }, legs: [{ distanceM: 3200, durationS: 600 }] }),
    );
    const r = await new GatewayRouter(api).route({ profile: "motorcycle", waypoints: [[104.9, 11.5], [104.91, 11.51]] });
    expect(r).toMatchObject({ distanceMeters: 3200, durationSeconds: 600, approximate: false, legs: [{ distanceMeters: 3200, durationSeconds: 600 }] });
    expect(JSON.parse(String((fetchImpl.mock.calls[0][1] as RequestInit).body))).toEqual({
      profile: "motorcycle", stops: [{ lat: 11.5, lon: 104.9 }, { lat: 11.51, lon: 104.91 }], instructions: false, geometryFormat: "geojson",
    });
  });
});

describe("optimizeDeliveries", () => {
  it("with a pickup: shipments from the pickup; returns the delivery order", async () => {
    const { api, fetchImpl } = client(() =>
      envelope({ stops: [{ type: "start", id: null }, { type: "pickup", id: "a" }, { type: "pickup", id: "b" }, { type: "delivery", id: "b" }, { type: "delivery", id: "a" }] }),
    );
    const order = await optimizeDeliveries(api, { profile: "car", driver: [104.9, 11.5], pickup: [104.92, 11.56], deliveries: [{ id: "a", position: [104.93, 11.55] }, { id: "b", position: [104.89, 11.54] }] });
    expect(order).toEqual(["b", "a"]);
    const body = JSON.parse(String((fetchImpl.mock.calls[0][1] as RequestInit).body));
    expect(body.vehicle.start).toEqual({ lat: 11.5, lon: 104.9 });
    expect(body.shipments[0]).toEqual({ id: "a", pickup: { location: { lat: 11.56, lon: 104.92 } }, delivery: { location: { lat: 11.55, lon: 104.93 } } });
  });
  it("without a pickup: plain jobs starting at the driver", async () => {
    const { api, fetchImpl } = client(() => envelope({ stops: [{ type: "start", id: null }, { type: "job", id: "b" }, { type: "job", id: "a" }] }));
    expect(await optimizeDeliveries(api, { profile: "car", driver: [104.9, 11.5], deliveries: [{ id: "a", position: [1, 1] }, { id: "b", position: [2, 2] }] })).toEqual(["b", "a"]);
    expect(JSON.parse(String((fetchImpl.mock.calls[0][1] as RequestInit).body)).jobs).toHaveLength(2);
  });
});
