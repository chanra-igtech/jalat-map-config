import type { LngLat } from "./geo";

export type StopKind = "driver" | "pickup" | "delivery";

export interface Stop {
  id: string;
  kind: StopKind;
  position: LngLat;
  /** Display name, e.g. a search result's name. Empty for a point picked on the map. */
  name: string;
}

type Listener = (stops: readonly Stop[]) => void;

let nextId = 1;
const newId = () => `s${nextId++}`;

/**
 * Trip stops: an optional driver location, one optional pickup, and any number of
 * deliveries. `ordered()` gives the visiting order: driver → pickup → deliveries.
 */
export class StopStore {
  private driver?: Stop;
  private pickup?: Stop;
  private deliveries: Stop[] = [];
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.ordered());
    return () => this.listeners.delete(fn);
  }

  ordered(): Stop[] {
    return [this.driver, this.pickup, ...this.deliveries].filter((s): s is Stop => !!s);
  }

  get deliveryCount(): number {
    return this.deliveries.length;
  }

  hasPickup(): boolean {
    return !!this.pickup;
  }

  setDriver(position: LngLat, name = ""): Stop {
    this.driver = { id: this.driver?.id ?? newId(), kind: "driver", position, name };
    this.emit();
    return this.driver;
  }

  setPickup(position: LngLat, name = ""): Stop {
    this.pickup = { id: this.pickup?.id ?? newId(), kind: "pickup", position, name };
    this.emit();
    return this.pickup;
  }

  addDelivery(position: LngLat, name = ""): Stop {
    const stop: Stop = { id: newId(), kind: "delivery", position, name };
    this.deliveries.push(stop);
    this.emit();
    return stop;
  }

  move(id: string, position: LngLat): void {
    const stop = this.ordered().find((s) => s.id === id);
    if (!stop) return;
    stop.position = position;
    stop.name = ""; // the old name no longer describes the new spot
    this.emit();
  }

  remove(id: string): void {
    if (this.driver?.id === id) this.driver = undefined;
    else if (this.pickup?.id === id) this.pickup = undefined;
    else this.deliveries = this.deliveries.filter((s) => s.id !== id);
    this.emit();
  }

  /** Puts the deliveries in the given order of ids; deliveries not listed keep their place at the end. */
  reorderDeliveries(ids: readonly string[]): void {
    const byId = new Map(this.deliveries.map((d) => [d.id, d]));
    const ordered = ids.map((id) => byId.get(id)).filter((d): d is Stop => !!d);
    const rest = this.deliveries.filter((d) => !ids.includes(d.id));
    this.deliveries = [...ordered, ...rest];
    this.emit();
  }

  /** Notify listeners without changing stops, e.g. to re-route after a profile change. */
  refresh(): void {
    this.emit();
  }

  clear(): void {
    this.driver = undefined;
    this.pickup = undefined;
    this.deliveries = [];
    this.emit();
  }

  /** Short marker label: "D" driver, "P" pickup, "1".."n" deliveries. */
  static badge(stop: Stop, stops: readonly Stop[]): string {
    if (stop.kind === "driver") return "D";
    if (stop.kind === "pickup") return "P";
    return String(stops.filter((s) => s.kind === "delivery").indexOf(stop) + 1);
  }

  private emit(): void {
    const stops = this.ordered();
    for (const fn of this.listeners) fn(stops);
  }
}
