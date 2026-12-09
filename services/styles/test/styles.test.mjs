import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { BASES, COMMON_PLACES_SOURCE, LANGUAGES, buildStyle, labelExpression } from "../build-styles.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// Fonts Martin serves, including the Khmer-fallback aliases (services/tiles/martin.yaml).
const martinYaml = readFileSync(join(here, "../../tiles/martin.yaml"), "utf8");
const servedFonts = new Set(
  [...martinYaml.matchAll(/^\s{4}(Noto Sans [A-Za-z]+):/gm)].map((m) => m[1]),
);

const all = [];
for (const base of Object.keys(BASES)) for (const lang of Object.keys(LANGUAGES)) all.push([base, lang]);

function fontsOf(style) {
  return new Set(style.layers.flatMap((l) => l.layout?.["text-font"] ?? []));
}

test("martin.yaml defines the Khmer fallback aliases", () => {
  assert.deepEqual([...servedFonts].sort(), ["Noto Sans Bold", "Noto Sans Italic", "Noto Sans Regular"]);
});

for (const [base, lang] of all) {
  test(`${base}-${lang}: valid MapLibre style`, () => {
    // The {PUBLIC_URL} placeholder is substituted by nginx; use a real URL for validation.
    const style = JSON.parse(JSON.stringify(buildStyle(base, lang)).replaceAll("{PUBLIC_URL}", "https://maps.example"));
    const errors = validateStyleMin(style);
    assert.deepEqual(errors.map((e) => e.message), []);
  });

  test(`${base}-${lang}: only served fonts, our endpoints, no legacy tokens`, () => {
    const style = buildStyle(base, lang);
    for (const f of fontsOf(style)) assert.ok(servedFonts.has(f), `font not served by Martin: ${f}`);
    assert.equal(style.sources.openmaptiles.url, "{PUBLIC_URL}/tiles/cambodia");
    assert.equal(style.glyphs, "{PUBLIC_URL}/tiles/font/{fontstack}/{range}");
    assert.match(style.sprite, /^\{PUBLIC_URL\}\/tiles\/(sdf_)?sprite\/(osm-bright|positron)$/);
    // Every font stack used by a layer has a Khmer font face, so Khmer gets shaped.
    for (const f of fontsOf(style)) {
      const faces = style["font-faces"][f];
      assert.ok(faces?.length, `no font-faces entry for ${f}`);
      assert.match(faces[0].url, /^\{PUBLIC_URL\}\/fonts\/NotoSansKhmer-(Regular|Bold)\.ttf$/);
      assert.deepEqual(faces[0]["unicode-range"], ["U+1780-17FF", "U+19E0-19FF"]);
    }
    const json = JSON.stringify(style);
    assert.ok(!json.includes("{name:latin}") && !json.includes("{name:nonlatin}"), "legacy name tokens left");
    assert.ok(!json.includes("maptiler.com"), "upstream MapTiler URL left");
    assert.ok(json.includes("OpenStreetMap contributors"), "OSM attribution missing");
  });

  test(`${base}-${lang}: Jalat common places on top, from the edge`, () => {
    const style = buildStyle(base, lang);
    assert.deepEqual(style.sources[COMMON_PLACES_SOURCE].tiles, ["{PUBLIC_URL}/tiles/common-places/{z}/{x}/{y}"]);
    const ids = style.layers.map((l) => l.id);
    assert.deepEqual(ids.slice(-2), ["jalat-common-place-dot", "jalat-common-place-label"]);
    for (const l of style.layers.slice(-2)) assert.equal(l["source-layer"], "common_places");
  });
}

test("label expressions pick the right name keys", () => {
  assert.deepEqual(labelExpression("km", "\n"), ["coalesce", ["get", "name:km"], ["get", "name"]]);
  assert.equal(labelExpression("en", "\n")[1][1], "name:en");
  const bi = labelExpression("bilingual", "\n");
  assert.equal(bi[0], "case");
  assert.equal(bi[2][3], "\n");
  assert.equal(labelExpression("bilingual", " ")[2][3], " ");
});
