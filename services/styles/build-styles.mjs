#!/usr/bin/env node
// Build the Jalat map styles from the vendored OpenMapTiles styles (upstream/*.json).
//
//   node build-styles.mjs [outDir]          (default: ./dist)
//
// For every base style × label language it writes <base>-<lang>.json, plus index.json.
// Each style is pointed at our own Martin endpoints. URLs carry a `{PUBLIC_URL}` placeholder,
// which nginx replaces with the request's scheme and host (sub_filter), so one build works
// on localhost, staging and production alike.
//
// Label languages:
//   km         Khmer name, else the default name
//   en         English name, else the Latin transliteration, else the default name
//   bilingual  English on the first line, Khmer below it (only when different).
//              Line-placed labels such as roads and rivers use one line: "English Khmer"
//
// No dependencies; runs on Node 18+.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import jalatLight from "./bases/jalat-light.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2] ?? join(here, "dist");
const PUBLIC_URL = "{PUBLIC_URL}";
const TILE_SOURCE = "cambodia";

// A base is a vendored upstream style (`file`, in upstream/) or Jalat's own (`build`, in bases/).
// `sdf`: the sprite is requested as an SDF sprite, so layers can tint icons with icon-color.
export const BASES = {
  "osm-bright": { file: "osm-bright.json", title: "Bright", sprite: "osm-bright", upstream: "openmaptiles/osm-bright-gl-style" },
  positron: { file: "positron.json", title: "Positron (light)", sprite: "positron", upstream: "openmaptiles/positron-gl-style" },
  "jalat-light": { build: jalatLight, title: "Jalat Light (draft)", sprite: "osm-bright", sdf: true },
};
export const LANGUAGES = {
  km: "ខ្មែរ (Khmer)",
  en: "English",
  bilingual: "English + ខ្មែរ",
};

// Positron uses Metropolis, which has no Khmer glyphs. Martin serves Noto Sans stacks
// that fall back to Noto Sans Khmer (services/tiles/martin.yaml).
const FONT_MAP = {
  "Metropolis Light": "Noto Sans Regular",
  "Metropolis Regular": "Noto Sans Regular",
  "Metropolis Medium": "Noto Sans Bold",
  "Metropolis Light Italic": "Noto Sans Italic",
  "Metropolis Medium Italic": "Noto Sans Italic",
};

// Khmer blocks: Khmer (U+1780–17FF) and Khmer Symbols (U+19E0–19FF).
const KHMER_RANGES = ["U+1780-17FF", "U+19E0-19FF"];
const khmerFace = (weight) => [
  { url: `${PUBLIC_URL}/fonts/NotoSansKhmer-${weight}.ttf`, "unicode-range": KHMER_RANGES },
];
/**
 * `font-faces` (MapLibre GL JS ≥ 6.7): for Khmer codepoints MapLibre loads the real font
 * file and shapes the text (reordering, coeng subscripts, vowel signs) instead of
 * placing per-codepoint glyphs from the glyphs URL. Other text still uses `glyphs`.
 * Older clients ignore this key and fall back to Martin's Noto Sans Khmer glyph aliases.
 */
export const FONT_FACES = {
  "Noto Sans Regular": khmerFace("Regular"),
  "Noto Sans Bold": khmerFace("Bold"),
  "Noto Sans Italic": khmerFace("Regular"),
};

const EN = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
const KM = ["coalesce", ["get", "name:km"], ["get", "name"]];
const hasDistinctKm = ["all", ["has", "name:km"], ["!=", ["get", "name:km"], EN]];

/** Label expression for a language. `separator` is "\n" (stacked) or " " (one line). */
export function labelExpression(lang, separator) {
  if (lang === "km") return KM;
  if (lang === "en") return EN;
  return [
    "case",
    hasDistinctKm,
    ["format", EN, {}, separator, {}, ["get", "name:km"], { "font-scale": 0.9 }],
    EN,
  ];
}

