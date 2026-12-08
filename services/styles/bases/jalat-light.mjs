// Jalat Light: Jalat's own navigation-style basemap (draft), on the OpenMapTiles schema.
//
// A light, low-contrast base so routes, markers and delivery zones drawn on top stand out;
// roads graded by importance (orange expressways, yellow main roads, white streets); place
// icons and names coloured by category. Icons: the OSM Bright (Maki) set served by Martin as an
// SDF sprite, so `icon-color` tints them. Fonts: Noto Sans (Khmer via font-faces in the build).
//
// Text fields use the {name:latin} / {name:nonlatin} tokens; build-styles.mjs turns them into
// the km / en / bilingual label expressions, as for the vendored styles.
//
// Edit colours in PALETTE and road widths in ROADS. Designers can also tune a built style
// visually in Maputnik (docs/map-styles.md) and port the values back here.

export const PALETTE = {
  land: "#f4f2ee",
  residential: "#eeebe5",
  commercial: "#f2ebe4",
  industrial: "#ebe8e3",
  hospital: "#f9e6e4",
  school: "#f3eedd",
  cemetery: "#e2eadc",
  park: "#d3ebcd",
  wood: "#cfe5c6",
  grass: "#dcefd5",
  farmland: "#edf0e1",
  wetland: "#d8ebe4",
  sand: "#f2ead2",
  water: "#a9d3f0",
  waterLabel: "#3b78ad",
  building: "#e6e1da",
  buildingOutline: "#d6cfc5",
  runway: "#dedad3",
  border: "#9a8fb3",
  province: "#c4bbd2",
  rail: "#b9b2a8",
  ferry: "#7fb0d8",
  path: "#cfc6b8",
  label: "#2e2e2e",
  labelSoft: "#5f5f5f",
  labelFaint: "#85807a",
  halo: "#ffffff",
  roadLabel: "#555049",
  refText: "#7a4e0e",
  refHalo: "#fff1cf",
};

// POI categories: icon and name colour by OpenMapTiles `poi.class`.
const POI_COLORS = [
  [["restaurant", "fast_food", "cafe", "bar", "beer", "ice_cream", "bakery", "alcohol_shop"], "#dd7330"], // food & drink
  [["shop", "grocery", "clothing_store", "laundry"], "#4d6bcc"], // shopping
  [["hospital", "pharmacy", "doctor", "dentist", "veterinary"], "#d14545"], // health
  [["school", "college", "library", "kindergarten"], "#8a6a4c"], // education
  [["place_of_worship", "religious_christian", "religious_muslim", "religious_jewish"], "#7860b5"], // worship (wats, churches, mosques)
  [["bus", "railway", "ferry_terminal", "airport", "airfield", "fuel", "car", "harbor"], "#2c84c2"], // transport
  [["park", "garden", "playground", "pitch", "stadium", "swimming", "golf", "zoo", "campsite", "picnic_site", "dog_park"], "#3a9755"], // outdoors
  [["attraction", "museum", "monument", "castle", "art_gallery", "theatre", "cinema", "information", "aquarium", "amusement_park"], "#0e8a86"], // sights & culture
  [["lodging"], "#bd4479"], // hotels
  [["bank", "post", "town_hall", "police", "fire_station", "embassy"], "#566f8c"], // services
];
const poiColor = ["match", ["get", "class"], ...POI_COLORS.flatMap(([classes, c]) => [classes, c]), "#8a9099"];
// Classes with a category colour (and an icon); the rest show from zoom 16 with a small dot.
const KNOWN_POI = POI_COLORS.flatMap(([classes]) => classes);
const isKnownPoi = ["match", ["get", "class"], KNOWN_POI, true, false];
// Shown from zoom 14: well-known places (rank ≤ 14) of a known category. Bus stops wait for zoom 16.
const isMajorPoi = ["all", ["<=", ["get", "rank"], 14], isKnownPoi, ["!=", ["get", "class"], "bus"]];

