import "maplibre-gl/dist/maplibre-gl.css";
import "@fontsource/noto-sans/400.css";
import "@fontsource/noto-sans/600.css";
import "@fontsource/noto-sans-khmer/400.css";
import "@fontsource/noto-sans-khmer/600.css";
import "./style.css";
import "./maplibre-setup";

import { config, loadStyleIndex, pickStyle, type LabelLanguage, type StyleEntry } from "./config";
import { formatCoord, formatDistance, formatDuration, type LngLat } from "./geo";
import { ApiClient, GatewayGeocoder, GatewayRouter, loadRuntimeConfig, optimizeDeliveries } from "./gateway";
import { createMap, type MapController } from "./map";
import { StraightLineRouter, type RoutingProvider, type VehicleProfile } from "./routing";
import { VisibleMapSearch, type GeocodingProvider, type SearchResult } from "./search";
import { StopStore, type Stop, type StopKind } from "./stops";

type ClickMode = StopKind;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const state = {
  mode: "pickup" as ClickMode,
  profile: "motorcycle" as VehicleProfile,
  base: config.defaultBase,
  language: config.defaultLanguage,
  styles: [] as StyleEntry[],
};

const stops = new StopStore();
// Offline fallbacks; replaced by the gateway's providers when /config.json carries an API key.
let router: RoutingProvider = new StraightLineRouter();
let api: ApiClient | null = null;

async function main(): Promise<void> {
  const [styles, runtime] = await Promise.all([loadStyleIndex(), loadRuntimeConfig()]);
  state.styles = styles;
  if (runtime) {
    api = new ApiClient(runtime);
    router = new GatewayRouter(api);
  }
  const map = createMap($("#map"), pickStyle(state.styles, state.base, state.language).url, {
    onClick: (p) => addStop(state.mode, p),
    onMarkerMoved: (id, p) => stops.move(id, p),
    onGeolocate: (p) => addStop("driver", p, "My location"),
  });
  const geocoder: GeocodingProvider = api
    ? new GatewayGeocoder(api, () => map.map.getCenter().toArray() as LngLat)
    : new VisibleMapSearch(map.map);
  // Readiness flag for end-to-end tests and monitoring probes.
  map.map.once("idle", () => (document.body.dataset.mapReady = "true"));

  setupStyleControls(map);
  setupModeControls();
  setupSearch(map, geocoder);
  setupPanelToggle();
  trackBottomSheet(map);

  $("#clear-button").addEventListener("click", () => stops.clear());
  $("#fit-button").addEventListener("click", () => map.fitTo(stops.ordered().map((s) => s.position)));
  $("#optimize-button").addEventListener("click", () => optimizeOrder());

  let routeRequest = 0;
  stops.subscribe(async (list) => {
    map.syncMarkers(list);
    renderStops(list, map);
    $("#optimize-button").hidden = !api || stops.deliveryCount < 2;
    const current = ++routeRequest;
    if (list.length < 2) {
      map.showRoute(null);
      $("#summary").hidden = true;
      return;
    }
    try {
      const route = await router.route({ profile: state.profile, waypoints: list.map((s) => s.position) });
      if (current !== routeRequest) return; // a newer change superseded this one
      map.showRoute(route);
      renderSummary(route.distanceMeters, route.durationSeconds, route.legs,
        route.approximate
          ? `Approximate: ${route.source}. Road distance will be longer (no routing API key configured).`
          : "");
    } catch (err) {
      if (current !== routeRequest) return;
      map.showRoute(null);
      renderSummary(NaN, NaN, [], `Routing failed: ${(err as Error).message}`);
    }
  });
}

/** Reorders the deliveries into the best visiting order (gateway /routing/optimize). */
async function optimizeOrder(): Promise<void> {
  if (!api) return;
  const button = $<HTMLButtonElement>("#optimize-button");
  const list = stops.ordered();
  const driver = list.find((s) => s.kind === "driver");
  const pickup = list.find((s) => s.kind === "pickup");
  button.disabled = true;
  try {
    const order = await optimizeDeliveries(api, {
      profile: state.profile,
      driver: driver?.position,
      pickup: pickup?.position,
      deliveries: list.filter((s) => s.kind === "delivery").map((s) => ({ id: s.id, position: s.position })),
    });
    stops.reorderDeliveries(order);
  } catch (err) {
    renderSummary(NaN, NaN, [], `Optimisation failed: ${(err as Error).message}`);
  } finally {
    button.disabled = false;
  }
}

function addStop(kind: ClickMode, position: LngLat, name = ""): void {
  if (kind === "pickup") {
    stops.setPickup(position, name);
    setMode("delivery"); // the usual next step after setting the pickup
  } else if (kind === "driver") {
    stops.setDriver(position, name);
    setMode(stops.hasPickup() ? "delivery" : "pickup");
  } else {
    stops.addDelivery(position, name);
  }
}

// ---------------------------------------------------------------- controls ---

function setRadio(groupSelector: string, attr: string, value: string): void {
  document.querySelectorAll<HTMLButtonElement>(`${groupSelector} [${attr}]`).forEach((b) =>
    b.setAttribute("aria-checked", String(b.getAttribute(attr) === value)),
  );
}

function setMode(mode: ClickMode): void {
  state.mode = mode;
  setRadio(".panel", "data-mode", mode);
}

function setupModeControls(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
    b.addEventListener("click", () => setMode(b.dataset.mode as ClickMode)),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-profile]").forEach((b) =>
    b.addEventListener("click", () => {
      state.profile = b.dataset.profile as VehicleProfile;
      setRadio(".panel", "data-profile", state.profile);
      stops.refresh(); // re-route with the new profile
    }),
  );
}

