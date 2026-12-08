import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MapLibreMap, Marker } from "maplibre-gl";
import { config } from "./config";
import type { LngLat } from "./geo";
import type { RouteResult } from "./routing";
import { StopStore, type Stop } from "./stops";

const ROUTE_SOURCE = "jalat-route";
const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

export interface MapController {
  map: MapLibreMap;
  setStyle(url: string): void;
  syncMarkers(stops: readonly Stop[]): void;
  showRoute(route: RouteResult | null): void;
  fitTo(points: LngLat[]): void;
  flyTo(point: LngLat, zoom?: number): void;
}

export function createMap(
  container: HTMLElement,
  styleUrl: string,
  handlers: {
    onClick(position: LngLat): void;
    onMarkerMoved(id: string, position: LngLat): void;
    onGeolocate(position: LngLat): void;
  },
): MapController {
  const map = new maplibregl.Map({
    container,
    style: styleUrl,
    center: config.center,
    zoom: config.zoom,
    maxBounds: config.maxBounds,
    hash: true,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
  const geolocate = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: false,
  });
  map.addControl(geolocate, "top-right");
  geolocate.on("geolocate", (e) =>
    handlers.onGeolocate([e.coords.longitude, e.coords.latitude]),
  );
  map.on("click", (e) => handlers.onClick([e.lngLat.lng, e.lngLat.lat]));

  let route: RouteResult | null = null;
  // A new style removes the overlay layers, so re-add them after every style load.
  map.on("style.load", () => {
    addRouteLayers(map);
    renderRoute(map, route);
  });

  const markers = new Map<string, Marker>();

  return {
    map,
    setStyle(url) {
      map.setStyle(url);
    },
    syncMarkers(stops) {
      const seen = new Set<string>();
      for (const stop of stops) {
        seen.add(stop.id);
        const badge = StopStore.badge(stop, stops);
        let marker = markers.get(stop.id);
        if (!marker) {
          const created = new maplibregl.Marker({ element: markerElement(stop.kind), draggable: true, anchor: "bottom" })
            .setLngLat(stop.position)
            .addTo(map);
          const id = stop.id;
          created.on("dragend", () => {
            const p = created.getLngLat();
            handlers.onMarkerMoved(id, [p.lng, p.lat]);
          });
          markers.set(stop.id, created);
          marker = created;
        }
        marker.setLngLat(stop.position);
        const el = marker.getElement();
        el.querySelector(".pin-label")!.textContent = badge;
        el.title = stop.name || `${stop.kind} ${badge}`;
      }
      for (const [id, marker] of markers) {
        if (!seen.has(id)) {
          marker.remove();
          markers.delete(id);
        }
      }
    },
    showRoute(r) {
      route = r;
      // renderRoute is a no-op until the overlay source exists; style.load re-renders it.
      // (Don't gate on isStyleLoaded(): it stays false while tiles are still loading.)
      renderRoute(map, r);
      // Observable state for end-to-end tests (the canvas itself can't be inspected).
      container.dataset.routePoints = String(r?.geometry.coordinates.length ?? 0);
    },
    fitTo(points) {
      if (points.length === 0) return;
      if (points.length === 1) return this.flyTo(points[0], 15);
      const bounds = new maplibregl.LngLatBounds(points[0], points[0]);
      for (const p of points) bounds.extend(p);
      map.fitBounds(bounds, { padding: 80, maxZoom: 16, duration: 600 });
    },
    flyTo(point, zoom = 15) {
      map.flyTo({ center: point, zoom, duration: 800 });
    },
  };
}

function markerElement(kind: Stop["kind"]): HTMLElement {
  // MapLibre positions markers by overwriting the element's own transform,
  // so the teardrop rotation lives on an inner element.
  const el = document.createElement("div");
  el.className = "pin-marker";
  const pin = document.createElement("div");
  pin.className = `pin pin-${kind}`;
  const label = document.createElement("span");
  label.className = "pin-label";
  pin.appendChild(label);
  el.appendChild(pin);
  return el;
}

function addRouteLayers(map: MapLibreMap): void {
  if (map.getSource(ROUTE_SOURCE)) return;
  map.addSource(ROUTE_SOURCE, { type: "geojson", data: EMPTY });
  map.addLayer({
    id: "jalat-route-casing",
    type: "line",
    source: ROUTE_SOURCE,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#ffffff", "line-width": 9, "line-opacity": 0.9 },
  });
  map.addLayer({
    id: "jalat-route-line",
    type: "line",
    source: ROUTE_SOURCE,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#1565c0", "line-width": 5 },
  });
}

function renderRoute(map: MapLibreMap, route: RouteResult | null): void {
  const source = map.getSource(ROUTE_SOURCE) as GeoJSONSource | undefined;
  if (!source) return;
  source.setData(
    route
      ? { type: "Feature", geometry: route.geometry, properties: {} }
      : EMPTY,
  );
  // A straight-line estimate is dashed so nobody mistakes it for a road route.
  map.setPaintProperty("jalat-route-line", "line-dasharray", route?.approximate ? [1.5, 1.5] : [1, 0]);
}