// Road classes, lowest first (drawn first, so higher classes sit on top).
// width = line width in px by zoom; casing = extra px of outline on each side.
const ROADS = [
  { cls: ["service"], fill: "#ffffff", casing: "#e3ded6", min: 14, width: [[14, 0.8], [16, 2.5], [18, 8]], pad: [[14, 0.4], [18, 1]] },
  { cls: ["minor"], fill: "#ffffff", casing: "#ddd7ce", min: 12, width: [[12, 0.6], [14, 2.6], [16, 6], [18, 14]], pad: [[12, 0.3], [14, 0.8], [18, 1.5]] },
  { cls: ["tertiary"], fill: "#ffffff", casing: "#d6cfc4", min: 10, width: [[10, 0.6], [12, 1.4], [14, 4], [16, 8], [18, 18]], pad: [[10, 0.4], [14, 1], [18, 2]] },
  { cls: ["secondary"], fill: "#fffaf0", casing: "#d3cab9", min: 8, width: [[8, 0.5], [10, 1.2], [12, 2], [14, 4.5], [16, 9], [18, 20]], pad: [[8, 0.4], [14, 1], [18, 2]] },
  { cls: ["primary"], fill: "#fde6a2", casing: "#e2c77c", min: 6, width: [[6, 0.5], [8, 1], [10, 1.8], [12, 3], [14, 6], [16, 11], [18, 24]], pad: [[6, 0.3], [10, 0.6], [14, 1.2], [18, 2]] },
  { cls: ["trunk"], fill: "#f8cd77", casing: "#dcab55", min: 5, width: [[5, 0.6], [8, 1.2], [10, 2.2], [12, 3.5], [14, 7], [16, 12], [18, 26]], pad: [[5, 0.3], [10, 0.7], [14, 1.3], [18, 2]] },
  { cls: ["motorway"], fill: "#f4b45c", casing: "#d6913b", min: 5, width: [[5, 0.8], [8, 1.5], [10, 2.6], [12, 4], [14, 8], [16, 13], [18, 28]], pad: [[5, 0.3], [10, 0.7], [14, 1.3], [18, 2]] },
];

const zoomCurve = (stops, add = null) => [
  "interpolate", ["exponential", 1.5], ["zoom"],
  ...stops.flatMap(([z, w]) => {
    const extra = add ? valueAt(add, z) * 2 : 0;
    return [z, +(w + extra).toFixed(2)];
  }),
];
// Linear lookup of a stop list at zoom z (for casing = fill + 2 × pad).
function valueAt(stops, z) {
  if (z <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z0, v0] = stops[i - 1], [z1, v1] = stops[i];
    if (z <= z1) return v0 + ((v1 - v0) * (z - z0)) / (z1 - z0);
  }
  return stops.at(-1)[1];
}

const isLine = ["==", ["geometry-type"], "LineString"];
const isPoly = ["==", ["geometry-type"], "Polygon"];
const cls = (...c) => ["match", ["get", "class"], c, true, false];
const notTunnel = ["!=", ["get", "brunnel"], "tunnel"];
const isTunnel = ["==", ["get", "brunnel"], "tunnel"];
const isBridge = ["==", ["get", "brunnel"], "bridge"];
const notBridge = ["!=", ["get", "brunnel"], "bridge"];

const fill = (id, layer, filter, color, extra = {}) => ({
  id, type: "fill", source: "openmaptiles", "source-layer": layer, filter: ["all", isPoly, filter],
  paint: { "fill-color": color, "fill-antialias": true }, ...extra,
});

