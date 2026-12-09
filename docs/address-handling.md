# Cambodian address handling

Status: Phase 3 assessment, measured on the OSM extract of 2026-12-07 and COD-AB Cambodia (2023-01-17). The gateway's address normaliser (Phase 5, `src/api/client/geocoding/normalizer/` in the jalat-map-api repository) implements these rules; its unit tests use the cases below.

## The rule: no invented address parts

Every address field the API returns has a `source`. If no source has a value, the field is `null`. Values are not derived from similar names, neighbouring objects or number patterns.

| Field | Source, in order | Not used |
|---|---|---|
| `houseNumber` | the object's own `addr:housenumber` (OSM) | interpolation, neighbours |
| `street` | the object's own `addr:street`, else the street Nominatim attaches it to (OSM) | |
| `village` | an OSM `place=village`/`hamlet` that Nominatim puts in the address, excluding mis-tagged communes (names starting Sangkat/Khum/សង្កាត់/ឃុំ) | |
| `commune` (sangkat / khum) | official boundaries: `admin.lookup` (COD-AB) | Nominatim's address keys |
| `district` (khan / krong / srok) | official boundaries: `admin.lookup` | Nominatim's address keys |
| `province` (capital / province) | official boundaries: `admin.lookup` | Nominatim's address keys |
| `postalCode` | the object's own `addr:postcode` (OSM), only if it is 5 or 6 digits | Nominatim's `calculated_postcode`, commune codes |
| `country` | Cambodia / ព្រះរាជាណាចក្រកម្ពុជា | |
| `lat`, `lon` | the geocoded point | |

Khmer and English names of admin units come from the same unit record. The English name comes from COD-AB. The Khmer name comes from the matching OSM boundary (`name_km_source = 'osm'`), or is `null`. The unit type (Khan, Sangkat, …) comes from OSM, or from the legal rule below (`unit_type_source`).

## Data sources and measured coverage

### OpenStreetMap (Cambodia extract, 2026-12-07)

| What | Count | Comment |
|---|---|---|
| Province boundaries (admin_level 4) | 25 of 25 | Khmer `name`, `ISO3166-2` codes that match the national codes |
| District boundaries (admin_level 6) | 214 (some cross-border) | most have a national district `ref`; `border_type` district/municipality |
| Commune boundaries (admin_level 8) | 100 | about 1,650 communes exist, so **6% coverage** |
| Villages (`place=village` nodes) | 1,108 | about 14,000 villages exist, so **under 10%** |
| Hamlets (`place=hamlet`) | 582 | |
| Objects with `addr:housenumber` | 2,457 | almost all in Phnom Penh and Siem Reap |
| Objects with `addr:street` | 4,804 | |
| Objects with `addr:postcode` | 1,462 | see postal codes below |
| Places with a Khmer name | 83% | `name` is often Khmer; `name:km` is rare |
| POIs with a Khmer name | 38% | 97% have a Latin name |

### OCHA COD-AB Cambodia (official administrative boundaries)

