// Diagnostic page: compares Khmer map labels drawn by MapLibre with browser-shaped HTML text.
import "maplibre-gl/dist/maplibre-gl.css";
import "@fontsource/noto-sans-khmer/400.css";
import "./style.css";
import "./maplibre-setup";
import { Map as MapLibreMap } from "maplibre-gl";

/** Names chosen to exercise subscript consonants (coeng ្), pre-base vowels (េ ែ ៃ) and vowel signs. */
export const SAMPLE_NAMES = [
  "ភ្នំពេញ", "សៀមរាប", "វត្តភ្នំ", "ផ្សារធំថ្មី", "ខណ្ឌដូនពេញ",
  "សង្កាត់ស្រះចក", "ព្រះបរមរាជវាំង", "កំពង់ចាម", "ស្ទឹងត្រែង", "ក្រចេះ",
];

const reference = document.getElementById("reference")!;
reference.replaceChildren(...SAMPLE_NAMES.map((n) => Object.assign(document.createElement("li"), { textContent: n })));

const features: GeoJSON.Feature[] = SAMPLE_NAMES.map((name, i) => ({
  type: "Feature",
  properties: { name, n: `${i + 1}. ` },
  geometry: { type: "Point", coordinates: [104.85 + (i % 2) * 0.13, 11.635 - Math.floor(i / 2) * 0.026] },
}));

// ?faces=off draws Khmer from the glyphs URL only (Martin's Noto Sans Khmer glyph PBFs),
// as clients without `font-faces` support do. The default uses the style's `font-faces`.
const facesOff = new URLSearchParams(location.search).get("faces") === "off";
document.getElementById("mode")!.textContent = facesOff
  ? "Mode: glyphs URL only (font-faces removed)"
  : "Mode: style font-faces (NotoSansKhmer TTF) + glyphs URL";

const map = new MapLibreMap({
  container: "map",
  style: "/styles/positron-en.json",
  center: [104.92, 11.575],
  zoom: 11.7,
  interactive: false,
});
map.on("load", () => {
  if (facesOff) map.setFontFaces({});
  map.addSource("khmer-samples", { type: "geojson", data: { type: "FeatureCollection", features } });
  map.addLayer({
    id: "khmer-samples",
    type: "symbol",
    source: "khmer-samples",
    layout: {
      "text-field": ["concat", ["get", "n"], ["get", "name"]],
      "text-font": ["Noto Sans Regular"],
      "text-size": 30,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": "#b00020", "text-halo-color": "#ffffff", "text-halo-width": 2 },
  });
  map.once("idle", () => document.body.setAttribute("data-ready", "true"));
});