// Jalat common places (the User Service's "ZoneCommonPlaces", synced by the admin service and
// served by the gateway through nginx). Shown from z12, above the base map. Each place has one
// `name` as typed in the User Service (Khmer or English), so the label is the same in every language.
export const COMMON_PLACES_SOURCE = "jalat_common_places";
export const COMMON_PLACES_MIN_ZOOM = 12;
export function commonPlacesSource() {
  return {
    type: "vector",
    tiles: [`${PUBLIC_URL}/tiles/common-places/{z}/{x}/{y}`],
    minzoom: 8, // the gateway's first zoom with data; the layers start at COMMON_PLACES_MIN_ZOOM
    maxzoom: 16, // over-zoomed above
    promoteId: "id",
  };
}
export function commonPlacesLayers() {
  return [
    {
      id: "jalat-common-place-dot",
      type: "circle",
      source: COMMON_PLACES_SOURCE,
      "source-layer": "common_places",
      minzoom: COMMON_PLACES_MIN_ZOOM,
      paint: {
        "circle-color": "#e8590c",
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3, 16, 6],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
      },
    },
    {
      id: "jalat-common-place-label",
      type: "symbol",
      source: COMMON_PLACES_SOURCE,
      "source-layer": "common_places",
      minzoom: 14,
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 12,
        "text-anchor": "top",
        "text-offset": [0, 0.6],
        "text-max-width": 9,
        "text-optional": true,
      },
      paint: {
        "text-color": "#a1400a",
        "text-halo-color": "#ffffff",
        "text-halo-width": 1.5,
      },
    },
  ];
}

function rewriteTextField(field, lang) {
  if (typeof field !== "string" || !field.includes("{name")) return field; // e.g. "{ref}"
  if (field.includes("{name:nonlatin}")) {
    return labelExpression(lang, field.includes("\n") ? "\n" : " ");
  }
  // Single-name labels (states, countries, oceans): one line in the chosen language.
  return labelExpression(lang === "bilingual" ? "en" : lang, " ");
}

export function buildStyle(baseId, lang, upstreamDir = join(here, "upstream")) {
  const base = BASES[baseId];
  const style = base.build ? base.build() : JSON.parse(readFileSync(join(upstreamDir, base.file), "utf8"));

  style.name = `${base.title.startsWith("Jalat") ? "" : "Jalat "}${base.title} – ${LANGUAGES[lang]}`;
  style.metadata = {
    ...(style.metadata ?? {}),
    "jalat:style": baseId,
    "jalat:language": lang,
    ...(base.upstream ? { "jalat:upstream": base.upstream } : {}),
  };
  style.center = [104.916, 11.556];
  style.zoom = 11;
  style.sources = {
    openmaptiles: {
      type: "vector",
      url: `${PUBLIC_URL}/tiles/${TILE_SOURCE}`,
      attribution:
        '<a href="https://openmaptiles.org/" target="_blank">© OpenMapTiles</a> ' +
        '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>',
    },
  };
  style.sources[COMMON_PLACES_SOURCE] = commonPlacesSource();
  style.sprite = `${PUBLIC_URL}/tiles/${base.sdf ? "sdf_sprite" : "sprite"}/${base.sprite}`;
  style.glyphs = `${PUBLIC_URL}/tiles/font/{fontstack}/{range}`;
  style["font-faces"] = FONT_FACES;

  for (const layer of style.layers) {
    const layout = layer.layout;
    if (!layout) continue;
    if (layout["text-field"] !== undefined) {
      layout["text-field"] = rewriteTextField(layout["text-field"], lang);
    }
    if (Array.isArray(layout["text-font"])) {
      layout["text-font"] = [...new Set(layout["text-font"].map((f) => FONT_MAP[f] ?? f))];
    }
  }
  style.layers.push(...commonPlacesLayers());
  return style;
}

function main() {
  mkdirSync(outDir, { recursive: true });
  const index = [];
  for (const baseId of Object.keys(BASES)) {
    for (const lang of Object.keys(LANGUAGES)) {
      const id = `${baseId}-${lang}`;
      writeFileSync(join(outDir, `${id}.json`), JSON.stringify(buildStyle(baseId, lang)));
      index.push({
        id,
        name: `${BASES[baseId].title} – ${LANGUAGES[lang]}`,
        base: baseId,
        language: lang,
        url: `${PUBLIC_URL}/styles/${id}.json`,
      });
    }
  }
  writeFileSync(join(outDir, "index.json"), JSON.stringify({ styles: index }, null, 2));
  console.log(`wrote ${index.length} styles to ${outDir}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
