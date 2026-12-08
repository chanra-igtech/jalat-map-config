# Map styles

The platform serves three style families, each in Khmer (`-km`), English (`-en`) and bilingual (`-bilingual`) label variants, at `/styles/<id>.json`. The list is at `/styles/index.json`.

| Family | Source | Status |
|---|---|---|
| `osm-bright` | OpenMapTiles OSM Bright, vendored in `services/styles/upstream/` | default in the demo app |
| `positron` | OpenMapTiles Positron (light grey), vendored | stable |
| `jalat-light` | Jalat's own navigation-style basemap, `services/styles/bases/jalat-light.mjs` | **draft**, for design review |

All of them are built by `services/styles/build-styles.mjs`, which points them at our tile, font and icon endpoints and adds the label languages and the Khmer font setup ([khmer-labels.md](khmer-labels.md)). The edge image runs the build and the style tests (`npm test` in `services/styles`) on every image build.

## Jalat Light (draft)

The look is a clean, light navigation map, in the same genre as consumer navigation apps but with Jalat's own colours and no copied assets:

- warm light land, so routes, markers and delivery zones drawn on top stand out;
- roads graded by importance: orange expressways and trunk roads, yellow main roads, white streets with grey outlines;
- place icons and their names coloured by category (food, shopping, health, education, worship, transport, outdoors, sights, hotels, services);
- detail added by zoom: well-known places from zoom 14, bus stops and minor places from 16, house numbers from 17.

| Cambodia, zoom 7 | Phnom Penh, zoom 13 |
|---|---|
| ![](images/jalat-light-country-z7.png) | ![](images/jalat-light-phnom-penh-z13.png) |
| **Phnom Penh, zoom 15** | **Khmer labels, zoom 16** |
| ![](images/jalat-light-phnom-penh-z15.png) | ![](images/jalat-light-km-z16.png) |

Icons are the open-licensed OSM Bright (Maki) set, served by Martin as an SDF sprite (`/tiles/sdf_sprite/osm-bright`) so the style can tint them. Fonts are Noto Sans and Noto Sans Khmer.

Open items for the design review:

- **Brand colours.** `PALETTE` and the road colours in `ROADS` are placeholders until the design team sets Jalat's palette.
- **Icons.** A Jalat icon set (white glyph on a coloured round pin) would replace the Maki icons. Martin builds a sprite from any folder of SVGs: add the folder to `services/tiles/Dockerfile` and `martin.yaml`, then point `sprite` in `BASES` at it.
- **Typeface.** Noto Sans now. A different Latin face (e.g. Inter) and Khmer face (e.g. Kantumruy Pro) need their font files added to Martin and the build's `FONT_FACES`.
- **Road number shields.** National road numbers (NR1–NR7) show as plain bold numbers; shields need icons.
- **Dark variant** (`jalat-dark`) for night driving: a second module with its own palette.
- **Native apps.** Check the style on iOS and Android with the Khmer label check ([khmer-labels.md](khmer-labels.md), open item).

## Editing a style visually (Maputnik)

[Maputnik](https://maplibre.org/maputnik/) is the open-source visual editor for these style files. A designer can change colours, widths and label sizes against our live tiles and see the result immediately.

1. Run the local stack (README, quick start) and open http://localhost:8080/styles/jalat-light-en.json once to check it loads.
2. Start Maputnik: `docker run --rm -p 8888:8888 ghcr.io/maplibre/maputnik:main`, then open http://localhost:8888.
3. **Open → Load from URL:** `http://localhost:8080/styles/jalat-light-en.json`.
4. Edit. Layer names say what each layer draws (`road-surface-primary`, `poi-major`, `place-city`, ...).
5. **Export** the JSON and hand it to a developer, or list the changed values.

Maputnik edits a built style, not the source. A developer ports the changes into `bases/jalat-light.mjs` (usually a value in `PALETTE`, `ROADS` or `POI_COLORS`), runs `npm test`, and rebuilds the edge image. The source stays the single place that generates all three language variants, so a change is made once.

## Changing a style (developers)

```bash
cd services/styles
# edit bases/jalat-light.mjs
npm test                                   # style-spec validation, fonts, endpoints, labels
node build-styles.mjs dist                 # writes dist/*.json
docker compose -f ../../deploy/docker-compose.yml up -d --build nginx   # serve it locally
```

For quick iteration without rebuilding the image, copy `dist/jalat-light-*.json` into the running edge container's `/usr/share/nginx/styles/`. The next image build replaces them.
