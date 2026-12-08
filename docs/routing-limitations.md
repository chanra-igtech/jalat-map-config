# Routing: profiles and limitations

Routing runs on Valhalla 3.9.3, built from the same OSM snapshot as the tiles and published in the same dataset version. Optimisation runs on VROOM 1.15.0, using cost matrices that Valhalla computes. This page explains what the two profiles do, what the numbers mean, and where routes can be wrong. Read it before showing an ETA to a customer.

## Profiles

Profiles are defined in `pipeline/regions/cambodia-routing.json`. The pipeline copies them into each dataset's manifest; the API gateway reads them from the active manifest and the checks from the region file.

| Profile | Valhalla costing | Options | Use |
|---|---|---|---|
| `car` | `auto` | none | Cars and vans |
| `motorcycle` | `motorcycle` | `exclude_tolls: true` | Motorbikes and scooters (most Jalat deliveries) |

### Why the motorcycle profile looks like this

These are measurements on the 2026-12-07 graph, with Phnom Penh as the origin:

| Variant | → Siem Reap | → Sihanoukville | → Battambang | Verdict |
|---|---|---|---|---|
| `auto` (car, for reference) | 313.9 km | 211.2 km, 187 km on the expressway | 289.3 km | |
| `motorcycle`, defaults | same as car | **uses the expressway** for 161 km | same as car | Wrong: motorbikes aren't allowed on the expressway |
| `motorcycle`, `use_highways: 0` | 494 km | fails | 473 km | Unusable: national roads are `trunk`, so it detours off them |
| `motorcycle`, `top_speed: 70` | 354 km | | 340–351 km | Worse: it picks shorter, slower roads that are actually longer |
| **`motorcycle`, `exclude_tolls: true`** | **313.9 km** | **225.7 km, no expressway** | **289.3 km** | **Chosen** |
| `motor_scooter` | 321 km, 7.2 h | 239 km | 357 km, 8 h | Rejected: built for 50 cc scooters (top speed about 45 km/h), so it avoids trunk roads and the ETAs are far too long |

The Phnom Penh–Sihanoukville Expressway (E4) is tagged `highway=motorway` and `toll=yes`. It is not tagged `motorcycle=no`, so Valhalla's motorcycle costing would use it. Excluding toll roads keeps motorbikes off it and changes nothing else. The validation check `toll roads are motorways only` fails if OSM gains a toll road that isn't a motorway, because the rule would then wrongly ban motorbikes from it. If that happens, review the profile.

`eta_factor` (1.0 for both profiles) is a multiplier the gateway applies to durations, never to distances. It stays at 1.0 until it is calibrated against Jalat driver GPS traces (see below).

## Limitations

### Access tags are rare in Cambodian OSM

Few roads carry `motorcycle=*`, `motor_vehicle=*` or `access=*` tags. Valhalla falls back to defaults per road class, so:

- Car routes may enter market lanes, pedestrian-only alleys or private compounds that aren't tagged as restricted.
- Motorbikes are kept off the expressway only by the toll rule above. A future motorway without a toll would need a new rule or a tag fix in OSM.
- Gated communities (borey) are routed through when their gates aren't mapped as barriers.

The fix is upstream: tag the roads correctly in OSM. The next weekly update then picks up the change.

### No live traffic: ETAs are free-flow

Durations use OSM speed tags, or Valhalla's default speeds per road class, with no traffic data (none is built). Phnom Penh peak-hour ETAs will be optimistic.

- The gateway multiplies durations by `eta_factor`, which can be set per profile and later per time of day.
- To calibrate, compare predicted and actual times on completed Jalat trips, and set the factor to the median ratio. Do the car and motorcycle profiles separately.

### One-way streets are followed strictly

`oneway=yes` is obeyed for both profiles. In practice motorbikes often ride against the flow for short distances, so motorcycle routes in central Phnom Penh can be longer than what drivers actually ride. Valhalla has no "tolerated" contraflow, and we don't relax one-way rules. That would produce illegal instructions.