function setupStyleControls(map: MapController): void {
  const select = $<HTMLSelectElement>("#style-select");
  const bases = [...new Map(state.styles.map((s) => [s.base, s.name.split(" – ")[0]])).entries()];
  for (const [base, title] of bases) select.add(new Option(title, base, false, base === state.base));
  const apply = () => map.setStyle(pickStyle(state.styles, state.base, state.language).url);
  select.addEventListener("change", () => {
    state.base = select.value;
    apply();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) =>
    b.addEventListener("click", () => {
      state.language = b.dataset.lang as LabelLanguage;
      setRadio(".panel-footer", "data-lang", state.language);
      apply();
    }),
  );
  setRadio(".panel-footer", "data-lang", state.language);
}

/** On phones the panel is a sheet over the map: keep controls and camera clear of it. */
function trackBottomSheet(map: MapController): void {
  const panel = $(".panel");
  const phone = window.matchMedia("(max-width: 720px)");
  const update = () => {
    const height = phone.matches ? Math.round(panel.getBoundingClientRect().height) : 0;
    document.documentElement.style.setProperty("--sheet-height", `${height}px`);
    map.map.setPadding({ top: 0, left: 0, right: 0, bottom: height });
  };
  new ResizeObserver(update).observe(panel);
  phone.addEventListener("change", update);
  update();
}

function setupPanelToggle(): void {
  const button = $<HTMLButtonElement>(".panel-toggle");
  button.addEventListener("click", () => {
    const expanded = button.getAttribute("aria-expanded") === "true";
    button.setAttribute("aria-expanded", String(!expanded));
    button.textContent = expanded ? "Show" : "Hide";
    $(".panel").classList.toggle("collapsed", expanded);
  });
}

// ------------------------------------------------------------------ search ---

function setupSearch(map: MapController, geocoder: GeocodingProvider): void {
  const input = $<HTMLInputElement>("#search-input");
  const list = $<HTMLUListElement>("#search-results");
  $("#search-hint").textContent = geocoder.description;
  let timer: number | undefined;
  let seq = 0;

  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const mine = ++seq;
      try {
        const results = await geocoder.search(input.value);
        if (mine === seq) renderResults(results);
      } catch (err) {
        if (mine === seq) {
          list.replaceChildren();
          $("#search-hint").textContent = `Search failed: ${(err as Error).message}`;
        }
      }
    }, 200);
  });

  function renderResults(results: SearchResult[]): void {
    list.replaceChildren(
      ...results.map((r) => {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.tabIndex = 0;
        const title = document.createElement("span");
        title.className = "result-name";
        title.textContent = r.nameEn && r.nameEn !== r.name ? r.nameEn : r.name;
        li.appendChild(title);
        if (r.nameKm && r.nameKm !== title.textContent) {
          const km = document.createElement("span");
          km.className = "result-km";
          km.lang = "km";
          km.textContent = r.nameKm;
          li.appendChild(km);
        }
        const meta = document.createElement("span");
        meta.className = "result-kind";
        meta.textContent = r.kind;
        li.appendChild(meta);
        const choose = () => {
          addStop(state.mode, r.position, r.nameEn ?? r.name);
          map.flyTo(r.position);
          list.replaceChildren();
          input.value = "";
        };
        li.addEventListener("click", choose);
        li.addEventListener("keydown", (e) => e.key === "Enter" && choose());
        return li;
      }),
    );
  }
}

// ------------------------------------------------------------------- stops ---

const KIND_LABEL: Record<StopKind, string> = { driver: "Driver", pickup: "Pickup", delivery: "Delivery" };

function renderStops(list: readonly Stop[], map: MapController): void {
  $("#stops-empty").hidden = list.length > 0;
  $("#stops").replaceChildren(
    ...list.map((stop) => {
      const li = document.createElement("li");
      li.className = `stop stop-${stop.kind}`;
      const badge = document.createElement("span");
      badge.className = `badge badge-${stop.kind}`;
      badge.textContent = StopStore.badge(stop, list);
      const text = document.createElement("button");
      text.type = "button";
      text.className = "stop-text";
      text.textContent = stop.name || formatCoord(stop.position);
      text.title = `${KIND_LABEL[stop.kind]}: show on map`;
      text.addEventListener("click", () => map.flyTo(stop.position, 16));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "remove";
      remove.textContent = "✕";
      remove.setAttribute("aria-label", `Remove ${KIND_LABEL[stop.kind].toLowerCase()} ${badge.textContent}`);
      remove.addEventListener("click", () => stops.remove(stop.id));
      li.append(badge, text, remove);
      return li;
    }),
  );
}

function renderSummary(
  distance: number,
  duration: number,
  legs: { distanceMeters: number; durationSeconds: number }[],
  note: string,
): void {
  $("#summary").hidden = false;
  $("#total-distance").textContent = formatDistance(distance);
  $("#total-duration").textContent = formatDuration(duration);
  $("#route-note").textContent = note;
  $("#route-note").hidden = !note;
  // Per-leg details next to each stop: the leg that arrives at it.
  document.querySelectorAll<HTMLLIElement>("#stops li").forEach((li, i) => {
    if (i === 0 || !legs[i - 1]) return;
    const leg = document.createElement("span");
    leg.className = "leg";
    leg.textContent = `+${formatDistance(legs[i - 1].distanceMeters)} · ${formatDuration(legs[i - 1].durationSeconds)}`;
    li.querySelector(".stop-text")!.after(leg);
  });
}

main().catch((err) => {
  console.error(err);
  const box = document.createElement("div");
  box.className = "fatal";
  box.textContent = `The map could not load: ${(err as Error).message}`;
  document.body.appendChild(box);
});
