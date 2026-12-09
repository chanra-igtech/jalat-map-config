# Khmer map labels: decision record

**Status:** decided 2026-12-08 (Phase 2). Khmer map labels are supported.

## Question

Khmer needs complex-script shaping:
- Pre-base vowels (េ ែ ៃ) are stored after the consonant but drawn before it.
- Subscript consonants (coeng ្ + consonant) stack under the base.
- Coeng-ro (្រ) wraps around the left of the base.
- Vowel signs sit above or below the base.

Older MapLibre GL JS drew one glyph per codepoint and got all of this wrong. Can our map show Khmer labels, or must they fall back to Latin?

## What we tested

`khmer-labels.html` in the jalat-map-web repository (served at `/khmer-labels.html`) draws 10 place names chosen to exercise all of the cases above. It draws them as MapLibre symbol labels using the platform's real styles and fonts, and puts the same strings as browser-shaped HTML text underneath. Rendered with MapLibre GL JS **6.21.0** in headless Chromium.

| Mode | How Khmer is drawn | Result |
|---|---|---|
| **`font-faces`** (default) | The style's `font-faces` maps Khmer (U+1780–17FF, U+19E0–19FF) to `NotoSansKhmer-{Regular,Bold}.ttf`, served by nginx at `/fonts/`. MapLibre loads the font file and shapes the text. | **All 10 names match the browser reference**, including ស្ទឹងត្រែង and ក្រចេះ. |
| glyphs URL only (`?faces=off`) | Per-codepoint glyph PBFs from Martin (Noto Sans with a Noto Sans Khmer fallback alias). MapLibre ≥ 6.9 reorders clusters but positions marks by glyph metrics. | Order is correct, but stacked subscripts and vowel signs collide (វត្តភ្នំ, ស្ទឹង). Readable but rough. |

![font-faces](images/khmer-labels-font-faces.png)
![glyphs only](images/khmer-labels-glyphs-only.png)

Relevant MapLibre GL JS changes: 6.7.0 added `font-faces` support and word-boundary wrapping for Khmer, Thai and Burmese; 6.9.0 improved complex-script drawing; 6.15.0 fixed Brahmic scripts that mixed fonts when a glyphs URL is set. Older write-ups, such as the 2024 forum posts and wipfli/about-text-rendering-in-maplibre, describe the state before these releases.

## Decision

1. **Every generated style declares `font-faces`** for its Noto Sans stacks. The Khmer TTFs are self-hosted at `/fonts/` (pinned in `services/fonts/fonts.lock`) and the browser caches them for 30 days; they are about 115 KB each.
2. **Martin keeps the Noto Sans Khmer glyph aliases** (`services/tiles/martin.yaml`). Clients that ignore `font-faces` still get readable Khmer rather than empty boxes.
3. **The style language variants stay:** `km`, `en` and `bilingual`. Clients choose by style URL (`/styles/<base>-<lang>.json`).
4. **Pin MapLibre GL JS to at least 6.15** in any web client that shows Khmer labels.

## Open items and limits

- **Native mobile apps:** whether MapLibre Native (Android/iOS) supports `font-faces` hasn't been tested here. If the driver app uses MapLibre Native, repeat this check on a device before choosing `km` or `bilingual` labels there.
- **Label density:** Khmer labels are taller than Latin, and `bilingual` doubles their height. In dense Phnom Penh districts, fewer labels fit at a given zoom.
- **OSM data:** coverage of `name:km` is uneven. Where it's missing, the `km` style falls back to `name`, which in Cambodia is usually Khmer but sometimes English.

## How to re-check (e.g. after a MapLibre upgrade)

Open `/khmer-labels.html` and `/khmer-labels.html?faces=off`, then compare the top map with the bottom reference.
