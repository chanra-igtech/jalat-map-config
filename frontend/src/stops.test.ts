import { describe, expect, it } from "vitest";
import { StopStore } from "./stops";

describe("StopStore", () => {
  it("orders driver → pickup → deliveries and numbers deliveries", () => {
    const s = new StopStore();
    s.addDelivery([1, 1]);
    s.setPickup([0, 0], "Shop");
    s.addDelivery([2, 2]);
    s.setDriver([9, 9]);
    const list = s.ordered();
    expect(list.map((x) => x.kind)).toEqual(["driver", "pickup", "delivery", "delivery"]);
    expect(list.map((x) => StopStore.badge(x, list))).toEqual(["D", "P", "1", "2"]);
  });
  it("replaces the pickup instead of adding a second one", () => {
    const s = new StopStore();
    const a = s.setPickup([0, 0]);
    const b = s.setPickup([1, 1]);
    expect(a.id).toBe(b.id);
    expect(s.ordered()).toHaveLength(1);
  });
  it("renumbers after removal, clears the name on move, and notifies", () => {
    const s = new StopStore();
    const calls: number[] = [];
    s.subscribe((l) => calls.push(l.length));
    const d1 = s.addDelivery([1, 1], "A");
    const d2 = s.addDelivery([2, 2], "B");
    s.remove(d1.id);
    const list = s.ordered();
    expect(StopStore.badge(list[0], list)).toBe("1");
    s.move(d2.id, [3, 3]);
    expect(s.ordered()[0]).toMatchObject({ position: [3, 3], name: "" });
    s.refresh();
    expect(calls).toEqual([0, 1, 2, 1, 1, 1]);
  });
});

describe("StopStore.reorderDeliveries", () => {
  it("applies the given order; unknown ids are ignored, unlisted deliveries stay at the end", () => {
    const store = new StopStore();
    const a = store.addDelivery([1, 1]);
    const b = store.addDelivery([2, 2]);
    const c = store.addDelivery([3, 3]);
    store.reorderDeliveries([c.id, "nope", a.id]);
    expect(store.ordered().map((s) => s.id)).toEqual([c.id, a.id, b.id]);
  });
});