function roadLayers(part, brunnelFilter) {
  const layers = [];
  for (const r of ROADS) {
    layers.push({
      id: `road-${part}-casing-${r.cls[0]}`, type: "line", source: "openmaptiles", "source-layer": "transportation",
      minzoom: r.min, filter: ["all", isLine, cls(...r.cls), brunnelFilter],
      layout: { "line-cap": part === "tunnel" ? "butt" : "round", "line-join": "round" },
      paint: {
        "line-color": r.casing, "line-width": zoomCurve(r.width, r.pad),
        ...(part === "tunnel" ? { "line-dasharray": [0.6, 0.4] } : {}),
      },
    });
  }
  for (const r of ROADS) {
    layers.push({
      id: `road-${part}-${r.cls[0]}`, type: "line", source: "openmaptiles", "source-layer": "transportation",
      minzoom: r.min, filter: ["all", isLine, cls(...r.cls), brunnelFilter],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": part === "tunnel" ? "#f7f5f2" : r.fill, "line-width": zoomCurve(r.width) },
    });
  }
  return layers;
}

export default function jalatLight() {
  const P = PALETTE;
  const layers = [
    { id: "background", type: "background", paint: { "background-color": P.land } },

    // --- land use and cover ---
    fill("landuse-residential", "landuse", cls("residential", "suburb", "neighbourhood"), P.residential, { minzoom: 10 }),
    fill("landuse-commercial", "landuse", cls("commercial", "retail"), P.commercial, { minzoom: 12 }),
    fill("landuse-industrial", "landuse", cls("industrial", "railway", "garages"), P.industrial, { minzoom: 12 }),
    fill("landcover-farmland", "landcover", cls("farmland"), P.farmland),
    fill("landcover-grass", "landcover", cls("grass"), P.grass),
    fill("landcover-wood", "landcover", cls("wood", "forest"), P.wood),
    fill("landcover-wetland", "landcover", cls("wetland"), P.wetland),
    fill("landcover-sand", "landcover", cls("sand", "beach"), P.sand),
    fill("landuse-cemetery", "landuse", cls("cemetery"), P.cemetery, { minzoom: 12 }),
    fill("landuse-hospital", "landuse", cls("hospital"), P.hospital, { minzoom: 12 }),
    fill("landuse-school", "landuse", cls("school", "university", "college", "kindergarten"), P.school, { minzoom: 12 }),
    fill("park", "park", ["literal", true], P.park),
    fill("landuse-pitch", "landuse", cls("pitch", "stadium", "playground"), P.park, { minzoom: 13 }),

    // --- water ---
    { id: "waterway", type: "line", source: "openmaptiles", "source-layer": "waterway", minzoom: 8,
      filter: ["all", isLine, ["!=", ["get", "brunnel"], "tunnel"]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.water,
        "line-width": ["interpolate", ["exponential", 1.4], ["zoom"], 8, ["match", ["get", "class"], "river", 1, 0.3], 14, ["match", ["get", "class"], "river", 5, 1.2], 18, ["match", ["get", "class"], "river", 14, 4]] } },
    fill("water", "water", ["literal", true], P.water),

    // --- airports, buildings ---
    { id: "aeroway-runway", type: "line", source: "openmaptiles", "source-layer": "aeroway", minzoom: 11,
      filter: ["all", isLine, cls("runway", "taxiway")],
      paint: { "line-color": P.runway, "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 11, ["match", ["get", "class"], "runway", 3, 1], 17, ["match", ["get", "class"], "runway", 50, 12]] } },
    { id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 14,
      paint: { "fill-color": P.building, "fill-outline-color": P.buildingOutline,
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0, 15, 1] } },

    // --- roads: tunnels under, then surface, then bridges ---
    ...roadLayers("tunnel", isTunnel),
    { id: "road-path", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 14,
      filter: ["all", isLine, cls("path", "track")],
      layout: { "line-join": "round" },
      paint: { "line-color": P.path, "line-dasharray": [2, 1.5],
        "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.6, 18, 2] } },
    ...roadLayers("surface", ["all", notTunnel, notBridge]),
    ...roadLayers("bridge", isBridge),
    { id: "rail", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 10,
      filter: ["all", isLine, cls("rail", "transit")],
      paint: { "line-color": P.rail, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 16, 2.5] } },
    { id: "rail-hatch", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 14,
      filter: ["all", isLine, cls("rail", "transit")],
      paint: { "line-color": P.land, "line-dasharray": [0.3, 3], "line-width": ["interpolate", ["linear"], ["zoom"], 14, 3, 18, 7] } },
    { id: "ferry", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 8,
      filter: ["all", isLine, cls("ferry")],
      paint: { "line-color": P.ferry, "line-dasharray": [2, 2], "line-width": 1.2 } },
    { id: "oneway", type: "symbol", source: "openmaptiles", "source-layer": "transportation", minzoom: 16,
      filter: ["all", isLine, ["==", ["get", "oneway"], 1], cls("primary", "secondary", "tertiary", "minor", "service")],
      layout: { "symbol-placement": "line", "symbol-spacing": 120, "icon-image": "oneway", "icon-size": 0.7, "icon-rotation-alignment": "map", "icon-allow-overlap": true },
      paint: { "icon-color": "#a59d92", "icon-opacity": 0.8 } },

    // --- boundaries ---
    { id: "boundary-province", type: "line", source: "openmaptiles", "source-layer": "boundary", minzoom: 6,
      filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
      paint: { "line-color": P.province, "line-dasharray": [3, 2], "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.6, 12, 1.4] } },
    { id: "boundary-country", type: "line", source: "openmaptiles", "source-layer": "boundary",
      filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
      layout: { "line-join": "round" },
      paint: { "line-color": P.border, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.8, 10, 2] } },

    // --- labels (placed from the last layer back: cities win over villages, places over POIs) ---
    { id: "water-name", type: "symbol", source: "openmaptiles", "source-layer": "water_name", minzoom: 9,
      filter: ["==", ["geometry-type"], "Point"],
      layout: { "text-field": "{name:latin}\n{name:nonlatin}", "text-font": ["Noto Sans Italic"], "text-size": 12, "text-max-width": 8 },
      paint: { "text-color": P.waterLabel, "text-halo-color": "rgba(255,255,255,0.7)", "text-halo-width": 1 } },
    { id: "water-name-line", type: "symbol", source: "openmaptiles", "source-layer": "water_name", minzoom: 9,
      filter: isLine,
      layout: { "text-field": "{name:latin} {name:nonlatin}", "text-font": ["Noto Sans Italic"], "text-size": 12, "symbol-placement": "line" },
      paint: { "text-color": P.waterLabel, "text-halo-color": "rgba(255,255,255,0.7)", "text-halo-width": 1 } },
    { id: "waterway-name", type: "symbol", source: "openmaptiles", "source-layer": "waterway", minzoom: 13,
      filter: ["all", isLine, ["has", "name"]],
      layout: { "text-field": "{name:latin} {name:nonlatin}", "text-font": ["Noto Sans Italic"], "text-size": 11, "symbol-placement": "line", "symbol-spacing": 400 },
      paint: { "text-color": P.waterLabel, "text-halo-color": "rgba(255,255,255,0.7)", "text-halo-width": 1 } },
    { id: "road-name", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", minzoom: 13,
      filter: ["all", isLine, cls("motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service")],
      layout: { "text-field": "{name:latin} {name:nonlatin}", "text-font": ["Noto Sans Regular"], "symbol-placement": "line",
        "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10.5, 16, 12.5, 18, 14], "symbol-spacing": 350, "text-max-angle": 30 },
      paint: { "text-color": P.roadLabel, "text-halo-color": P.halo, "text-halo-width": 1.6 } },
    { id: "road-ref", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", minzoom: 8, maxzoom: 15,
      filter: ["all", isLine, ["has", "ref"], cls("motorway", "trunk", "primary")],
      layout: { "text-field": "{ref}", "text-font": ["Noto Sans Bold"], "text-size": 10.5, "symbol-placement": "line", "symbol-spacing": 500, "text-rotation-alignment": "viewport" },
      paint: { "text-color": P.refText, "text-halo-color": P.refHalo, "text-halo-width": 2.5 } },
    { id: "housenumber", type: "symbol", source: "openmaptiles", "source-layer": "housenumber", minzoom: 17,
      layout: { "text-field": "{housenumber}", "text-font": ["Noto Sans Regular"], "text-size": 10 },
      paint: { "text-color": P.labelFaint, "text-halo-color": P.halo, "text-halo-width": 1 } },
    poiLayer("poi-minor", 16, ["!", isMajorPoi]),
    poiLayer("poi-major", 14, isMajorPoi),
    { id: "airport", type: "symbol", source: "openmaptiles", "source-layer": "aerodrome_label", minzoom: 9,
      layout: { "icon-image": "airport_11", "icon-size": 1.2, "text-field": "{name:latin}\n{name:nonlatin}", "text-font": ["Noto Sans Regular"],
        "text-size": 11.5, "text-anchor": "top", "text-offset": [0, 1], "text-optional": true },
      paint: { "icon-color": "#2c84c2", "text-color": "#2c84c2", "text-halo-color": P.halo, "text-halo-width": 1.4 } },
    placeLayer("place-minor", 15, ["neighbourhood", "quarter", "isolated_dwelling", "hamlet"], 11, P.labelFaint, "Noto Sans Regular"),
    // Sangkat/commune names: area labels that give way to streets and places as you zoom in.
    placeLayer("place-suburb", 11, ["suburb"], ["interpolate", ["linear"], ["zoom"], 11, 11, 14, 12.5], P.labelFaint, "Noto Sans Regular", 16),
    placeLayer("place-village", 11, ["village"], ["interpolate", ["linear"], ["zoom"], 11, 11, 15, 13], P.labelSoft, "Noto Sans Regular"),
    placeLayer("place-town", 8, ["town"], ["interpolate", ["linear"], ["zoom"], 8, 11, 14, 15], P.label, "Noto Sans Regular"),
    placeLayer("place-city", 5, ["city"], ["interpolate", ["linear"], ["zoom"], 5, 12, 10, 17, 14, 21], P.label, "Noto Sans Bold"),
    placeLayer("place-country", 0, ["country"], 14, P.labelSoft, "Noto Sans Bold", 7),
  ];

  return {
    version: 8,
    name: "Jalat Light",
    metadata: { "jalat:draft": true },
    sources: {},
    layers,
  };

  function poiLayer(id, minzoom, rankFilter) {
    return {
      id, type: "symbol", source: "openmaptiles", "source-layer": "poi", minzoom,
      filter: ["all", ["==", ["geometry-type"], "Point"], ["has", "name"], rankFilter,
        ["any", ["!", ["has", "level"]], ["==", ["get", "level"], 0]]],
      layout: {
        "icon-image": ["coalesce", ["image", ["concat", ["get", "class"], "_11"]], ["image", "circle_11"]],
        "icon-size": ["case", isKnownPoi, 1.15, 0.7],
        "text-field": "{name:latin}\n{name:nonlatin}", "text-font": ["Noto Sans Regular"],
        "text-size": 11.5, "text-anchor": "top", "text-offset": [0, 0.9], "text-max-width": 9, "text-optional": true,
        "symbol-sort-key": ["get", "rank"],
      },
      paint: { "icon-color": poiColor, "icon-halo-color": P.halo, "icon-halo-width": 1.5,
        "text-color": poiColor, "text-halo-color": P.halo, "text-halo-width": 1.4 },
    };
  }

  function placeLayer(id, minzoom, classes, size, color, font, maxzoom) {
    return {
      id, type: "symbol", source: "openmaptiles", "source-layer": "place", minzoom, ...(maxzoom ? { maxzoom } : {}),
      filter: cls(...classes),
      layout: { "text-field": "{name:latin}\n{name:nonlatin}", "text-font": [font], "text-size": size, "text-max-width": 8,
        ...(classes.includes("city") || classes.includes("town") ? { "symbol-sort-key": ["get", "rank"] } : {}) },
      paint: { "text-color": color, "text-halo-color": P.halo, "text-halo-width": 1.6 },
    };
  }
}