- 25 provinces, 203 districts and 1,646 communes, with pcodes (`KHM.012.002.001`) and national NCDD codes (`120201`). Licence: CC BY-IGO 3.0, with attribution to OCHA / HDX.
- **English names only.** The 2023 edition has no Khmer names, no unit types and no villages. (The original plan assumed it had Khmer names; it doesn't.)
- It is the 2023 edition, so later reorganisations are missing. In Sihanoukville, for example, the sangkats were renumbered.
- The coastline and riverbanks are simplified. A waterfront point can fall outside every polygon: the Koh Kong town centre sample point is 88 m out.

### Combined result in `admin.units` (`map-pipeline admin-import`)

Each COD-AB unit is matched to an OSM boundary at the corresponding level. The match is either by national code (with the OSM area containing the unit's interior point), or by area overlap **and** agreeing English names. Area alone isn't enough: renumbered sangkats overlap their neighbours, and an area-only match gave Sangkat 3 the Khmer name for Sangkat 4.

| Level | Units | Khmer name | Type from OSM | Type from rule | Type unknown |
|---|---|---|---|---|---|
| Province | 25 | 25 | 25 | 0 | 0 |
| District | 203 | 190 | 190 | 0 | 13 |
| Commune | 1,646 | 93 | 93 | 1,429 | 124 |

Type rule, from the Law on Administrative Management of 2008:
- The capital's districts are khans.
- Communes in a khan or a krong are sangkats.
- Communes in a srok are khums.

The 124 communes with no type sit in the 13 districts that OSM doesn't match, so their district's type is unknown.

**The gap:** only 93 communes have a Khmer name. Filling them needs an authoritative Khmer gazetteer keyed by NCDD code, such as the NCDD database. Its licence has to be confirmed first. Better OSM commune boundaries would also fill them automatically on the next import.

## How Nominatim labels Cambodian addresses

Nominatim's `address` keys come from OSM ranks, and in Cambodia they are misleading:

```
reverse(11.5697, 104.9211) -> village: "Sangkat Phsar Thmey Ti Muoy"   (a commune, tagged as place=village)
                              town:    "Khan Daun Penh"                (a district)
                              state:   "Phnom Penh"
                              postcode:"120201"                        (calculated by Nominatim, not tagged)
```

So the normaliser never copies Nominatim's keys into commune, district or province. It takes street and house number from the OSM object (`/details` → `addresstags`) and the admin units from `admin.lookup`.

Sources can disagree at boundaries. For the Central Market point, COD-AB says Phsar Thmei **Ti Muoy**, while one OSM object nearby says **Ti Pir**. COD-AB is the official reference, and its result is the one returned.

## Postal codes

Of the 1,462 OSM postcodes:

| Pattern | Count |
|---|---|
| 5-digit, the older format (e.g. `12000`) | 996 |
| 6-digit, equal to the commune's NCDD code | 115 |
| 6-digit, same district | 93 |
| 6-digit, same province only | 90 |
| 6-digit, another province | 19 |
| 3-digit (mostly `855`, the phone country code) | 83 |
| other / non-numeric | 66 |

Some current 6-digit codes look like commune codes, but OSM is too mixed to rely on that, and Cambodia Post publishes no open list. So the API returns a postcode only when the object itself has a valid one. A licensed postcode table (commune → code) can be loaded later as a third source.

## Search: what works and why there is a name index

Cambodian search has two problems Nominatim doesn't solve alone:

1. **Khmer has no spaces between words.** Nominatim matches whole words. "រតនគិរី" can't match the province "ខេត្តរតនគិរី", and the Royal Palace or Norodom Boulevard can't be found by part of their Khmer name.
2. **Autocomplete.** Nominatim doesn't complete an unfinished word ("Battamb", "Central Mark", "ភ្នំពេ").

The pipeline therefore builds a **name index** in the app database (`geocoding.place_names`, pg_trgm). It is rebuilt from Nominatim's own place table after every update, so it never disagrees with Nominatim. It matches substrings and tolerates misspellings.

The gateway's rule:
- **autocomplete** uses `geocoding.suggest(q, limit, lon, lat)`.
- **search** returns Nominatim's results first, then name-index results that aren't already present. For a Khmer query, matching official admin units from the name index come first.
- An OSM admin boundary whose point lies outside its official unit (Kep's centroid is at sea) is moved to a point inside that unit.
- `province=` limits the Nominatim search to the province's extent and then keeps only results inside its official polygon. It accepts the English or Khmer name (spacing ignored, so "Siem Reap" matches COD-AB "Siemreap"), the national code or the pcode. An unknown province returns 422.

The query and the names go through the same normalisation:
- Unicode NFC, lower case, Latin accents removed
- zero-width spaces removed, Khmer digits converted to ASCII
- punctuation turned into spaces

Punctuation is an explicit list. The locale's `[[:punct:]]` class includes the Khmer coeng sign (្), and using it broke every stacked consonant. The SQL self-test now checks for this.

## Golden query set

`pipeline/regions/cambodia-geocoding.json` holds 83 forward queries and 25 reverse points (the provincial capitals). The query groups:
- provinces and towns in English and Khmer
- khans and sangkats
- landmarks
- streets
- spelling variants
- unfinished words

Expectations are checked against independent data:
- `in` means the result must lie in the given COD-AB unit.
- `near` means it must lie within a distance of a known coordinate.

The thresholds were fixed before the first run.

| Engine | Top-1 | Top-5 | Reverse |
|---|---|---|---|
| Nominatim alone, before importance data | 77.9% | 88.3% | – |
| Nominatim alone, with Wikipedia importance | 85.7% | 88.3% | 100% |
| Nominatim + name index (the rule, simulated in Phase 3) | 94.8% | 98.7% | 100% |
| **The running API gateway (Phase 5)** | **97.4%** | **98.7%** | **100%** |
| Threshold | 80% | 90% | 100% |

`geocode-check` scores the running gateway when `GEOCODE_CHECK_API_KEY` is set, and the thresholds then apply to it. Gateway latency over the set: p50 48 ms, p95 81 ms (cache cold).

The spelling-variant group (Psar Thmei, Siemreap, Kompong Cham…) is reported but not scored, because it's the baseline for the gateway's alias table. All six variants already succeed.

Remaining misses and what fixes them:

| Query | Problem | Fix |
|---|---|---|
| Kep | The province's OSM centroid is at sea, so the first result lies outside the official units | **fixed in the gateway**: the point is moved inside the official unit |
| រតនគិរី | A restaurant of that name ranks above the province | **fixed in the gateway**: for Khmer queries, name-index admin units rank first |
| Independence Monument | Kampong Speu's monument ranks above Phnom Penh's (rank 4 without a position) | location bias from the user's position (`lat`/`lon` on the API) |
| Kep Crab Market | Not in OSM under that name | OSM data |

## Recommendations

1. Obtain an authoritative Khmer gazetteer with village names, keyed by NCDD code, and confirm its licence. It would fill the commune Khmer names (93 of 1,646 today) and the villages.
2. Contribute fixes to OSM:
   - the Kampong Speu province name appears as កំពុងស្ពឺ; the usual spelling is កំពង់ស្ពឺ.
   - commune nodes are tagged `place=village`.
   - postcodes of `855` should be removed.
3. Ask Cambodia Post for the official postcode list (or a licence for it).
4. Recheck COD-AB yearly for a newer edition. A new edition changes the checksum, and `admin-import` refuses it until the region config is updated.