### Unmapped alleys (soi/lanes) and snapping

When the final metres to a door aren't mapped, Valhalla snaps the stop to the nearest mapped road. This road can be on the wrong side of a block, a canal or a railway, which adds a detour. It hurts most in dense Phnom Penh khans and in new boreys. Drivers should treat the last 100–200 m as approximate. Mapping the lanes in OSM fixes it.

### English instructions only

Valhalla has no Khmer narrative locale, so turn-by-turn text is English only. Road names in instructions come from OSM `name` tags. These are often Khmer, English or both, as mapped. The gateway passes them through unchanged.

### No truck, weight or height restrictions

The MVP has no truck profile: vehicle weight, height, axle load and hazardous-goods restrictions are ignored. Cambodian OSM has very little of this data anyway.

### Cold start after publish or restart

Valhalla memory-maps the graph file (about 100 MB for Cambodia). The first requests after a restart read the file from disk. The first 10×10 matrix after a restart took about 1.2 s; after that, 10×10 matrices take 110–300 ms. A publish restarts Valhalla, so expect a few slow requests right after the weekly update.

### Points snap to the connected road network

A point is snapped only to a road from which at least 200 road segments can be reached (Valhalla's `minimum_reachability`, `MIN_REACHABILITY`; the default is 50). A point inside a small disconnected piece of road, such as a gated compound or a parking aisle mapped without its entrance, snaps to the nearest connected road instead. So the route ends at the gate, not inside. Without this, each such point cost 1–3 s of CPU before failing, and under load it slowed every other request ([operations/load-testing.md](operations/load-testing.md)). A genuinely isolated road network smaller than 200 segments, such as a small island without a mapped ferry, also snaps to the nearest connected road, which can be across water. Check the snapped waypoints for island deliveries.

### Ferries and islands

Islands such as Koh Rong are reached only where OSM maps a ferry route. Ferry durations are estimates, and the services don't follow a timetable.

## Optimisation (VROOM)

- VROOM runs as a pure solver. A problem is sent with `matrices` that Valhalla computed for the same profile and options, so the optimised order and the final road route agree.
- Last-mile jobs are modelled as `shipments`, each a pickup and a delivery, so a parcel is never delivered before it is collected. The vehicle has a `start` (the driver) and no `end`, so the route is open and doesn't return to the depot.
- Limits in the wrapper: 50 vehicles, 500 tasks, 5 MB request body, 10 s solve time, and 4 problems solved at once (more get HTTP 429).
- Valhalla limits: 50 locations per route, 2,500 matrix cells, and 1,000 km for points in one matrix.
- The gateway's `/routing/optimize` exposes one driver (start, optional end), jobs and pickup-delivery shipments with service times, and an optional capacity in parcels. It allows up to 48 jobs, 24 shipments and 50 distinct locations. VROOM also supports time windows, skills and several drivers; these can be added to the API later without changing the engines.

## Measured (local, arm64, 4 GB Docker VM, 2026-12-08)

| Check | Result |
|---|---|
| Graph build (Cambodia) | 53–64 s, 334 tiles, `tiles.tar` 103 MB + `admins.sqlite` 9 MB |
| Phnom Penh → Siem Reap | 315.9 km by car and by motorcycle (gate: 315 km ± 10%) |
| Phnom Penh → Sihanoukville | car 212.5 km (187 km on the expressway); motorcycle 224.7 km with no expressway |
| 10×10 matrix after warm-up | car: median 170–217 ms, slowest 293 ms; motorcycle: median 123–195 ms, slowest 251 ms (gate: under 500 ms) |
| 1 pickup + 15 drops (motorcycle) | all delivered, pickups before deliveries, open route; Valhalla matrix + VROOM solve + final route in 0.55–0.77 s |
| Memory at rest | Valhalla 113 MB, VROOM wrapper 10 MB |
